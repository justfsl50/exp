import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  ActivityEntry,
  AppSettings,
  AuthUser,
  Budget,
  InviteInfo,
  LedgerState,
  RecurringBill,
  RecurringFrequency,
  Roommate,
  SplitItem,
  SplitMode,
  Transaction,
} from '../shared/types.ts';
import { calculateSplits } from '../shared/finance.ts';

const AVATAR_COLORS = [
  '#111827',
  '#2563eb',
  '#059669',
  '#d97706',
  '#7c3aed',
  '#db2777',
];

export function createId(prefix = 'id'): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

export function openDatabase(dbPath?: string): DatabaseSync {
  const resolvedPath =
    dbPath ?? path.resolve(process.cwd(), 'data', 'ledger.db');
  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }
  const db = new DatabaseSync(resolvedPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS roommates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      is_self INTEGER NOT NULL DEFAULT 0,
      color TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL DEFAULT 'roommate',
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      amount_cents INTEGER NOT NULL,
      category TEXT NOT NULL,
      date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      paid_by_id TEXT NOT NULL,
      settlement_to_id TEXT,
      split_mode TEXT,
      splits_json TEXT NOT NULL DEFAULT '[]',
      created_by_id TEXT,
      edited_by_id TEXT,
      edited_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS budgets (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL UNIQUE,
      limit_cents INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  ensureMigrations(db);
  ensureInitialized(db);
  return db;
}

function ensureMigrations(db: DatabaseSync): void {
  const rmCols = db.prepare('PRAGMA table_info(roommates)').all() as Array<{
    name: string;
  }>;
  if (!rmCols.some((c) => c.name === 'upi_id')) {
    db.exec("ALTER TABLE roommates ADD COLUMN upi_id TEXT NOT NULL DEFAULT ''");
  }
  if (!rmCols.some((c) => c.name === 'archived')) {
    db.exec('ALTER TABLE roommates ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
  }
  if (!rmCols.some((c) => c.name === 'email')) {
    db.exec("ALTER TABLE roommates ADD COLUMN email TEXT NOT NULL DEFAULT ''");
  }

  const cols = db.prepare('PRAGMA table_info(transactions)').all() as Array<{
    name: string;
  }>;
  if (!cols.some((c) => c.name === 'created_by_id')) {
    db.exec('ALTER TABLE transactions ADD COLUMN created_by_id TEXT');
  }
  if (!cols.some((c) => c.name === 'edited_by_id')) {
    db.exec('ALTER TABLE transactions ADD COLUMN edited_by_id TEXT');
  }
  if (!cols.some((c) => c.name === 'edited_at')) {
    db.exec('ALTER TABLE transactions ADD COLUMN edited_at TEXT');
  }
  if (!cols.some((c) => c.name === 'quantity')) {
    db.exec(
      'ALTER TABLE transactions ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1'
    );
  }
  if (!cols.some((c) => c.name === 'receipt_path')) {
    db.exec('ALTER TABLE transactions ADD COLUMN receipt_path TEXT');
  }

  db.exec(`
    DELETE FROM transactions WHERE scope = 'personal';
    DROP TABLE IF EXISTS recurring;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL DEFAULT '',
      email TEXT,
      google_sub TEXT,
      role TEXT NOT NULL DEFAULT 'member',
      roommate_id TEXT UNIQUE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invites (
      id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      roommate_id TEXT,
      mode TEXT NOT NULL DEFAULT 'join',
      role TEXT NOT NULL DEFAULT 'member',
      created_by_user_id TEXT,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      used_by_user_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recurring_bills (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      category TEXT NOT NULL,
      paid_by_id TEXT NOT NULL,
      split_mode TEXT NOT NULL,
      splits_json TEXT NOT NULL DEFAULT '[]',
      frequency TEXT NOT NULL DEFAULT 'monthly',
      day_of_month INTEGER NOT NULL DEFAULT 1,
      is_variable INTEGER NOT NULL DEFAULT 0,
      last_posted_period TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      notes TEXT NOT NULL DEFAULT '',
      created_by_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_log (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT,
      actor_name TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      details_json TEXT,
      created_at TEXT NOT NULL
    );
  `);

  const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{
    name: string;
  }>;
  if (!userCols.some((c) => c.name === 'email')) {
    db.exec('ALTER TABLE users ADD COLUMN email TEXT');
  }
  if (!userCols.some((c) => c.name === 'google_sub')) {
    db.exec('ALTER TABLE users ADD COLUMN google_sub TEXT');
  }

  const inviteCols = db.prepare('PRAGMA table_info(invites)').all() as Array<{
    name: string;
  }>;
  if (!inviteCols.some((c) => c.name === 'mode')) {
    db.exec("ALTER TABLE invites ADD COLUMN mode TEXT NOT NULL DEFAULT 'join'");
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique
      ON users(email) WHERE email IS NOT NULL AND email != '';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub_unique
      ON users(google_sub) WHERE google_sub IS NOT NULL AND google_sub != '';
  `);
}

function getSetting(db: DatabaseSync, key: string): string | null {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

function setSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}

function ensureInitialized(db: DatabaseSync): void {
  if (!getSetting(db, 'shareToken')) {
    setSetting(db, 'shareToken', crypto.randomBytes(6).toString('hex'));
  }
  if (!getSetting(db, 'sessionSecret')) {
    setSetting(db, 'sessionSecret', crypto.randomBytes(32).toString('hex'));
  }
  if (!getSetting(db, 'householdName')) {
    setSetting(db, 'householdName', 'exp');
  }
  if (process.env.APP_PASSWORD && !getSetting(db, 'passwordHash')) {
    setAppPassword(db, process.env.APP_PASSWORD);
  }
  if (getSetting(db, 'initialized')) return;

  seedDemoData(db);
  setSetting(db, 'initialized', '1');
}

function isoDateDaysAgo(daysAgo: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - daysAgo);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isoDateMonthsAgo(monthsAgo: number, day = 12): string {
  const dt = new Date();
  dt.setMonth(dt.getMonth() - monthsAgo);
  dt.setDate(Math.min(day, 28));
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const activeTxDbs = new WeakSet<DatabaseSync>();

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  if (activeTxDbs.has(db)) {
    return fn();
  }
  activeTxDbs.add(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error if transaction was already closed
    }
    throw err;
  } finally {
    activeTxDbs.delete(db);
  }
}

export function clearAllData(db: DatabaseSync): void {
  withTransaction(db, () => {
    db.exec(`
      DELETE FROM transactions;
      DELETE FROM budgets;
      DELETE FROM recurring_bills;
      DELETE FROM activity_log;
    `);
    const linkedUsers = db
      .prepare('SELECT roommate_id, display_name FROM users WHERE roommate_id IS NOT NULL')
      .all() as Array<{ roommate_id: string; display_name: string }>;

    if (linkedUsers.length > 0) {
      const keepIds = new Set(linkedUsers.map((u) => u.roommate_id));
      const allRm = db
        .prepare('SELECT id FROM roommates')
        .all() as Array<{ id: string }>;
      for (const r of allRm) {
        if (!keepIds.has(r.id)) {
          db.prepare('DELETE FROM roommates WHERE id = ?').run(r.id);
        } else {
          db.prepare('UPDATE roommates SET archived = 0 WHERE id = ?').run(r.id);
        }
      }
    } else {
      db.exec('DELETE FROM roommates');
      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO roommates (id, name, is_self, color, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run('rm_you', 'You', 1, AVATAR_COLORS[0], now);
    }

    if (!getSetting(db, 'currency')) {
      setSetting(db, 'currency', '$');
    }
    if (!getSetting(db, 'theme')) {
      setSetting(db, 'theme', 'light');
    }
    if (!getSetting(db, 'householdName')) {
      setSetting(db, 'householdName', 'exp');
    }
    if (!getSetting(db, 'shareToken')) {
      setSetting(db, 'shareToken', crypto.randomBytes(6).toString('hex'));
    }
    setSetting(db, 'initialized', '1');
  });
}

export function seedDemoData(db: DatabaseSync): void {
  withTransaction(db, () => {
    const linkedUsers = db
      .prepare(
        'SELECT roommate_id FROM users WHERE roommate_id IS NOT NULL'
      )
      .all() as Array<{ roommate_id: string }>;
    const keepIds = new Set(linkedUsers.map((u) => u.roommate_id));
    const existingRm = db
      .prepare('SELECT id, name, is_self, color, created_at FROM roommates')
      .all() as Array<{
      id: string;
      name: string;
      is_self: number;
      color: string;
      created_at: string;
    }>;

    db.exec(`
      DELETE FROM transactions;
      DELETE FROM budgets;
      DELETE FROM recurring_bills;
      DELETE FROM activity_log;
    `);

    const now = new Date().toISOString();
    for (const r of existingRm) {
      if (!keepIds.has(r.id)) {
        db.prepare('DELETE FROM roommates WHERE id = ?').run(r.id);
      } else {
        db.prepare('UPDATE roommates SET archived = 0 WHERE id = ?').run(r.id);
      }
    }

    const activeRoommates: Roommate[] = existingRm
      .filter((r) => keepIds.has(r.id))
      .map((r) => ({
        id: r.id,
        name: r.name,
        isSelf: Boolean(r.is_self),
        color: r.color,
        createdAt: r.created_at,
      }));

    if (activeRoommates.length === 0) {
      const you: Roommate = {
        id: 'rm_you',
        name: 'You',
        isSelf: true,
        color: '#111827',
        createdAt: now,
      };
      db.prepare(
        'INSERT INTO roommates (id, name, is_self, color, created_at) VALUES (?, ?, 1, ?, ?)'
      ).run(you.id, you.name, you.color, you.createdAt);
      activeRoommates.push(you);
    }

    for (const extra of [
      { id: 'rm_alex', name: 'Alex', color: '#2563eb' },
      { id: 'rm_sam', name: 'Sam', color: '#059669' },
    ]) {
      if (activeRoommates.length >= 3) break;
      if (!activeRoommates.some((r) => r.id === extra.id)) {
        db.prepare(
          'INSERT INTO roommates (id, name, is_self, color, created_at) VALUES (?, ?, 0, ?, ?)'
        ).run(extra.id, extra.name, extra.color, now);
        activeRoommates.push({
          id: extra.id,
          name: extra.name,
          isSelf: false,
          color: extra.color,
          createdAt: now,
        });
      }
    }

    const selfId =
      activeRoommates.find((r) => r.isSelf)?.id ?? activeRoommates[0].id;
    const secondId = activeRoommates[1]?.id ?? selfId;
    const thirdId = activeRoommates[2]?.id ?? secondId;
    const allIds = activeRoommates.map((r) => r.id);

  const sampleTxs: Transaction[] = [
    {
      id: createId('tx'),
      type: 'expense',
      title: 'Apartment Rent',
      quantity: 1,
      amountCents: 210000,
      category: 'Rent & Utilities',
      date: isoDateDaysAgo(5),
      notes: 'Monthly rent',
      paidById: selfId,
      settlementToId: null,
      splitMode: 'equal',
      splits: calculateSplits(
        210000,
        'equal',
        allIds.map((id) => ({ roommateId: id }))
      ),
      createdAt: now,
    },
    {
      id: createId('tx'),
      type: 'expense',
      title: 'Costco Grocery Run',
      quantity: 4,
      amountCents: 16800,
      category: 'Groceries',
      date: isoDateDaysAgo(3),
      notes: '',
      paidById: secondId,
      settlementToId: null,
      splitMode: 'equal',
      splits: calculateSplits(
        16800,
        'equal',
        allIds.map((id) => ({ roommateId: id }))
      ),
      createdAt: now,
    },
    {
      id: createId('tx'),
      type: 'expense',
      title: 'Fiber Internet & Power',
      quantity: 1,
      amountCents: 13500,
      category: 'Internet & Bills',
      date: isoDateDaysAgo(2),
      notes: '',
      paidById: thirdId,
      settlementToId: null,
      splitMode: 'equal',
      splits: calculateSplits(
        13500,
        'equal',
        allIds.map((id) => ({ roommateId: id }))
      ),
      createdAt: now,
    },
    {
      id: createId('tx'),
      type: 'settlement',
      title: `${activeRoommates[1]?.name ?? 'Alex'} settled part of rent`,
      quantity: 1,
      amountCents: 50000,
      category: 'Settlement',
      date: isoDateDaysAgo(1),
      notes: '',
      paidById: secondId,
      settlementToId: selfId,
      splitMode: null,
      splits: [],
      createdAt: now,
    },
    {
      id: createId('tx'),
      type: 'expense',
      title: 'Cleaning Supplies',
      quantity: 3,
      amountCents: 4800,
      category: 'Household Supplies',
      date: isoDateDaysAgo(1),
      notes: '',
      paidById: selfId,
      settlementToId: null,
      splitMode: 'equal',
      splits: calculateSplits(
        4800,
        'equal',
        allIds.map((id) => ({ roommateId: id }))
      ),
      createdAt: now,
    },
    {
      id: createId('tx'),
      type: 'expense',
      title: 'Last Month Rent',
      quantity: 1,
      amountCents: 210000,
      category: 'Rent & Utilities',
      date: isoDateMonthsAgo(1, 3),
      notes: '',
      paidById: selfId,
      settlementToId: null,
      splitMode: 'equal',
      splits: calculateSplits(
        210000,
        'equal',
        allIds.map((id) => ({ roommateId: id }))
      ),
      createdAt: now,
    },
    {
      id: createId('tx'),
      type: 'expense',
      title: 'Last Month Groceries',
      quantity: 6,
      amountCents: 31200,
      category: 'Groceries',
      date: isoDateMonthsAgo(1, 14),
      notes: '',
      paidById: secondId,
      settlementToId: null,
      splitMode: 'equal',
      splits: calculateSplits(
        31200,
        'equal',
        allIds.map((id) => ({ roommateId: id }))
      ),
      createdAt: now,
    },
  ];

  const insertTx = db.prepare(`
    INSERT INTO transactions (
      id, scope, type, title, quantity, amount_cents, category, date, notes,
      paid_by_id, settlement_to_id, split_mode, splits_json, created_at
    ) VALUES (?, 'roommate', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const tx of sampleTxs) {
    insertTx.run(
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
      tx.createdAt
    );
  }

  const budgets: Budget[] = [
    { id: createId('bg'), category: '__overall__', limitCents: 280000 },
    { id: createId('bg'), category: 'Rent & Utilities', limitCents: 215000 },
    { id: createId('bg'), category: 'Groceries', limitCents: 35000 },
    { id: createId('bg'), category: 'Internet & Bills', limitCents: 16000 },
  ];

  const insertBudget = db.prepare(
    'INSERT INTO budgets (id, category, limit_cents) VALUES (?, ?, ?)'
  );
  for (const b of budgets) {
    insertBudget.run(b.id, b.category, b.limitCents);
  }

  if (!getSetting(db, 'currency')) {
    setSetting(db, 'currency', '$');
  }
  if (!getSetting(db, 'theme')) {
    setSetting(db, 'theme', 'light');
  }
  if (!getSetting(db, 'householdName')) {
    setSetting(db, 'householdName', 'exp');
  }
  if (!getSetting(db, 'shareToken')) {
    setSetting(db, 'shareToken', crypto.randomBytes(6).toString('hex'));
  }
  setSetting(db, 'initialized', '1');
  });
}

export function getLedgerState(db: DatabaseSync): LedgerState {
  const roommateRows = db
    .prepare(
      `SELECT r.*, u.username AS linked_username
       FROM roommates r
       LEFT JOIN users u ON u.roommate_id = r.id
       ORDER BY r.archived ASC, r.is_self DESC, r.created_at ASC`
    )
    .all() as Array<{
    id: string;
    name: string;
    is_self: number;
    color: string;
    upi_id: string;
    archived: number;
    linked_username: string | null;
    created_at: string;
  }>;

  const roommates: Roommate[] = roommateRows.map((r) => ({
    id: r.id,
    name: r.name,
    isSelf: Boolean(r.is_self),
    color: r.color,
    upiId: r.upi_id ?? '',
    archived: Boolean(r.archived),
    linkedUsername: r.linked_username ?? null,
    createdAt: r.created_at,
  }));

  const txRows = db
    .prepare('SELECT * FROM transactions ORDER BY date DESC, created_at DESC')
    .all() as Array<{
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
    split_mode: 'equal' | 'exact' | 'percent' | 'shares' | null;
    splits_json: string;
    receipt_path: string | null;
    created_by_id: string | null;
    edited_by_id: string | null;
    edited_at: string | null;
    created_at: string;
  }>;

  const transactions: Transaction[] = txRows.map((t) => ({
    id: t.id,
    type: t.type === 'settlement' ? 'settlement' : 'expense',
    title: t.title,
    quantity: t.quantity ?? 1,
    amountCents: t.amount_cents,
    category: t.category,
    date: t.date,
    notes: t.notes,
    paidById: t.paid_by_id,
    settlementToId: t.settlement_to_id,
    splitMode: t.split_mode,
    splits: JSON.parse(t.splits_json || '[]'),
    receiptPath: t.receipt_path ?? null,
    createdById: t.created_by_id,
    editedById: t.edited_by_id,
    editedAt: t.edited_at,
    createdAt: t.created_at,
  }));

  const budgetRows = db
    .prepare(
      "SELECT * FROM budgets ORDER BY CASE WHEN category = '__overall__' THEN 0 ELSE 1 END, category ASC"
    )
    .all() as Array<{
    id: string;
    category: string;
    limit_cents: number;
  }>;

  const budgets: Budget[] = budgetRows.map((b) => ({
    id: b.id,
    category: b.category,
    limitCents: b.limit_cents,
  }));

  const recurringRows = db
    .prepare('SELECT * FROM recurring_bills ORDER BY active DESC, day_of_month ASC, created_at ASC')
    .all() as Array<{
    id: string;
    title: string;
    amount_cents: number;
    category: string;
    paid_by_id: string;
    split_mode: SplitMode;
    splits_json: string;
    frequency: RecurringFrequency;
    day_of_month: number;
    is_variable: number;
    last_posted_period: string | null;
    active: number;
    notes: string;
    created_by_id: string | null;
    created_at: string;
  }>;

  const recurringBills: RecurringBill[] = recurringRows.map((b) => ({
    id: b.id,
    title: b.title,
    amountCents: b.amount_cents,
    category: b.category,
    paidById: b.paid_by_id,
    splitMode: b.split_mode,
    splits: JSON.parse(b.splits_json || '[]') as SplitItem[],
    frequency: b.frequency === 'weekly' ? 'weekly' : 'monthly',
    dayOfMonth: b.day_of_month,
    isVariable: Boolean(b.is_variable),
    lastPostedPeriod: b.last_posted_period,
    active: Boolean(b.active),
    notes: b.notes ?? '',
    createdById: b.created_by_id,
    createdAt: b.created_at,
  }));

  const activityRows = db
    .prepare('SELECT * FROM activity_log ORDER BY created_at DESC LIMIT 100')
    .all() as Array<{
    id: string;
    actor_user_id: string | null;
    actor_name: string;
    action: string;
    entity_type: string;
    entity_id: string;
    summary: string;
    details_json: string | null;
    created_at: string;
  }>;

  const activityLog: ActivityEntry[] = activityRows.map((a) => ({
    id: a.id,
    actorUserId: a.actor_user_id,
    actorName: a.actor_name,
    action: a.action,
    entityType: a.entity_type,
    entityId: a.entity_id,
    summary: a.summary,
    details: a.details_json ? (JSON.parse(a.details_json) as Record<string, unknown>) : null,
    createdAt: a.created_at,
  }));

  const settings: AppSettings = {
    currency: getSetting(db, 'currency') ?? '$',
    theme: (getSetting(db, 'theme') as 'light' | 'dark') ?? 'light',
    householdName: getSetting(db, 'householdName') ?? 'exp',
    shareToken: getSetting(db, 'shareToken') ?? '',
  };

  return {
    roommates,
    transactions,
    budgets,
    recurringBills,
    activityLog,
    settings,
  };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPasswordHash(password: string, stored: string | null | undefined): boolean {
  if (!stored || !password) return false;
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  if (!salt || !hashHex || !/^[0-9a-fA-F]+$/.test(hashHex) || hashHex.length % 2 !== 0) {
    return false;
  }
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function hasAppPassword(db: DatabaseSync): boolean {
  return Boolean(getSetting(db, 'passwordHash'));
}

export function setAppPassword(db: DatabaseSync, password: string): void {
  setSetting(db, 'passwordHash', hashPassword(password));
}

export function verifyAppPassword(db: DatabaseSync, password: string): boolean {
  return verifyPasswordHash(password, getSetting(db, 'passwordHash'));
}

export function hasUsers(db: DatabaseSync): boolean {
  const row = db.prepare('SELECT COUNT(*) AS count FROM users').get() as {
    count: number;
  };
  return row.count > 0;
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidUsername(username: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{1,31}$/.test(username);
}

function mapUserRow(row: {
  id: string;
  username: string;
  display_name: string;
  role: string;
  roommate_id: string | null;
}): AuthUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role === 'admin' ? 'admin' : 'member',
    roommateId: row.roommate_id ?? null,
  };
}

export function getUserByUsername(
  db: DatabaseSync,
  username: string
): (AuthUser & { passwordHash: string }) | null {
  const norm = normalizeUsername(username);
  const row = db
    .prepare(
      'SELECT id, username, display_name, password_hash, role, roommate_id FROM users WHERE username = ?'
    )
    .get(norm) as
    | {
        id: string;
        username: string;
        display_name: string;
        password_hash: string;
        role: string;
        roommate_id: string | null;
      }
    | undefined;
  if (!row) return null;
  return { ...mapUserRow(row), passwordHash: row.password_hash };
}

export function findUserForLogin(
  db: DatabaseSync,
  identifier: string
): (AuthUser & { passwordHash: string }) | null {
  const clean = identifier.trim().toLowerCase();
  if (!clean) return null;
  const row = db
    .prepare(
      `SELECT id, username, display_name, password_hash, role, roommate_id
       FROM users
       WHERE LOWER(username) = ? OR LOWER(TRIM(display_name)) = ?
       ORDER BY CASE WHEN LOWER(username) = ? THEN 0 ELSE 1 END
       LIMIT 1`
    )
    .get(clean, clean, clean) as
    | {
        id: string;
        username: string;
        display_name: string;
        password_hash: string;
        role: string;
        roommate_id: string | null;
      }
    | undefined;
  if (!row) return null;
  return { ...mapUserRow(row), passwordHash: row.password_hash };
}

export function getUserById(db: DatabaseSync, userId: string): AuthUser | null {
  const row = db
    .prepare(
      'SELECT id, username, display_name, role, roommate_id FROM users WHERE id = ?'
    )
    .get(userId) as
    | {
        id: string;
        username: string;
        display_name: string;
        role: string;
        roommate_id: string | null;
      }
    | undefined;
  return row ? mapUserRow(row) : null;
}

export function updateUserPassword(
  db: DatabaseSync,
  userId: string,
  newPassword: string
): void {
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
    hashPassword(newPassword),
    userId
  );
  deleteUserSessionsForUser(db, userId);
}

export function createUserSession(db: DatabaseSync, userId: string): string {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_MAX_AGE_MS).toISOString();
  db.prepare(
    'INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(createId('sess'), userId, tokenHash, expiresAt, now.toISOString());
  return rawToken;
}

export function verifyUserSession(
  db: DatabaseSync,
  rawToken: string | undefined | null
): AuthUser | null {
  if (!rawToken) return null;
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.role, u.roommate_id, s.expires_at, r.archived AS rm_archived
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN roommates r ON r.id = u.roommate_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as
    | {
        id: string;
        username: string;
        display_name: string;
        role: string;
        roommate_id: string | null;
        expires_at: string;
        rm_archived: number | null;
      }
    | undefined;
  if (!row) return null;
  if (Date.parse(row.expires_at) <= Date.now() || row.rm_archived === 1) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return mapUserRow(row);
}

export function deleteUserSession(
  db: DatabaseSync,
  rawToken: string | undefined | null
): void {
  if (!rawToken) return;
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function deleteUserSessionsForUser(
  db: DatabaseSync,
  userId: string
): void {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

export function deriveUsernameFromName(
  db: DatabaseSync,
  name: string,
  excludeUserId?: string
): string {
  let base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '')
    .replace(/^[^a-z0-9]+/, '');
  if (base.length < 2) base = `user_${crypto.randomBytes(2).toString('hex')}`;
  base = base.slice(0, 24);
  let candidate = base;
  let count = 1;
  while (true) {
    const existing = db
      .prepare('SELECT id FROM users WHERE username = ?')
      .get(candidate) as { id: string } | undefined;
    if (!existing || existing.id === excludeUserId) {
      return candidate;
    }
    count += 1;
    candidate = `${base.slice(0, 24)}_${count}`;
  }
}

export function createAdminAndLinkSelf(
  db: DatabaseSync,
  opts: {
    username?: string;
    displayName: string;
    password: string;
  }
): AuthUser {
  const cleanName = opts.displayName.trim().slice(0, 60);
  if (!cleanName) {
    throw new Error('Name is required.');
  }
  const explicitUser = opts.username ? normalizeUsername(opts.username) : '';
  if (explicitUser && !isValidUsername(explicitUser)) {
    throw new Error('Enter a valid name (at least 2 letters or numbers).');
  }
  if (!opts.password) {
    throw new Error('Password is required.');
  }

  return withTransaction(db, () => {
    const normUser = explicitUser || deriveUsernameFromName(db, cleanName);
    const existing = db
      .prepare('SELECT id FROM users WHERE username = ?')
      .get(normUser);
    if (existing) {
      throw new Error('Name/username is already taken.');
    }
    const dupName = db
      .prepare('SELECT id FROM users WHERE LOWER(TRIM(display_name)) = ?')
      .get(cleanName.toLowerCase());
    if (dupName) {
      throw new Error('Another roommate account already uses that name.');
    }

    let selfRm = db
      .prepare('SELECT id FROM roommates WHERE is_self = 1 LIMIT 1')
      .get() as { id: string } | undefined;
    const now = new Date().toISOString();
    if (!selfRm) {
      const rmId = 'rm_you';
      db.prepare(
        'INSERT INTO roommates (id, name, is_self, color, created_at) VALUES (?, ?, 1, ?, ?)'
      ).run(rmId, cleanName, AVATAR_COLORS[0], now);
      selfRm = { id: rmId };
    } else {
      db.prepare('UPDATE roommates SET name = ? WHERE id = ?').run(
        cleanName,
        selfRm.id
      );
    }

    const userId = createId('usr');
    const pwHash = hashPassword(opts.password);
    db.prepare(
      'INSERT INTO users (id, username, display_name, password_hash, role, roommate_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(userId, normUser, cleanName, pwHash, 'admin', selfRm.id, now);

    setSetting(db, 'passwordHash', hashPassword(opts.password));

    return {
      id: userId,
      username: normUser,
      displayName: cleanName,
      role: 'admin',
      roommateId: selfRm.id,
    };
  });
}

export function listInvites(db: DatabaseSync): InviteInfo[] {
  const rows = db
    .prepare(
      `SELECT i.*, r.name AS roommate_name
       FROM invites i
       LEFT JOIN roommates r ON r.id = i.roommate_id
       ORDER BY i.created_at DESC`
    )
    .all() as Array<{
    id: string;
    token: string;
    roommate_id: string | null;
    roommate_name: string | null;
    mode: string | null;
    role: string;
    expires_at: string;
    used_at: string | null;
    created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    token: r.token,
    roommateId: r.roommate_id,
    roommateName: r.roommate_name,
    mode: r.mode === 'reset' ? 'reset' : 'join',
    role: r.role === 'admin' ? 'admin' : 'member',
    expiresAt: r.expires_at,
    usedAt: r.used_at,
    createdAt: r.created_at,
  }));
}

export function createInvite(
  db: DatabaseSync,
  opts: {
    roommateId: string | null;
    createdByUserId: string;
    ttlDays?: number;
    mode?: 'join' | 'reset';
  }
): InviteInfo {
  const token = crypto.randomBytes(12).toString('hex');
  const id = createId('inv');
  const now = new Date();
  const mode: 'join' | 'reset' = opts.mode === 'reset' ? 'reset' : 'join';
  const expiresAt = new Date(
    now.getTime() + (opts.ttlDays ?? 7) * 24 * 60 * 60 * 1000
  ).toISOString();
  let roommateName: string | null = null;
  let inviteRole: 'admin' | 'member' = 'member';

  if (mode === 'reset' && !opts.roommateId) {
    throw new Error('Select a roommate profile to issue a reset link.');
  }

  if (opts.roommateId) {
    const rm = db
      .prepare('SELECT id, name FROM roommates WHERE id = ?')
      .get(opts.roommateId) as { id: string; name: string } | undefined;
    if (!rm) throw new Error('Roommate not found.');
    const alreadyLinked = db
      .prepare('SELECT id, role FROM users WHERE roommate_id = ?')
      .get(opts.roommateId) as { id: string; role: string } | undefined;

    if (mode === 'join' && alreadyLinked) {
      throw new Error(
        'This roommate already has an account. Use a Reset Access link instead.'
      );
    }
    if (mode === 'reset') {
      if (!alreadyLinked) {
        throw new Error('This roommate does not have an account yet.');
      }
      inviteRole = alreadyLinked.role === 'admin' ? 'admin' : 'member';
    }
    roommateName = rm.name;
  }
  db.prepare(
    'INSERT INTO invites (id, token, roommate_id, mode, role, created_by_user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    id,
    token,
    opts.roommateId,
    mode,
    inviteRole,
    opts.createdByUserId,
    expiresAt,
    now.toISOString()
  );
  return {
    id,
    token,
    roommateId: opts.roommateId,
    roommateName,
    mode,
    role: inviteRole,
    expiresAt,
    usedAt: null,
    createdAt: now.toISOString(),
  };
}

export function getValidInviteByToken(
  db: DatabaseSync,
  token: string
): InviteInfo | null {
  const row = db
    .prepare(
      `SELECT i.*, r.name AS roommate_name
       FROM invites i
       LEFT JOIN roommates r ON r.id = i.roommate_id
       WHERE i.token = ?`
    )
    .get(token.trim()) as
    | {
        id: string;
        token: string;
        roommate_id: string | null;
        roommate_name: string | null;
        mode: string | null;
        role: string;
        expires_at: string;
        used_at: string | null;
        created_at: string;
      }
    | undefined;
  if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now()) {
    return null;
  }
  return {
    id: row.id,
    token: row.token,
    roommateId: row.roommate_id,
    roommateName: row.roommate_name,
    mode: row.mode === 'reset' ? 'reset' : 'join',
    role: row.role === 'admin' ? 'admin' : 'member',
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    createdAt: row.created_at,
  };
}

