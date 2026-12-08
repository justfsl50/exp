import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  AppSettings,
  Budget,
  LedgerState,
  Roommate,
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
  db.exec("DELETE FROM transactions WHERE scope = 'personal'");
  db.exec('DROP TABLE IF EXISTS recurring');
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

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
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
  }
}

export function clearAllData(db: DatabaseSync): void {
  withTransaction(db, () => {
    db.exec(`
      DELETE FROM transactions;
      DELETE FROM budgets;
      DELETE FROM roommates;
    `);
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO roommates (id, name, is_self, color, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run('rm_you', 'You', 1, AVATAR_COLORS[0], now);

    setSetting(db, 'currency', '$');
    setSetting(db, 'theme', 'light');
    setSetting(db, 'householdName', 'exp');
    if (!getSetting(db, 'shareToken')) {
      setSetting(db, 'shareToken', crypto.randomBytes(6).toString('hex'));
    }
    setSetting(db, 'initialized', '1');
  });
}

export function seedDemoData(db: DatabaseSync): void {
  withTransaction(db, () => {
    db.exec(`
      DELETE FROM transactions;
      DELETE FROM budgets;
      DELETE FROM roommates;
    `);

  const now = new Date().toISOString();
  const roommates: Roommate[] = [
    { id: 'rm_you', name: 'You', isSelf: true, color: '#111827', createdAt: now },
    { id: 'rm_alex', name: 'Alex', isSelf: false, color: '#2563eb', createdAt: now },
    { id: 'rm_sam', name: 'Sam', isSelf: false, color: '#059669', createdAt: now },
  ];

  const insertRoommate = db.prepare(
    'INSERT INTO roommates (id, name, is_self, color, created_at) VALUES (?, ?, ?, ?, ?)'
  );
  for (const r of roommates) {
    insertRoommate.run(r.id, r.name, r.isSelf ? 1 : 0, r.color, r.createdAt);
  }

  const allIds = roommates.map((r) => r.id);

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
      paidById: 'rm_you',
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
      paidById: 'rm_alex',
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
      paidById: 'rm_sam',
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
      title: 'Alex settled part of rent',
      quantity: 1,
      amountCents: 50000,
      category: 'Settlement',
      date: isoDateDaysAgo(1),
      notes: '',
      paidById: 'rm_alex',
      settlementToId: 'rm_you',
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
      paidById: 'rm_you',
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
      paidById: 'rm_you',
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
      paidById: 'rm_alex',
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

  setSetting(db, 'currency', '$');
  setSetting(db, 'theme', 'light');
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
    .prepare('SELECT * FROM roommates ORDER BY is_self DESC, created_at ASC')
    .all() as Array<{
    id: string;
    name: string;
    is_self: number;
    color: string;
    created_at: string;
  }>;

  const roommates: Roommate[] = roommateRows.map((r) => ({
    id: r.id,
    name: r.name,
    isSelf: Boolean(r.is_self),
    color: r.color,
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
    settings,
  };
}

export function hasAppPassword(db: DatabaseSync): boolean {
  return Boolean(getSetting(db, 'passwordHash'));
}

export function setAppPassword(db: DatabaseSync, password: string): void {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  setSetting(db, 'passwordHash', `${salt}:${hash}`);
}

export function verifyAppPassword(db: DatabaseSync, password: string): boolean {
  const stored = getSetting(db, 'passwordHash');
  if (!stored) return false;
  const [salt, hashHex] = stored.split(':');
  if (!salt || !hashHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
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
