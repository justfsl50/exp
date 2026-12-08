import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import {
  clearAllData,
  createId,
  createSessionToken,
  getLedgerState,
  hasAppPassword,
  openDatabase,
  pickAvatarColor,
  rotateSessionSecret,
  seedDemoData,
  setAppPassword,
  updateSettingsInDb,
  verifyAppPassword,
  verifySessionToken,
  withTransaction,
} from './db.ts';
import {
  calculateSplits,
  isValidIsoDate,
  transactionsToCsv,
} from '../shared/finance.ts';
import type { LedgerState, SplitMode, Transaction } from '../shared/types.ts';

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

export function createApp(db: DatabaseSync) {
  const app = express();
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

  app.use(express.json({ limit: '2mb' }));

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

  const isAuthenticated = (req: express.Request): boolean => {
    if (!hasAppPassword(db)) return false;
    const cookies = getCookies(req);
    return verifySessionToken(db, cookies.ledger_session);
  };

  const setSessionCookie = (req: express.Request, res: express.Response) => {
    const token = createSessionToken(db);
    const secureFlag = req.secure ? '; Secure' : '';
    res.setHeader(
      'Set-Cookie',
      `ledger_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secureFlag}`
    );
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
    res.json({
      hasPassword: hasAppPassword(db),
      authenticated: isAuthenticated(req),
      householdName: state.settings.householdName,
    });
  });

  app.post('/api/auth/setup', (req, res) => {
    if (isAuthRateLimited(req, res)) return;
    if (hasAppPassword(db)) {
      recordAuthAttempt(req);
      res.status(400).json({ error: 'Password is already configured.' });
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
    setAppPassword(db, password);
    clearAuthAttempts(req);
    setSessionCookie(req, res);
    res.status(201).json({ ok: true });
  });

  app.post('/api/auth/login', (req, res) => {
    if (isAuthRateLimited(req, res)) return;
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
    const secureFlag = req.secure ? '; Secure' : '';
    res.setHeader(
      'Set-Cookie',
      `ledger_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`
    );
    res.json({ ok: true });
  });

  app.post('/api/auth/password', (req, res) => {
    if (!isAuthenticated(req)) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    if (isAuthRateLimited(req, res)) return;
    const currentPassword = String(req.body?.currentPassword ?? '');
    const newPassword = String(req.body?.newPassword ?? '');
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

  app.post('/api/roommates', (req, res) => {
    const name = String(req.body?.name ?? '').trim();
    if (!name || name.length > MAX_NAME_LEN) {
      res.status(400).json({
        error: `Roommate name must be between 1 and ${MAX_NAME_LEN} characters.`,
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
    const createdAt = new Date().toISOString();
    db.prepare(
      'INSERT INTO roommates (id, name, is_self, color, created_at) VALUES (?, ?, 0, ?, ?)'
    ).run(id, name, color, createdAt);
    broadcastUpdate();
    res.status(201).json(getLedgerState(db));
  });

  app.patch('/api/roommates/:id', (req, res) => {
    const { id } = req.params;
    const name = String(req.body?.name ?? '').trim();
    if (!name || name.length > MAX_NAME_LEN) {
      res.status(400).json({
        error: `Name must be between 1 and ${MAX_NAME_LEN} characters.`,
      });
      return;
    }
    const rawColor =
      typeof req.body?.color === 'string' ? req.body.color.trim() : '';
    const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : null;
    if (color) {
      db.prepare('UPDATE roommates SET name = ?, color = ? WHERE id = ?').run(
        name,
        color,
        id
      );
    } else {
      db.prepare('UPDATE roommates SET name = ? WHERE id = ?').run(name, id);
    }
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.delete('/api/roommates/:id', (req, res) => {
    const { id } = req.params;
    const row = db
      .prepare('SELECT is_self FROM roommates WHERE id = ?')
      .get(id) as { is_self: number } | undefined;
    if (!row) {
      res.status(404).json({ error: 'Roommate not found.' });
      return;
    }
    if (row.is_self) {
      res.status(400).json({ error: 'Cannot delete primary profile.' });
      return;
    }
    const usedInTx = db
      .prepare(
        'SELECT id FROM transactions WHERE paid_by_id = ? OR settlement_to_id = ? LIMIT 1'
      )
      .get(id, id);
    const allTxs = db
      .prepare('SELECT splits_json FROM transactions')
      .all() as Array<{ splits_json: string }>;
    const inSplits = allTxs.some((t) =>
      JSON.parse(t.splits_json || '[]').some(
        (s: { roommateId: string }) => s.roommateId === id
      )
    );

    if (usedInTx || inSplits) {
      res.status(400).json({
        error:
          'This roommate is part of existing expenses. Remove or edit those expenses first.',
      });
      return;
    }

    db.prepare('DELETE FROM roommates WHERE id = ?').run(id);
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  const insertTxRow = (tx: Transaction) => {
    db.prepare(
      `INSERT INTO transactions (
        id, scope, type, title, quantity, amount_cents, category, date, notes,
        paid_by_id, settlement_to_id, split_mode, splits_json, created_by_id, created_at
      ) VALUES (?, 'roommate', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
      tx.createdById ?? null,
      tx.createdAt
    );
  };

  app.post('/api/transactions', (req, res) => {
    try {
      const roommateIds = new Set(
        (
          db.prepare('SELECT id FROM roommates').all() as Array<{ id: string }>
        ).map((r) => r.id)
      );
      const tx = validateAndBuildTransaction(req.body, roommateIds);
      insertTxRow(tx);
      broadcastUpdate();
      res.status(201).json(getLedgerState(db));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/transactions/batch', (req, res) => {
    try {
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

      const built: Transaction[] = rawItems.map(
        (item: Record<string, unknown>, idx: number) => {
          try {
            return validateAndBuildTransaction(item, roommateIds);
          } catch (err) {
            throw new Error(`Row ${idx + 1}: ${(err as Error).message}`);
          }
        }
      );

      withTransaction(db, () => {
        for (const tx of built) {
          insertTxRow(tx);
        }
      });

      broadcastUpdate();
      res.status(201).json(getLedgerState(db));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.put('/api/transactions/:id', (req, res) => {
    try {
      const { id } = req.params;
      const existing = db
        .prepare('SELECT created_at, created_by_id FROM transactions WHERE id = ?')
        .get(id) as { created_at: string; created_by_id: string | null } | undefined;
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
        existing.created_by_id
      );
      const rawEditedById = req.body?.editedById
        ? String(req.body.editedById)
        : null;
      const editedById =
        rawEditedById && roommateIds.has(rawEditedById) ? rawEditedById : null;
      const editedAt = new Date().toISOString();
      db.prepare(
        `UPDATE transactions SET
          type = ?, title = ?, quantity = ?, amount_cents = ?, category = ?, date = ?,
          notes = ?, paid_by_id = ?, settlement_to_id = ?, split_mode = ?, splits_json = ?,
          edited_by_id = ?, edited_at = ?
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
        editedById,
        editedAt,
        id
      );
      broadcastUpdate();
      res.json(getLedgerState(db));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/transactions/:id', (req, res) => {
    db.prepare('DELETE FROM transactions WHERE id = ?').run(req.params.id);
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.post('/api/budgets', (req, res) => {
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
    db.prepare('DELETE FROM budgets WHERE id = ?').run(req.params.id);
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.patch('/api/settings', (req, res) => {
    updateSettingsInDb(db, req.body ?? {});
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.post('/api/data/reset', (req, res) => {
    const mode = req.body?.mode === 'demo' ? 'demo' : 'empty';
    if (mode === 'demo') {
      seedDemoData(db);
    } else {
      clearAllData(db);
    }
    broadcastUpdate();
    res.json(getLedgerState(db));
  });

  app.post('/api/data/import', (req, res) => {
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
            : null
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
          'INSERT INTO roommates (id, name, is_self, color, created_at) VALUES (?, ?, ?, ?, ?)'
        );
        for (const r of normalizedRoommates) {
          insRm.run(r.id, r.name, r.isSelf ? 1 : 0, r.color, r.createdAt);
        }

        const insTx = db.prepare(
          `INSERT INTO transactions (
            id, scope, type, title, quantity, amount_cents, category, date, notes,
            paid_by_id, settlement_to_id, split_mode, splits_json, created_by_id, edited_by_id, edited_at, created_at
          ) VALUES (?, 'roommate', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
  forcedCreatedById?: string | null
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
    createdById,
    createdAt: forcedCreatedAt ?? new Date().toISOString(),
  };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isDirectRun) {
  const db = openDatabase(process.env.DB_PATH ?? process.env.LEDGER_DB_PATH);
  const app = createApp(db);
  const port = Number(process.env.PORT ?? 3001);
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`exp running on http://localhost:${port}`);
  });

  const shutdown = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