export function acceptInviteAndCreateUser(
  db: DatabaseSync,
  opts: {
    token: string;
    username?: string;
    displayName: string;
    password: string;
  }
): AuthUser {
  const cleanName = opts.displayName.trim().slice(0, 60);
  if (!cleanName) {
    throw new Error('Name is required.');
  }
  const explicitUser = opts.username ? normalizeUsername(opts.username) : '';
  if (explicitUser && !isValidUsername(explicitUser)) {
    throw new Error('Enter a valid name or username (at least 2 chars).');
  }
  if (!opts.password) {
    throw new Error('Password is required.');
  }

  return withTransaction(db, () => {
    const invite = getValidInviteByToken(db, opts.token);
    if (!invite) {
      throw new Error('Invite link is invalid or expired.');
    }

    const now = new Date().toISOString();
    const pwHash = hashPassword(opts.password);

    if (invite.mode === 'reset') {
      if (!invite.roommateId) {
        throw new Error('Reset link has no target roommate.');
      }
      const existingLinked = db
        .prepare('SELECT id, username FROM users WHERE roommate_id = ?')
        .get(invite.roommateId) as { id: string; username: string } | undefined;
      if (!existingLinked) {
        throw new Error('Target roommate account no longer exists.');
      }
      const nextUsername =
        explicitUser || existingLinked.username || deriveUsernameFromName(db, cleanName, existingLinked.id);
      const conflictUser = db
        .prepare('SELECT id FROM users WHERE username = ? AND id != ?')
        .get(nextUsername, existingLinked.id);
      if (conflictUser) {
        throw new Error('Name/username is already taken.');
      }
      const dupDisplay = db
        .prepare(
          'SELECT id FROM users WHERE LOWER(TRIM(display_name)) = ? AND id != ?'
        )
        .get(cleanName.toLowerCase(), existingLinked.id);
      if (dupDisplay) {
        throw new Error('Another roommate account already uses that name.');
      }

      db.prepare(
        'UPDATE users SET username = ?, display_name = ?, password_hash = ? WHERE id = ?'
      ).run(nextUsername, cleanName, pwHash, existingLinked.id);
      db.prepare('UPDATE roommates SET name = ? WHERE id = ?').run(
        cleanName,
        invite.roommateId
      );

      deleteUserSessionsForUser(db, existingLinked.id);
      db.prepare(
        'UPDATE invites SET used_at = ?, used_by_user_id = ? WHERE id = ?'
      ).run(now, existingLinked.id, invite.id);

      return getUserById(db, existingLinked.id)!;
    }

    const normUser = explicitUser || deriveUsernameFromName(db, cleanName);
    const existing = db
      .prepare('SELECT id FROM users WHERE username = ?')
      .get(normUser);
    if (existing) {
      throw new Error('Name/username is already taken.');
    }
    const dupName = db
      .prepare('SELECT id FROM users WHERE LOWER(TRIM(display_name)) = ?')
      .get(cleanName.toLowerCase());
    if (dupName) {
      throw new Error('Another roommate account already uses that name.');
    }

    let roommateId = invite.roommateId;
    if (roommateId) {
      const alreadyLinked = db
        .prepare('SELECT id FROM users WHERE roommate_id = ?')
        .get(roommateId);
      if (alreadyLinked) {
        throw new Error('This roommate already has an account.');
      }
      db.prepare('UPDATE roommates SET name = ?, archived = 0 WHERE id = ?').run(
        cleanName,
        roommateId
      );
    } else {
      const rmCount = (
        db.prepare('SELECT COUNT(*) AS count FROM roommates').get() as {
          count: number;
        }
      ).count;
      roommateId = createId('rm');
      db.prepare(
        'INSERT INTO roommates (id, name, is_self, color, created_at) VALUES (?, ?, 0, ?, ?)'
      ).run(roommateId, cleanName, pickAvatarColor(rmCount), now);
    }

    const userId = createId('usr');
    db.prepare(
      'INSERT INTO users (id, username, display_name, password_hash, role, roommate_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(
      userId,
      normUser,
      cleanName,
      pwHash,
      invite.role,
      roommateId,
      now
    );

    db.prepare(
      'UPDATE invites SET used_at = ?, used_by_user_id = ? WHERE id = ?'
    ).run(now, userId, invite.id);

    return {
      id: userId,
      username: normUser,
      displayName: cleanName,
      role: invite.role,
      roommateId,
    };
  });
}

