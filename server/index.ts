import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import {
  acceptInviteAndCreateUser,
  clearAllData,
  createAdminAndLinkSelf,
  createId,
  createInvite,
  createSessionToken,
  createUserSession,
  deleteUserSession,
  deleteUserSessionsForUser,
  findUserForLogin,
  getLedgerState,
  getSelfRoommateIdFromDb,
  getUserById,
  getValidInviteByToken,
  hasAppPassword,
  hasUsers,
  listInvites,
  logActivity,
  openDatabase,
  pickAvatarColor,
  rotateSessionSecret,
  seedDemoData,
  setAppPassword,
  updateSettingsInDb,
  updateUserPassword,
  upsertUserForRoommate,
  verifyAppPassword,
  verifyPasswordHash,
  verifySessionToken,
  verifyUserSession,
  withTransaction,
} from './db.ts';
import {
  calculateSplits,
  computeRoommateBalances,
  formatMoney,
  getCurrentPeriodKey,
  isValidIsoDate,
  todayIsoDate,
  transactionsToCsv,
} from '../shared/finance.ts';
import {
  clearAllReceipts,
  deleteReceiptFile,
  ensureDailyBackup,
  listDatabaseBackups,
  resolveBackupFile,
  resolveReceiptFile,
  runDatabaseBackup,
  saveReceiptDataUrl,
} from './storage.ts';
import type {
  AuthUser,
  LedgerState,
  RecurringFrequency,
  SplitMode,
  Transaction,
} from '../shared/types.ts';

const MAX_PASSWORD_LEN = 128;
const MAX_NAME_LEN = 60;
const MAX_TITLE_LEN = 200;
const MAX_NOTES_LEN = 500;
const MAX_CATEGORY_LEN = 60;
const MAX_QUANTITY = 10_000;
const MAX_AMOUNT_CENTS = 100_000_000_00;
const MAX_BATCH_ITEMS = 200;
const MAX_IMPORT_ITEMS = 20_000;
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_MAX_ATTEMPTS = 10;

export function createApp(
  db: DatabaseSync,
  options?: { dataDir?: string }
) {
  const app = express();
  const dataDir =
    options?.dataDir ?? path.resolve(process.cwd(), 'data');
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=()'
    );
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
    next();
  });

  app.use(express.json({ limit: '4mb' }));

  const authAttempts = new Map<string, { count: number; resetAt: number }>();

  const getClientIp = (req: express.Request): string =>
    req.ip || req.socket.remoteAddress || 'unknown';

  const isAuthRateLimited = (
    req: express.Request,
    res: express.Response
  ): boolean => {
    const now = Date.now();
    const ip = getClientIp(req);
    const entry = authAttempts.get(ip);
    if (!entry || entry.resetAt <= now) {
      return false;
    }
    if (entry.count >= AUTH_MAX_ATTEMPTS) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: 'Too many authentication attempts. Please wait a few minutes.',
      });
      return true;
    }
    return false;
  };

  const recordAuthAttempt = (req: express.Request) => {
    const now = Date.now();
    if (authAttempts.size > 500) {
      for (const [k, v] of authAttempts) {
        if (v.resetAt <= now) authAttempts.delete(k);
      }
    }
    const ip = getClientIp(req);
    const entry = authAttempts.get(ip);
    if (!entry || entry.resetAt <= now) {
      authAttempts.set(ip, { count: 1, resetAt: now + AUTH_WINDOW_MS });
    } else {
      entry.count += 1;
    }
  };

  const clearAuthAttempts = (req: express.Request) => {
    authAttempts.delete(getClientIp(req));
  };

  const getCookies = (req: express.Request): Record<string, string> => {
    const raw = req.headers.cookie ?? '';
    const map: Record<string, string> = {};
    for (const part of raw.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) {
        try {
          map[part.slice(0, idx).trim()] = decodeURIComponent(
            part.slice(idx + 1).trim()
          );
        } catch {
          // Ignore malformed cookie encoding
        }
      }
    }
    return map;
  };

  const getAuthUser = (req: express.Request): AuthUser | null => {
    const cookies = getCookies(req);
    const token = cookies.ledger_session;
    if (!token) return null;
    if (hasUsers(db)) {
      return verifyUserSession(db, token);
    }
    if (hasAppPassword(db) && verifySessionToken(db, token)) {
      const selfId = getSelfRoommateIdFromDb(db);
      return {
        id: 'legacy_admin',
        username: 'admin',
        displayName: 'Admin',
        role: 'admin',
        roommateId: selfId,
      };
    }
    return null;
  };

  const isAuthenticated = (req: express.Request): boolean =>
    Boolean(getAuthUser(req));

  const requireAdmin = (
    req: express.Request,
    res: express.Response
  ): AuthUser | null => {
    const user = getAuthUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return null;
    }
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin permission required.' });
      return null;
    }
    return user;
  };

  const writeCookie = (
    req: express.Request,
    res: express.Response,
    token: string,
    maxAge = 2592000
  ) => {
    const secureFlag = req.secure ? '; Secure' : '';
    res.setHeader(
      'Set-Cookie',
      `ledger_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureFlag}`
    );
  };

  const setSessionCookie = (
    req: express.Request,
    res: express.Response,
    userId?: string
  ) => {
    const token = userId
      ? createUserSession(db, userId)
      : createSessionToken(db);
    writeCookie(req, res, token);
  };

  const sseClients = new Set<express.Response>();
  const broadcastUpdate = () => {
    const payload = `data: ${JSON.stringify({ type: 'state_updated', at: Date.now() })}\n\n`;
    for (const client of sseClients) {
      client.write(payload);
    }
  };

  // Same-origin check for mutating API requests when browsers supply Origin
  app.use('/api', (req, res, next) => {
    if (
      req.method === 'POST' ||
      req.method === 'PUT' ||
      req.method === 'PATCH' ||
      req.method === 'DELETE'
    ) {
      const origin = req.headers.origin;
      const host = req.get('host');
      if (origin && host) {
        try {
          if (new URL(origin).host !== host) {
            res.status(403).json({ error: 'Cross-origin request blocked.' });
            return;
          }
        } catch {
          res.status(403).json({ error: 'Invalid Origin header.' });
          return;
        }
      }
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      res.json({ ok: true, db: 'ok' });
    } catch {
      res.status(503).json({ ok: false, error: 'Database unavailable.' });
    }
  });

  app.get('/api/auth/status', (req, res) => {
    const state = getLedgerState(db);
    const usersExist = hasUsers(db);
    const legacyPassword = !usersExist && hasAppPassword(db);
    const user = getAuthUser(req);
    const selfName =
      state.roommates.find((r) => r.isSelf)?.name ?? 'Admin';
    res.json({
      hasUsers: usersExist,
      hasPassword: usersExist || hasAppPassword(db),
      hasLegacyPassword: legacyPassword,
      authenticated: Boolean(user),
      user,
      selfName,
      householdName: state.settings.householdName,
    });
  });

  app.post('/api/auth/setup', (req, res) => {
    if (isAuthRateLimited(req, res)) return;
    if (hasUsers(db) || hasAppPassword(db)) {
      recordAuthAttempt(req);
      res.status(400).json({ error: 'Account setup is already completed.' });
      return;
    }
    const password = String(req.body?.password ?? '');
    if (password.length < 4 || password.length > MAX_PASSWORD_LEN) {
      recordAuthAttempt(req);
      res.status(400).json({
        error: `Password must be between 4 and ${MAX_PASSWORD_LEN} characters.`,
      });
      return;
    }
    const displayName = String(
      req.body?.name ?? req.body?.displayName ?? req.body?.username ?? 'You'
    );
    const username = req.body?.username ? String(req.body.username) : '';
    try {
      const user = createAdminAndLinkSelf(db, {
        username,
        displayName,
        password,
      });
      logActivity(db, {
        actorUserId: user.id,
        actorName: user.displayName,
        action: 'user_joined',
        entityType: 'user',
        entityId: user.id,
        summary: `${user.displayName} created the admin lock`,
      });
      clearAuthAttempts(req);
      setSessionCookie(req, res, user.id);
      res.status(201).json({ ok: true, user });
    } catch (err) {
      recordAuthAttempt(req);
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/auth/upgrade-admin', (req, res) => {
    if (isAuthRateLimited(req, res)) return;
    if (hasUsers(db) || !hasAppPassword(db)) {
      res.status(400).json({ error: 'Account migration is not available.' });
      return;
    }
    const currentPassword = String(
      req.body?.currentPassword ?? req.body?.password ?? ''
    );
    if (
      currentPassword.length > MAX_PASSWORD_LEN ||
      !verifyAppPassword(db, currentPassword)
    ) {
      recordAuthAttempt(req);
      res.status(401).json({ error: 'Incorrect password.' });
      return;
    }
    const nextPassword = req.body?.newPassword
      ? String(req.body.newPassword)
      : currentPassword;
    if (nextPassword.length < 4 || nextPassword.length > MAX_PASSWORD_LEN) {
      res.status(400).json({
        error: `Password must be between 4 and ${MAX_PASSWORD_LEN} characters.`,
      });
      return;
    }
    const selfRow = db
      .prepare('SELECT name FROM roommates WHERE is_self = 1 LIMIT 1')
      .get() as { name: string } | undefined;
    const displayName = String(
      req.body?.name ?? req.body?.displayName ?? selfRow?.name ?? 'Admin'
    );
    const username = req.body?.username ? String(req.body.username) : '';
    try {
      const user = createAdminAndLinkSelf(db, {
        username,
        displayName,
        password: nextPassword,
      });
      logActivity(db, {
        actorUserId: user.id,
        actorName: user.displayName,
        action: 'user_joined',
        entityType: 'user',
        entityId: user.id,
        summary: `${user.displayName} set up admin account`,
      });
      clearAuthAttempts(req);
      setSessionCookie(req, res, user.id);
      res.status(201).json({ ok: true, user });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    if (isAuthRateLimited(req, res)) return;
    if (hasUsers(db)) {
      const identifier = String(
        req.body?.name ?? req.body?.username ?? ''
      ).trim();
      const password = String(req.body?.password ?? '');
      if (!identifier || !password) {
        res.status(400).json({ error: 'Name and password are required.' });
        return;
      }
      const userRecord = findUserForLogin(db, identifier);
      if (
        !userRecord ||
        password.length > MAX_PASSWORD_LEN ||
        !userRecord.passwordHash ||
        !verifyPasswordHash(password, userRecord.passwordHash)
      ) {
        recordAuthAttempt(req);
        res.status(401).json({ error: 'Incorrect name or password.' });
        return;
      }
      if (userRecord.roommateId) {
        const rmRow = db
          .prepare('SELECT archived FROM roommates WHERE id = ?')
          .get(userRecord.roommateId) as { archived: number } | undefined;
        if (rmRow?.archived) {
          res.status(403).json({ error: 'This roommate profile is archived.' });
          return;
        }
      }
      clearAuthAttempts(req);
      setSessionCookie(req, res, userRecord.id);
      const { passwordHash: _pw, ...user } = userRecord;
      res.json({ ok: true, user });
      return;
    }

    if (!hasAppPassword(db)) {
      recordAuthAttempt(req);
      res.status(400).json({ error: 'Password not set yet.' });
      return;
    }
    const password = String(req.body?.password ?? '');
    if (
      password.length > MAX_PASSWORD_LEN ||
      !verifyAppPassword(db, password)
    ) {
      recordAuthAttempt(req);
      res.status(401).json({ error: 'Incorrect password.' });
      return;
    }
    clearAuthAttempts(req);
    setSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.post('/api/auth/logout', (req, res) => {
    const cookies = getCookies(req);
    deleteUserSession(db, cookies.ledger_session);
    writeCookie(req, res, '', 0);
    res.json({ ok: true });
  });

  app.get('/api/auth/invite/:token', (req, res) => {
    const invite = getValidInviteByToken(db, req.params.token);
    if (!invite) {
      res.status(404).json({ error: 'Invite link is invalid or expired.' });
      return;
    }
    const state = getLedgerState(db);
    res.json({
      valid: true,
      householdName: state.settings.householdName,
      roommateId: invite.roommateId,
      roommateName: invite.roommateName,
      mode: invite.mode ?? 'join',
      role: invite.role,
      expiresAt: invite.expiresAt,
    });
  });

  app.post('/api/auth/accept-invite', (req, res) => {
    if (isAuthRateLimited(req, res)) return;
    const token = String(req.body?.token ?? '');
    const username = req.body?.username ? String(req.body.username) : '';
    const displayName = String(
      req.body?.name ?? req.body?.displayName ?? req.body?.username ?? ''
    );
    const password = String(req.body?.password ?? '');
    if (password.length < 4 || password.length > MAX_PASSWORD_LEN) {
      res.status(400).json({
        error: `Password must be between 4 and ${MAX_PASSWORD_LEN} characters.`,
      });
      return;
    }
    try {
      const user = acceptInviteAndCreateUser(db, {
        token,
        username,
        displayName,
        password,
      });
      logActivity(db, {
        actorUserId: user.id,
        actorName: user.displayName,
        action: 'user_joined',
        entityType: 'user',
        entityId: user.id,
        summary: `${user.displayName} joined the house`,
      });
      clearAuthAttempts(req);
      setSessionCookie(req, res, user.id);
      broadcastUpdate();
      res.status(201).json({ ok: true, user });
    } catch (err) {
      recordAuthAttempt(req);
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/auth/password', (req, res) => {
    const authUser = getAuthUser(req);
    if (!authUser) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    if (isAuthRateLimited(req, res)) return;
    const currentPassword = String(req.body?.currentPassword ?? '');
    const newPassword = String(req.body?.newPassword ?? '');

    if (authUser.id !== 'legacy_admin') {
      const row = db
        .prepare('SELECT password_hash FROM users WHERE id = ?')
        .get(authUser.id) as { password_hash: string } | undefined;
      if (
        !row ||
        currentPassword.length > MAX_PASSWORD_LEN ||
        !verifyPasswordHash(currentPassword, row.password_hash)
      ) {
        recordAuthAttempt(req);
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }
      if (newPassword.length < 4 || newPassword.length > MAX_PASSWORD_LEN) {
        res.status(400).json({
          error: `New password must be between 4 and ${MAX_PASSWORD_LEN} characters.`,
        });
        return;
      }
      updateUserPassword(db, authUser.id, newPassword);
      clearAuthAttempts(req);
      setSessionCookie(req, res, authUser.id);
      res.json({ ok: true });
      return;
    }

    if (
      currentPassword.length > MAX_PASSWORD_LEN ||
      !verifyAppPassword(db, currentPassword)
    ) {
      recordAuthAttempt(req);
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    if (newPassword.length < 4 || newPassword.length > MAX_PASSWORD_LEN) {
      res.status(400).json({
        error: `New password must be between 4 and ${MAX_PASSWORD_LEN} characters.`,
      });
      return;
    }
    setAppPassword(db, newPassword);
    rotateSessionSecret(db);
    clearAuthAttempts(req);
    setSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.patch('/api/auth/profile', (req, res) => {
    const authUser = getAuthUser(req);
    if (!authUser) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    const displayName =
      typeof req.body?.displayName === 'string'
        ? req.body.displayName.trim().slice(0, MAX_NAME_LEN)
        : '';
    const upiId =
      typeof req.body?.upiId === 'string'
        ? req.body.upiId.trim().slice(0, 100)
        : undefined;

    try {
      withTransaction(db, () => {
        if (displayName && authUser.id !== 'legacy_admin') {
          const dupName = db
            .prepare(
              'SELECT id FROM users WHERE LOWER(TRIM(display_name)) = ? AND id != ?'
            )
            .get(displayName.toLowerCase(), authUser.id);
          if (dupName) {
            throw new Error('Another roommate account already uses that name.');
          }
          db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(
            displayName,
            authUser.id
          );
        }
        if (authUser.roommateId) {
          if (displayName && upiId !== undefined) {
            db.prepare(
              'UPDATE roommates SET name = ?, upi_id = ? WHERE id = ?'
            ).run(displayName, upiId, authUser.roommateId);
          } else if (displayName) {
            db.prepare('UPDATE roommates SET name = ? WHERE id = ?').run(
              displayName,
              authUser.roommateId
            );
          } else if (upiId !== undefined) {
            db.prepare('UPDATE roommates SET upi_id = ? WHERE id = ?').run(
              upiId,
              authUser.roommateId
            );
          }
        }
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }
    broadcastUpdate();
    const updatedUser =
      authUser.id === 'legacy_admin'
        ? authUser
        : (getUserById(db, authUser.id) ?? authUser);
    res.json({ user: updatedUser, state: getLedgerState(db) });
  });

  // Protect all remaining /api routes
  app.use('/api', (req, res, next) => {
    if (req.path === '/health' || req.path.startsWith('/auth/')) {
      next();
      return;
    }
    if (!isAuthenticated(req)) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    next();
  });

  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
    sseClients.add(res);
    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 25000);
    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  app.get('/api/share-info', (req, res) => {
    const state = getLedgerState(db);
    const port = req.socket.localPort || Number(process.env.PORT ?? 3001);
    const host = req.get('host');
    const publicUrl = host ? `${req.protocol}://${host}` : null;
    const lanIps: string[] = [];
    const nets = os.networkInterfaces();
    for (const entries of Object.values(nets)) {
      for (const net of entries ?? []) {
        if (net.family === 'IPv4' && !net.internal) {
          lanIps.push(net.address);
        }
      }
    }
    res.json({
      householdName: state.settings.householdName,
      port,
      publicUrl,
      lanUrls: lanIps.map((ip) => `http://${ip}:${port}`),
    });
  });

  app.get('/api/state', (_req, res) => {
    res.json(getLedgerState(db));
  });

  app.get('/api/invites', (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    res.json(listInvites(db));
  });

  app.post('/api/invites', (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    try {
      const roommateId = req.body?.roommateId
        ? String(req.body.roommateId).trim()
        : null;
      const mode = req.body?.mode === 'reset' ? 'reset' : 'join';
      const ttlDays = Math.min(30, Math.max(1, Number(req.body?.ttlDays ?? 7)));
      const invite = createInvite(db, {
        roommateId,
        createdByUserId: admin.id,
        ttlDays,
        mode,
      });
      res.status(201).json(invite);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/invites/:id', (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    db.prepare('DELETE FROM invites WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/roommates', (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const name = String(req.body?.name ?? '').trim();
    if (!name || name.length > MAX_NAME_LEN) {
      res.status(400).json({
        error: `Roommate name must be between 1 and ${MAX_NAME_LEN} characters.`,
      });
      return;
    }
    const password =
      typeof req.body?.password === 'string' ? req.body.password : '';
    if (
      password &&
      (password.length < 4 || password.length > MAX_PASSWORD_LEN)
    ) {
      res.status(400).json({
        error: `Password must be between 4 and ${MAX_PASSWORD_LEN} characters.`,
      });
      return;
    }
    const existing = db
      .prepare('SELECT COUNT(*) as count FROM roommates')
      .get() as { count: number };
    const id = createId('rm');
    const rawColor =
      typeof req.body?.color === 'string' ? req.body.color.trim() : '';
    const color = /^#[0-9a-fA-F]{6}$/.test(rawColor)
      ? rawColor
      : pickAvatarColor(existing.count);
    const upiId =
      typeof req.body?.upiId === 'string'
        ? req.body.upiId.trim().slice(0, 100)
        : '';
    const createdAt = new Date().toISOString();

    try {
      withTransaction(db, () => {
        db.prepare(
          'INSERT INTO roommates (id, name, is_self, color, upi_id, archived, created_at) VALUES (?, ?, 0, ?, ?, 0, ?)'
        ).run(id, name, color, upiId, createdAt);
        if (password) {
          upsertUserForRoommate(db, { roommateId: id, name, password });
        }
        logActivity(db, {
          actorUserId: admin.id,
          actorName: admin.displayName,
          action: 'roommate_added',
          entityType: 'roommate',
          entityId: id,
          summary: `Added roommate ${name}`,
        });
      });
      broadcastUpdate();
      res.status(201).json(getLedgerState(db));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/roommates/:id', (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const { id } = req.params;
    const existing = db
      .prepare('SELECT id, name, is_self, color, upi_id, archived FROM roommates WHERE id = ?')
      .get(id) as
      | {
          id: string;
          name: string;
          is_self: number;
          color: string;
          upi_id: string;
          archived: number;
        }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Roommate not found.' });
      return;
    }

    const name =
      req.body?.name !== undefined
        ? String(req.body.name).trim()
        : existing.name;
    if (!name || name.length > MAX_NAME_LEN) {
      res.status(400).json({
        error: `Name must be between 1 and ${MAX_NAME_LEN} characters.`,
      });
      return;
    }
    const rawColor =
      typeof req.body?.color === 'string' ? req.body.color.trim() : '';
    const color = /^#[0-9a-fA-F]{6}$/.test(rawColor)
      ? rawColor
      : existing.color;
    const upiId =
      req.body?.upiId !== undefined
        ? String(req.body.upiId).trim().slice(0, 100)
        : existing.upi_id;
    const newPassword =
      typeof req.body?.password === 'string' ? req.body.password : '';
    if (
      newPassword &&
      (newPassword.length < 4 || newPassword.length > MAX_PASSWORD_LEN)
    ) {
      res.status(400).json({
        error: `Password must be between 4 and ${MAX_PASSWORD_LEN} characters.`,
      });
      return;
    }

    let archived = existing.archived;
    if (typeof req.body?.archived === 'boolean') {
      if (req.body.archived && existing.is_self) {
        res.status(400).json({ error: 'Cannot archive primary profile.' });
        return;
      }
      if (req.body.archived) {
        const current = getLedgerState(db);
        const bal = computeRoommateBalances(
          current.roommates,
          current.transactions
        ).find((b) => b.roommateId === id);
        if (bal && bal.netCents !== 0) {
          res.status(400).json({
            error: `Settle ${existing.name}'s balance (${formatMoney(bal.netCents, current.settings.currency, true)}) before archiving.`,
          });
          return;
        }
      }
      archived = req.body.archived ? 1 : 0;
    }

    try {
      withTransaction(db, () => {
        db.prepare(
          'UPDATE roommates SET name = ?, color = ?, upi_id = ?, archived = ? WHERE id = ?'
        ).run(name, color, upiId, archived, id);

        upsertUserForRoommate(db, {
          roommateId: id,
          name,
          password: newPassword || undefined,
        });

        if (archived === 1) {
          const linked = db
            .prepare('SELECT id FROM users WHERE roommate_id = ?')
            .get(id) as { id: string } | undefined;
          if (linked) {
            deleteUserSessionsForUser(db, linked.id);
          }
        }
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    if (typeof req.body?.archived === 'boolean' && archived !== existing.archived) {
      logActivity(db, {
        actorUserId: admin.id,
        actorName: admin.displayName,
        action: archived ? 'roommate_archived' : 'roommate_unarchived',
        entityType: 'roommate',
        entityId: id,
        summary: `${archived ? 'Archived' : 'Restored'} roommate ${name}`,
      });
    }
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.delete('/api/roommates/:id', (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const { id } = req.params;
    const row = db
      .prepare('SELECT is_self, name FROM roommates WHERE id = ?')
      .get(id) as { is_self: number; name: string } | undefined;
    if (!row) {
      res.status(404).json({ error: 'Roommate not found.' });
      return;
    }
    if (row.is_self) {
      res.status(400).json({ error: 'Cannot delete primary profile.' });
      return;
    }
    const linkedUser = db
      .prepare('SELECT id FROM users WHERE roommate_id = ?')
      .get(id);
    if (linkedUser) {
      res.status(400).json({
        error: 'Cannot delete a roommate linked to a user account. Archive instead.',
      });
      return;
    }
    const usedInTx = db
      .prepare(
        'SELECT id FROM transactions WHERE paid_by_id = ? OR settlement_to_id = ? LIMIT 1'
      )
      .get(id, id);
    const usedInRec = db
      .prepare('SELECT id FROM recurring_bills WHERE paid_by_id = ? LIMIT 1')
      .get(id);
    const allTxs = db
      .prepare('SELECT splits_json FROM transactions')
      .all() as Array<{ splits_json: string }>;
    const allRecs = db
      .prepare('SELECT splits_json FROM recurring_bills')
      .all() as Array<{ splits_json: string }>;
    const inSplits = [...allTxs, ...allRecs].some((t) =>
      JSON.parse(t.splits_json || '[]').some(
        (s: { roommateId: string }) => s.roommateId === id
      )
    );

    if (usedInTx || usedInRec || inSplits) {
      res.status(400).json({
        error:
          'This roommate is part of existing expenses or recurring bills. Archive them instead once settled.',
      });
      return;
    }

    db.prepare('DELETE FROM roommates WHERE id = ?').run(id);
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.post('/api/receipts', (req, res) => {
    try {
      const dataUrl = String(req.body?.dataUrl ?? '');
      const saved = saveReceiptDataUrl(dataDir, dataUrl);
      res.status(201).json({ receiptPath: saved.filename });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/receipts/:filename', (req, res) => {
    const resolved = resolveReceiptFile(dataDir, req.params.filename);
    if (!resolved) {
      res.status(404).json({ error: 'Receipt not found.' });
      return;
    }
    res.setHeader('Content-Type', resolved.mime);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(resolved.filePath);
  });

  const insertTxRow = (tx: Transaction) => {
    db.prepare(
      `INSERT INTO transactions (
        id, scope, type, title, quantity, amount_cents, category, date, notes,
        paid_by_id, settlement_to_id, split_mode, splits_json, receipt_path, created_by_id, created_at
      ) VALUES (?, 'roommate', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      tx.id,
      tx.type,
      tx.title,
      tx.quantity ?? 1,
      tx.amountCents,
      tx.category,
      tx.date,
      tx.notes,
      tx.paidById,
      tx.settlementToId,
      tx.splitMode,
      JSON.stringify(tx.splits),
      tx.receiptPath ?? null,
      tx.createdById ?? null,
      tx.createdAt
    );
  };

  app.post('/api/transactions', (req, res) => {
    try {
      const authUser = getAuthUser(req);
      const roommateIds = new Set(
        (
          db.prepare('SELECT id FROM roommates').all() as Array<{ id: string }>
        ).map((r) => r.id)
      );
      const forcedCreatedBy =
        authUser?.roommateId && roommateIds.has(authUser.roommateId)
          ? authUser.roommateId
          : undefined;
      const tx = validateAndBuildTransaction(
        req.body,
        roommateIds,
        undefined,
        undefined,
        forcedCreatedBy,
        dataDir
      );
      insertTxRow(tx);
      const curr = getLedgerState(db);
      logActivity(db, {
        actorUserId: authUser?.id ?? null,
        actorName: authUser?.displayName ?? 'System',
        action: 'tx_created',
        entityType: 'transaction',
        entityId: tx.id,
        summary: `Added ${tx.type}: ${tx.title} (${formatMoney(tx.amountCents, curr.settings.currency)})`,
      });
      broadcastUpdate();
      res.status(201).json(getLedgerState(db));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/transactions/batch', (req, res) => {
    try {
      const authUser = getAuthUser(req);
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      if (rawItems.length === 0) {
        res.status(400).json({ error: 'Add at least one expense item.' });
        return;
      }
      if (rawItems.length > MAX_BATCH_ITEMS) {
        res.status(400).json({
          error: `Batch limit is ${MAX_BATCH_ITEMS} items per request.`,
        });
        return;
      }
      const roommateIds = new Set(
        (
          db.prepare('SELECT id FROM roommates').all() as Array<{ id: string }>
        ).map((r) => r.id)
      );
      const forcedCreatedBy =
        authUser?.roommateId && roommateIds.has(authUser.roommateId)
          ? authUser.roommateId
          : undefined;

      const built: Transaction[] = rawItems.map(
        (item: Record<string, unknown>, idx: number) => {
          try {
            return validateAndBuildTransaction(
              item,
              roommateIds,
              undefined,
              undefined,
              forcedCreatedBy,
              dataDir
            );
          } catch (err) {
            throw new Error(`Row ${idx + 1}: ${(err as Error).message}`);
          }
        }
      );

      withTransaction(db, () => {
        for (const tx of built) {
          insertTxRow(tx);
        }
        const curr = getLedgerState(db);
        const total = built.reduce((s, t) => s + t.amountCents, 0);
        logActivity(db, {
          actorUserId: authUser?.id ?? null,
          actorName: authUser?.displayName ?? 'System',
          action: 'tx_created',
          entityType: 'transaction',
          entityId: built[0].id,
          summary: `Batch added ${built.length} expenses (${formatMoney(total, curr.settings.currency)})`,
        });
      });

      broadcastUpdate();
      res.status(201).json(getLedgerState(db));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.put('/api/transactions/:id', (req, res) => {
    try {
      const authUser = getAuthUser(req);
      const { id } = req.params;
      const existing = db
        .prepare('SELECT * FROM transactions WHERE id = ?')
        .get(id) as
        | {
            title: string;
            amount_cents: number;
            date: string;
            receipt_path: string | null;
            created_at: string;
            created_by_id: string | null;
          }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Transaction not found.' });
        return;
      }
      const roommateIds = new Set(
        (
          db.prepare('SELECT id FROM roommates').all() as Array<{ id: string }>
        ).map((r) => r.id)
      );
      const tx = validateAndBuildTransaction(
        req.body,
        roommateIds,
        id,
        existing.created_at,
        existing.created_by_id,
        dataDir
      );
      const rawEditedById =
        authUser?.roommateId && roommateIds.has(authUser.roommateId)
          ? authUser.roommateId
          : req.body?.editedById
            ? String(req.body.editedById)
            : null;
      const editedById =
        rawEditedById && roommateIds.has(rawEditedById) ? rawEditedById : null;
      const editedAt = new Date().toISOString();
      db.prepare(
        `UPDATE transactions SET
          type = ?, title = ?, quantity = ?, amount_cents = ?, category = ?, date = ?,
          notes = ?, paid_by_id = ?, settlement_to_id = ?, split_mode = ?, splits_json = ?,
          receipt_path = ?, edited_by_id = ?, edited_at = ?
         WHERE id = ?`
      ).run(
        tx.type,
        tx.title,
        tx.quantity ?? 1,
        tx.amountCents,
        tx.category,
        tx.date,
        tx.notes,
        tx.paidById,
        tx.settlementToId,
        tx.splitMode,
        JSON.stringify(tx.splits),
        tx.receiptPath ?? null,
        editedById,
        editedAt,
        id
      );
      if (existing.receipt_path && existing.receipt_path !== tx.receiptPath) {
        deleteReceiptFile(dataDir, existing.receipt_path);
      }
      const curr = getLedgerState(db);
      logActivity(db, {
        actorUserId: authUser?.id ?? null,
        actorName: authUser?.displayName ?? 'System',
        action: 'tx_updated',
        entityType: 'transaction',
        entityId: id,
        summary: `Updated "${tx.title}" (${formatMoney(existing.amount_cents, curr.settings.currency)} → ${formatMoney(tx.amountCents, curr.settings.currency)})`,
        details: {
          before: {
            title: existing.title,
            amountCents: existing.amount_cents,
            date: existing.date,
          },
          after: {
            title: tx.title,
            amountCents: tx.amountCents,
            date: tx.date,
          },
        },
      });
      broadcastUpdate();
      res.json(getLedgerState(db));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/transactions/:id', (req, res) => {
    const authUser = getAuthUser(req);
    const { id } = req.params;
    const row = db
      .prepare('SELECT * FROM transactions WHERE id = ?')
      .get(id) as
      | {
          id: string;
          type: 'expense' | 'settlement';
          title: string;
          quantity: number;
          amount_cents: number;
          category: string;
          date: string;
          notes: string;
          paid_by_id: string;
          settlement_to_id: string | null;
          split_mode: SplitMode | null;
          splits_json: string;
          receipt_path: string | null;
          created_by_id: string | null;
          created_at: string;
        }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Transaction not found.' });
      return;
    }

    const curr = getLedgerState(db);
    const snapshot: Transaction = {
      id: row.id,
      type: row.type === 'settlement' ? 'settlement' : 'expense',
      title: row.title,
      quantity: row.quantity ?? 1,
      amountCents: row.amount_cents,
      category: row.category,
      date: row.date,
      notes: row.notes,
      paidById: row.paid_by_id,
      settlementToId: row.settlement_to_id,
      splitMode: row.split_mode,
      splits: JSON.parse(row.splits_json || '[]'),
      receiptPath: row.receipt_path,
      createdById: row.created_by_id,
      createdAt: row.created_at,
    };

    withTransaction(db, () => {
      db.prepare('DELETE FROM transactions WHERE id = ?').run(id);
      logActivity(db, {
        actorUserId: authUser?.id ?? null,
        actorName: authUser?.displayName ?? 'System',
        action: 'tx_deleted',
        entityType: 'transaction',
        entityId: id,
        summary: `Deleted "${row.title}" (${formatMoney(row.amount_cents, curr.settings.currency)})`,
        details: { snapshot, restored: false },
      });
    });

    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.post('/api/activity/:id/restore', (req, res) => {
    const authUser = getAuthUser(req);
    const row = db
      .prepare('SELECT * FROM activity_log WHERE id = ?')
      .get(req.params.id) as
      | {
          id: string;
          action: string;
          details_json: string | null;
        }
      | undefined;
    if (!row || row.action !== 'tx_deleted' || !row.details_json) {
      res.status(404).json({ error: 'Deleted transaction record not found.' });
      return;
    }
    const parsed = JSON.parse(row.details_json) as {
      snapshot?: Transaction;
      restored?: boolean;
    };
    if (!parsed.snapshot || parsed.restored) {
      res.status(400).json({ error: 'Transaction was already restored.' });
      return;
    }
    const snap = parsed.snapshot;
    const exists = db
      .prepare('SELECT id FROM transactions WHERE id = ?')
      .get(snap.id);
    if (exists) {
      res.status(400).json({ error: 'Transaction already exists.' });
      return;
    }

    withTransaction(db, () => {
      insertTxRow(snap);
      db.prepare('UPDATE activity_log SET details_json = ? WHERE id = ?').run(
        JSON.stringify({ ...parsed, restored: true }),
        row.id
      );
      logActivity(db, {
        actorUserId: authUser?.id ?? null,
        actorName: authUser?.displayName ?? 'System',
        action: 'tx_restored',
        entityType: 'transaction',
        entityId: snap.id,
        summary: `Restored "${snap.title}"`,
      });
    });

    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.post('/api/recurring', (req, res) => {
    try {
      const authUser = getAuthUser(req);
      const roommateIds = new Set(
        (
          db.prepare('SELECT id FROM roommates').all() as Array<{ id: string }>
        ).map((r) => r.id)
      );
      const title = String(req.body?.title ?? '').trim();
      const amountCents = Math.round(Number(req.body?.amountCents ?? 0));
      const category = String(req.body?.category ?? 'Rent & Utilities').trim() || 'Other';
      const paidById = String(req.body?.paidById ?? '');
      const frequency: RecurringFrequency =
        req.body?.frequency === 'weekly' ? 'weekly' : 'monthly';
      const dayOfMonth = Math.min(
        28,
        Math.max(1, Math.round(Number(req.body?.dayOfMonth ?? 1)))
      );
      const isVariable = req.body?.isVariable ? 1 : 0;
      const notes = String(req.body?.notes ?? '').trim().slice(0, MAX_NOTES_LEN);
      if (!title || title.length > MAX_TITLE_LEN) {
        throw new Error(`Title must be 1–${MAX_TITLE_LEN} chars.`);
      }
      if (!Number.isFinite(amountCents) || amountCents <= 0 || amountCents > MAX_AMOUNT_CENTS) {
        throw new Error('Amount must be greater than zero.');
      }
      if (!roommateIds.has(paidById)) {
        throw new Error('Select a valid payer.');
      }
      const splitMode: SplitMode =
        req.body?.splitMode === 'exact' ||
        req.body?.splitMode === 'percent' ||
        req.body?.splitMode === 'shares'
          ? req.body.splitMode
          : 'equal';
      const rawInputs = Array.isArray(req.body?.splitInputs)
        ? (req.body.splitInputs as Array<{ roommateId: string; value?: number }>).filter(
            (s) => roommateIds.has(s.roommateId)
          )
        : [];
      const splits = calculateSplits(amountCents, splitMode, rawInputs);
      const id = createId('rec');
      db.prepare(
        `INSERT INTO recurring_bills (
          id, title, amount_cents, category, paid_by_id, split_mode, splits_json,
          frequency, day_of_month, is_variable, active, notes, created_by_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
      ).run(
        id,
        title,
        amountCents,
        category,
        paidById,
        splitMode,
        JSON.stringify(splits),
        frequency,
        dayOfMonth,
        isVariable,
        notes,
        authUser?.roommateId ?? null,
        new Date().toISOString()
      );
      broadcastUpdate();
      res.status(201).json(getLedgerState(db));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/recurring/:id', (req, res) => {
    const existing = db
      .prepare('SELECT id, active FROM recurring_bills WHERE id = ?')
      .get(req.params.id) as { id: string; active: number } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Recurring bill not found.' });
      return;
    }
    const active =
      typeof req.body?.active === 'boolean'
        ? req.body.active
          ? 1
          : 0
        : existing.active;
    db.prepare('UPDATE recurring_bills SET active = ? WHERE id = ?').run(
      active,
      req.params.id
    );
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.delete('/api/recurring/:id', (req, res) => {
    db.prepare('DELETE FROM recurring_bills WHERE id = ?').run(req.params.id);
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.post('/api/recurring/:id/post', (req, res) => {
    try {
      const authUser = getAuthUser(req);
      const bill = db
        .prepare('SELECT * FROM recurring_bills WHERE id = ?')
        .get(req.params.id) as
        | {
            id: string;
            title: string;
            amount_cents: number;
            category: string;
            paid_by_id: string;
            split_mode: SplitMode;
            splits_json: string;
            frequency: RecurringFrequency;
            notes: string;
          }
        | undefined;
      if (!bill) {
        res.status(404).json({ error: 'Recurring bill not found.' });
        return;
      }
      const date =
        typeof req.body?.date === 'string' && isValidIsoDate(req.body.date)
          ? req.body.date
          : todayIsoDate();
      const amountCents =
        req.body?.amountCents !== undefined
          ? Math.round(Number(req.body.amountCents))
          : bill.amount_cents;
      const roommateIds = new Set(
        (
          db.prepare('SELECT id FROM roommates').all() as Array<{ id: string }>
        ).map((r) => r.id)
      );
      const existingSplits = JSON.parse(bill.splits_json || '[]') as Array<{
        roommateId: string;
        value?: number;
        amountCents: number;
      }>;
      const splitInputs = existingSplits
        .filter((s) => roommateIds.has(s.roommateId))
        .map((s) => ({
          roommateId: s.roommateId,
          value:
            bill.split_mode === 'exact' && amountCents === bill.amount_cents
              ? s.amountCents
              : s.value,
        }));
      const modeToUse: SplitMode =
        bill.split_mode === 'exact' && amountCents !== bill.amount_cents
          ? 'equal'
          : bill.split_mode;

      const tx = validateAndBuildTransaction(
        {
          type: 'expense',
          title: bill.title,
          quantity: 1,
          amountCents,
          category: bill.category,
          date,
          notes: bill.notes,
          paidById: bill.paid_by_id,
          splitMode: modeToUse,
          splitInputs,
        },
        roommateIds,
        undefined,
        undefined,
        authUser?.roommateId ?? null,
        dataDir
      );
      const periodKey = getCurrentPeriodKey(bill.frequency, date);

      withTransaction(db, () => {
        insertTxRow(tx);
        db.prepare(
          'UPDATE recurring_bills SET last_posted_period = ? WHERE id = ?'
        ).run(periodKey, bill.id);
        const curr = getLedgerState(db);
        logActivity(db, {
          actorUserId: authUser?.id ?? null,
          actorName: authUser?.displayName ?? 'System',
          action: 'recurring_posted',
          entityType: 'recurring_bill',
          entityId: bill.id,
          summary: `Posted recurring "${bill.title}" (${formatMoney(tx.amountCents, curr.settings.currency)})`,
        });
      });

      broadcastUpdate();
      res.status(201).json(getLedgerState(db));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/budgets', (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const category = String(req.body?.category ?? '').trim();
    const limitCents = Math.round(Number(req.body?.limitCents ?? 0));
    if (
      !category ||
      category.length > MAX_CATEGORY_LEN ||
      !Number.isFinite(limitCents) ||
      limitCents <= 0 ||
      limitCents > MAX_AMOUNT_CENTS
    ) {
      res.status(400).json({ error: 'Valid category and positive limit required.' });
      return;
    }
    const existing = db
      .prepare('SELECT id FROM budgets WHERE category = ?')
      .get(category) as { id: string } | undefined;
    if (existing) {
      db.prepare('UPDATE budgets SET limit_cents = ? WHERE id = ?').run(
        limitCents,
        existing.id
      );
    } else {
      db.prepare(
        'INSERT INTO budgets (id, category, limit_cents) VALUES (?, ?, ?)'
      ).run(createId('bg'), category, limitCents);
    }
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.delete('/api/budgets/:id', (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    db.prepare('DELETE FROM budgets WHERE id = ?').run(req.params.id);
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.patch('/api/settings', (req, res) => {
    const authUser = getAuthUser(req);
    const patch = req.body ?? {};
    const onlyTheme =
      patch.theme !== undefined &&
      patch.currency === undefined &&
      patch.householdName === undefined;
    if (!onlyTheme && authUser && authUser.role !== 'admin') {
      res.status(403).json({ error: 'Only admin can update household settings.' });
      return;
    }
    updateSettingsInDb(db, patch);
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.get('/api/backups', (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    res.json(listDatabaseBackups(dataDir));
  });

  app.post('/api/backups', async (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    try {
      const info = await runDatabaseBackup(db, dataDir, 'manual');
      res.status(201).json(info);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/backups/:filename', (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const filePath = resolveBackupFile(dataDir, req.params.filename);
    if (!filePath) {
      res.status(404).json({ error: 'Backup not found.' });
      return;
    }
    res.download(filePath, req.params.filename);
  });

  app.post('/api/data/reset', (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const mode = req.body?.mode === 'demo' ? 'demo' : 'empty';
    clearAllReceipts(dataDir);
    if (mode === 'demo') {
      seedDemoData(db);
    } else {
      clearAllData(db);
    }
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.post('/api/data/import', (req, res) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const incoming = req.body as Partial<LedgerState>;
    if (
      !Array.isArray(incoming?.roommates) ||
      incoming.roommates.length === 0 ||
      incoming.roommates.length > 100 ||
      !Array.isArray(incoming?.transactions) ||
      incoming.transactions.length > MAX_IMPORT_ITEMS ||
      (incoming.budgets !== undefined &&
        (!Array.isArray(incoming.budgets) || incoming.budgets.length > 100))
    ) {
      res.status(400).json({ error: 'Invalid backup JSON structure.' });
      return;
    }

    try {
      const normalizedRoommates = incoming.roommates.map((r, idx) => {
        const id = typeof r?.id === 'string' ? r.id.trim() : '';
        const name = typeof r?.name === 'string' ? r.name.trim() : '';
        if (!id || !name || name.length > MAX_NAME_LEN) {
          throw new Error(`Invalid roommate at index ${idx}.`);
        }
        const rawColor = typeof r?.color === 'string' ? r.color.trim() : '';
        const color = /^#[0-9a-fA-F]{6}$/.test(rawColor)
          ? rawColor
          : pickAvatarColor(idx);
        return {
          id,
          name,
          isSelf: Boolean(r?.isSelf),
          color,
          upiId: typeof r?.upiId === 'string' ? r.upiId.trim().slice(0, 100) : '',
          archived: Boolean(r?.archived),
          createdAt:
            typeof r?.createdAt === 'string' && r.createdAt
              ? r.createdAt
              : new Date().toISOString(),
        };
      });

      const importedRoommateIds = new Set(normalizedRoommates.map((r) => r.id));

      const normalizedTxs = incoming.transactions.map((tx, idx) => {
        const rawRecord = tx as unknown as Record<string, unknown>;
        const normalizedRecord =
          !Array.isArray(rawRecord?.splitInputs) && Array.isArray(tx?.splits)
            ? {
                ...rawRecord,
                splitInputs: tx.splits.map((s) => ({
                  roommateId: s.roommateId,
                  value: s.value ?? s.amountCents,
                })),
              }
            : rawRecord;
        const built = validateAndBuildTransaction(
          normalizedRecord,
          importedRoommateIds,
          typeof tx?.id === 'string' && tx.id.trim() ? tx.id.trim() : undefined,
          typeof tx?.createdAt === 'string' && tx.createdAt
            ? tx.createdAt
            : undefined,
          typeof tx?.createdById === 'string' &&
            importedRoommateIds.has(tx.createdById)
            ? tx.createdById
            : null,
          dataDir
        );
        const editedById =
          typeof tx?.editedById === 'string' &&
          importedRoommateIds.has(tx.editedById)
            ? tx.editedById
            : null;
        const editedAt = typeof tx?.editedAt === 'string' ? tx.editedAt : null;
        if (!built.id) {
          throw new Error(`Invalid transaction id at index ${idx}.`);
        }
        return { ...built, editedById, editedAt };
      });

      const normalizedBudgets = (incoming.budgets ?? []).map((b, idx) => {
        const id =
          typeof b?.id === 'string' && b.id.trim()
            ? b.id.trim()
            : createId('bg');
        const category = typeof b?.category === 'string' ? b.category.trim() : '';
        const limitCents = Math.round(Number(b?.limitCents ?? 0));
        if (
          !category ||
          category.length > MAX_CATEGORY_LEN ||
          !Number.isFinite(limitCents) ||
          limitCents <= 0 ||
          limitCents > MAX_AMOUNT_CENTS
        ) {
          throw new Error(`Invalid budget at index ${idx}.`);
        }
        return { id, category, limitCents };
      });

      withTransaction(db, () => {
        db.exec(`
          DELETE FROM transactions;
          DELETE FROM budgets;
          DELETE FROM roommates;
        `);

        const insRm = db.prepare(
          'INSERT INTO roommates (id, name, is_self, color, upi_id, archived, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        );
        for (const r of normalizedRoommates) {
          insRm.run(
            r.id,
            r.name,
            r.isSelf ? 1 : 0,
            r.color,
            r.upiId,
            r.archived ? 1 : 0,
            r.createdAt
          );
        }

        const insTx = db.prepare(
          `INSERT INTO transactions (
            id, scope, type, title, quantity, amount_cents, category, date, notes,
            paid_by_id, settlement_to_id, split_mode, splits_json, receipt_path, created_by_id, edited_by_id, edited_at, created_at
          ) VALUES (?, 'roommate', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const tx of normalizedTxs) {
          insTx.run(
            tx.id,
            tx.type,
            tx.title,
            tx.quantity ?? 1,
            tx.amountCents,
            tx.category,
            tx.date,
            tx.notes,
            tx.paidById,
            tx.settlementToId,
            tx.splitMode,
            JSON.stringify(tx.splits),
            tx.receiptPath ?? null,
            tx.createdById ?? null,
            tx.editedById,
            tx.editedAt,
            tx.createdAt
          );
        }

        const insBg = db.prepare(
          'INSERT INTO budgets (id, category, limit_cents) VALUES (?, ?, ?)'
        );
        for (const b of normalizedBudgets) {
          insBg.run(b.id, b.category, b.limitCents);
        }

        if (incoming.settings) {
          updateSettingsInDb(db, incoming.settings);
        }

        // Keep user->roommate links valid after roommate table replacement
        const selfImported =
          normalizedRoommates.find((r) => r.isSelf)?.id ??
          normalizedRoommates[0]?.id ??
          null;
        const existingUsers = db
          .prepare('SELECT id, role, roommate_id FROM users')
          .all() as Array<{ id: string; role: string; roommate_id: string | null }>;
        for (const u of existingUsers) {
          if (u.roommate_id && !importedRoommateIds.has(u.roommate_id)) {
            if (u.role === 'admin' && selfImported) {
              const taken = db
                .prepare('SELECT id FROM users WHERE roommate_id = ? AND id != ?')
                .get(selfImported, u.id);
              db.prepare('UPDATE users SET roommate_id = ? WHERE id = ?').run(
                taken ? null : selfImported,
                u.id
              );
            } else {
              db.prepare('UPDATE users SET roommate_id = NULL WHERE id = ?').run(
                u.id
              );
            }
          }
        }
        const pendingInvites = db
          .prepare('SELECT id, roommate_id FROM invites WHERE used_at IS NULL AND roommate_id IS NOT NULL')
          .all() as Array<{ id: string; roommate_id: string }>;
        for (const inv of pendingInvites) {
          if (!importedRoommateIds.has(inv.roommate_id)) {
            db.prepare('DELETE FROM invites WHERE id = ?').run(inv.id);
          }
        }
      });

      broadcastUpdate();
      res.json(getLedgerState(db));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/export/csv', (_req, res) => {
    const state = getLedgerState(db);
    const csv = transactionsToCsv(state.transactions, state.roommates);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="exp-expenses.csv"'
    );
    res.send(csv);
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (
        err instanceof SyntaxError &&
        'status' in err &&
        err.status === 400
      ) {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
      }
      res.status(500).json({ error: 'Internal server error.' });
    }
  );

  return app;
}

function validateAndBuildTransaction(
  body: Record<string, unknown>,
  validRoommateIds: Set<string>,
  forcedId?: string,
  forcedCreatedAt?: string,
  forcedCreatedById?: string | null,
  dataDir?: string
): Transaction {
  const type = body?.type === 'settlement' ? 'settlement' : 'expense';
  const title = String(body?.title ?? '').trim();
  const rawQty = Number(body?.quantity ?? 1);
  const quantity = Number.isFinite(rawQty) ? Math.round(rawQty) : 0;
  const amountCents = Math.round(Number(body?.amountCents ?? 0));
  const category = String(body?.category ?? 'Other').trim() || 'Other';
  const date = String(body?.date ?? '').trim();
  const notes = String(body?.notes ?? '').trim();
  const paidById = body?.paidById ? String(body.paidById) : '';
  const rawReceiptPath =
    typeof body?.receiptPath === 'string' && body.receiptPath.trim()
      ? body.receiptPath.trim()
      : null;
  const receiptPath =
    rawReceiptPath && dataDir && resolveReceiptFile(dataDir, rawReceiptPath)
      ? rawReceiptPath
      : null;
  const rawCreatedBy =
    forcedCreatedById !== undefined
      ? forcedCreatedById
      : body?.createdById
        ? String(body.createdById)
        : null;
  const createdById =
    rawCreatedBy && validRoommateIds.has(rawCreatedBy) ? rawCreatedBy : null;

  if (!title || title.length > MAX_TITLE_LEN) {
    throw new Error(
      `Item description must be between 1 and ${MAX_TITLE_LEN} characters.`
    );
  }
  if (category.length > MAX_CATEGORY_LEN) {
    throw new Error(`Category cannot exceed ${MAX_CATEGORY_LEN} characters.`);
  }
  if (notes.length > MAX_NOTES_LEN) {
    throw new Error(`Notes cannot exceed ${MAX_NOTES_LEN} characters.`);
  }
  if (quantity < 1 || quantity > MAX_QUANTITY) {
    throw new Error(`Quantity must be between 1 and ${MAX_QUANTITY}.`);
  }
  if (
    !Number.isFinite(amountCents) ||
    amountCents <= 0 ||
    amountCents > MAX_AMOUNT_CENTS
  ) {
    throw new Error('Amount must be greater than zero and within bounds.');
  }
  if (!isValidIsoDate(date)) {
    throw new Error('Enter a valid calendar date (YYYY-MM-DD).');
  }
  if (!paidById || !validRoommateIds.has(paidById)) {
    throw new Error('Select a valid roommate who paid.');
  }

  if (type === 'settlement') {
    const settlementToId = body?.settlementToId
      ? String(body.settlementToId)
      : null;
    if (
      !settlementToId ||
      !validRoommateIds.has(settlementToId) ||
      settlementToId === paidById
    ) {
      throw new Error('Select a different recipient for settlement.');
    }
    return {
      id: forcedId ?? createId('tx'),
      type: 'settlement',
      title,
      quantity: 1,
      amountCents,
      category: 'Settlement',
      date,
      notes,
      paidById,
      settlementToId,
      splitMode: null,
      splits: [],
      receiptPath,
      createdById,
      createdAt: forcedCreatedAt ?? new Date().toISOString(),
    };
  }

  const splitMode: SplitMode =
    body?.splitMode === 'exact' ||
    body?.splitMode === 'percent' ||
    body?.splitMode === 'shares'
      ? body.splitMode
      : 'equal';

  const rawInputs = Array.isArray(body?.splitInputs)
    ? (body.splitInputs as Array<{ roommateId: string; value?: number }>).filter(
        (s) => validRoommateIds.has(s.roommateId)
      )
    : [];

  const splits = calculateSplits(amountCents, splitMode, rawInputs);

  return {
    id: forcedId ?? createId('tx'),
    type: 'expense',
    title,
    quantity,
    amountCents,
    category,
    date,
    notes,
    paidById,
    settlementToId: null,
    splitMode,
    splits,
    receiptPath,
    createdById,
    createdAt: forcedCreatedAt ?? new Date().toISOString(),
  };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isDirectRun) {
  const dbPath =
    process.env.DB_PATH ??
    process.env.LEDGER_DB_PATH ??
    path.resolve(process.cwd(), 'data', 'ledger.db');
  const dataDir = path.dirname(path.resolve(dbPath));
  const db = openDatabase(dbPath);
  const app = createApp(db, { dataDir });
  const port = Number(process.env.PORT ?? 3001);

  ensureDailyBackup(db, dataDir).catch((err) => {
    console.error('Initial daily backup failed:', err);
  });
  const backupTimer = setInterval(() => {
    ensureDailyBackup(db, dataDir).catch((err) => {
      console.error('Scheduled daily backup failed:', err);
    });
  }, 6 * 60 * 60 * 1000);
  backupTimer.unref();

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`exp running on http://localhost:${port}`);
  });

  const shutdown = () => {
    clearInterval(backupTimer);
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