export function upsertUserForRoommate(
  db: DatabaseSync,
  opts: {
    roommateId: string;
    name: string;
    password?: string;
  }
): void {
  const cleanName = opts.name.trim().slice(0, 60);
  if (!cleanName) return;

  withTransaction(db, () => {
    const existing = db
      .prepare('SELECT id FROM users WHERE roommate_id = ?')
      .get(opts.roommateId) as { id: string } | undefined;

    if (existing) {
      const dupName = db
        .prepare('SELECT id FROM users WHERE LOWER(TRIM(display_name)) = ? AND id != ?')
        .get(cleanName.toLowerCase(), existing.id);
      if (dupName) {
        throw new Error('Another roommate account already uses that name.');
      }
      db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(
        cleanName,
        existing.id
      );
      if (opts.password) {
        updateUserPassword(db, existing.id, opts.password);
      }
      return;
    }

    if (!opts.password) return;

    const existingNameConflict = db
      .prepare('SELECT id FROM users WHERE LOWER(TRIM(display_name)) = ?')
      .get(cleanName.toLowerCase());
    if (existingNameConflict) {
      throw new Error('Another roommate account already uses that name.');
    }

    const userId = createId('usr');
    const username = deriveUsernameFromName(db, cleanName);
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO users (id, username, display_name, password_hash, role, roommate_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(
      userId,
      username,
      cleanName,
      hashPassword(opts.password),
      'member',
      opts.roommateId,
      now
    );
  });
}

export function logActivity(
  db: DatabaseSync,
  entry: {
    actorUserId: string | null;
    actorName: string;
    action: string;
    entityType: string;
    entityId: string;
    summary: string;
    details?: Record<string, unknown> | null;
  }
): void {
  db.prepare(
    `INSERT INTO activity_log (
      id, actor_user_id, actor_name, action, entity_type, entity_id, summary, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    createId('act'),
    entry.actorUserId,
    entry.actorName,
    entry.action,
    entry.entityType,
    entry.entityId,
    entry.summary,
    entry.details ? JSON.stringify(entry.details) : null,
    new Date().toISOString()
  );
}

export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function rotateSessionSecret(db: DatabaseSync): string {
  const secret = crypto.randomBytes(32).toString('hex');
  setSetting(db, 'sessionSecret', secret);
  return secret;
}

export function createSessionToken(db: DatabaseSync): string {
  const secret =
    getSetting(db, 'sessionSecret') ?? rotateSessionSecret(db);
  const payload = Buffer.from(
    JSON.stringify({ iat: Date.now(), nonce: crypto.randomBytes(8).toString('hex') })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(
  db: DatabaseSync,
  token: string | undefined | null
): boolean {
  if (!token) return false;
  const secret = getSetting(db, 'sessionSecret');
  if (!secret) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig) return false;
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

  try {
    const parsed = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    ) as { iat?: unknown };
    if (typeof parsed.iat !== 'number' || !Number.isFinite(parsed.iat)) {
      return false;
    }
    const now = Date.now();
    if (parsed.iat > now + 60_000 || now - parsed.iat > SESSION_MAX_AGE_MS) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function getSelfRoommateIdFromDb(db: DatabaseSync): string | null {
  const row = db
    .prepare('SELECT id, name FROM roommates WHERE is_self = 1 LIMIT 1')
    .get() as { id: string; name: string } | undefined;
  return row ? row.id : null;
}

export function pickAvatarColor(index: number): string {
  return AVATAR_COLORS[index % AVATAR_COLORS.length];
}

export function updateSettingsInDb(
  db: DatabaseSync,
  patch: Partial<AppSettings>
): void {
  if (typeof patch.currency === 'string') {
    const cleanCurrency = patch.currency.trim().slice(0, 8);
    if (cleanCurrency) {
      setSetting(db, 'currency', cleanCurrency);
    }
  }
  if (patch.theme === 'light' || patch.theme === 'dark') {
    setSetting(db, 'theme', patch.theme);
  }
  if (typeof patch.householdName === 'string') {
    setSetting(
      db,
      'householdName',
      patch.householdName.trim().slice(0, 60) || 'exp'
    );
  }
}
