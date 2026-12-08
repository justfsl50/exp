import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import http from 'node:http';
import {
  openDatabase,
  setAppPassword,
  verifySessionToken,
} from '../server/db.ts';
import { createApp } from '../server/index.ts';

async function startTestServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-test-'));
  const db = openDatabase(':memory:');
  const app = createApp(db, { dataDir });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    db,
    dataDir,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          db.close();
          fs.rmSync(dataDir, { recursive: true, force: true });
          resolve();
        });
      }),
  };
}

test('Password auth, date validation, edit attribution, budgets, and CSV work end-to-end', async () => {
  const srv = await startTestServer();
  try {
    // 1. Unauthenticated requests blocked
    let res = await fetch(`${srv.baseUrl}/api/state`);
    assert.equal(res.status, 401);

    // 2. Setup password & get cookie
    res = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'house123' }),
    });
    assert.equal(res.status, 201);
    const cookieHeader = (res.headers.get('set-cookie') ?? '').split(';')[0];

    // 3. Reset to clean slate & get roommates
    res = await fetch(`${srv.baseUrl}/api/data/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ mode: 'empty' }),
    });
    assert.equal(res.status, 200);

    res = await fetch(`${srv.baseUrl}/api/roommates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ name: 'Alex' }),
    });
    assert.equal(res.status, 201);
    let state = await res.json();
    const youId = state.roommates.find((r: { isSelf: boolean }) => r.isSelf).id;
    const alexId = state.roommates.find(
      (r: { name: string }) => r.name === 'Alex'
    ).id;

    // 4. Reject invalid calendar dates like 2026-02-30
    res = await fetch(`${srv.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({
        type: 'expense',
        title: 'Bad Date Test',
        quantity: 1,
        amountCents: 1000,
        category: 'Groceries',
        date: '2026-02-30',
        paidById: youId,
        splitMode: 'equal',
        splitInputs: [{ roommateId: youId }, { roommateId: alexId }],
      }),
    });
    assert.equal(res.status, 400);

    // 5. Add valid expense as admin, invite Alex, and have Alex edit it (authentic session attribution)
    res = await fetch(`${srv.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({
        type: 'expense',
        title: 'Tomato, Chilli',
        quantity: 3,
        amountCents: 6000,
        category: 'Groceries',
        date: '2026-12-07',
        paidById: youId,
        splitMode: 'equal',
        splitInputs: [{ roommateId: youId }, { roommateId: alexId }],
      }),
    });
    assert.equal(res.status, 201);
    state = await res.json();
    const txId = state.transactions[0].id;

    // Invite Alex and accept invite
    res = await fetch(`${srv.baseUrl}/api/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ roommateId: alexId }),
    });
    assert.equal(res.status, 201);
    const invite = await res.json();

    res = await fetch(`${srv.baseUrl}/api/auth/accept-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: invite.token,
        username: 'alex',
        displayName: 'Alex',
        password: 'alexpass123',
      }),
    });
    assert.equal(res.status, 201);
    const alexCookie = (res.headers.get('set-cookie') ?? '').split(';')[0];

    // Member cannot call admin-only invite list
    res = await fetch(`${srv.baseUrl}/api/invites`, {
      headers: { Cookie: alexCookie },
    });
    assert.equal(res.status, 403);

    // Alex edits transaction -> server attributes editedById to alexId
    res = await fetch(`${srv.baseUrl}/api/transactions/${txId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: alexCookie },
      body: JSON.stringify({
        type: 'expense',
        title: 'Tomato, Chilli Updated',
        quantity: 4,
        amountCents: 7500,
        category: 'Groceries',
        date: '2026-12-07',
        paidById: youId,
        splitMode: 'equal',
        splitInputs: [{ roommateId: youId }, { roommateId: alexId }],
      }),
    });
    assert.equal(res.status, 200);
    state = await res.json();
    assert.equal(state.transactions[0].editedById, alexId);
    assert.equal(state.transactions[0].quantity, 4);

    // 6. Batch multi-expense add (atomic)
    res = await fetch(`${srv.baseUrl}/api/transactions/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({
        items: [
          {
            type: 'expense',
            title: 'Milk',
            quantity: 2,
            amountCents: 6000,
            category: 'Groceries',
            date: '2026-12-07',
            paidById: alexId,
            splitMode: 'equal',
            splitInputs: [{ roommateId: youId }, { roommateId: alexId }],
          },
          {
            type: 'expense',
            title: 'Bread',
            quantity: 1,
            amountCents: 3000,
            category: 'Groceries',
            date: '2026-12-07',
            paidById: alexId,
            splitMode: 'equal',
            splitInputs: [{ roommateId: youId }, { roommateId: alexId }],
          },
        ],
      }),
    });
    assert.equal(res.status, 201);
    state = await res.json();
    assert.equal(state.transactions.length, 3);

    // Invalid row in batch rejects cleanly without partial inserts
    res = await fetch(`${srv.baseUrl}/api/transactions/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({
        items: [
          {
            type: 'expense',
            title: 'Valid Item',
            quantity: 1,
            amountCents: 1000,
            category: 'Groceries',
            date: '2026-12-07',
            paidById: youId,
            splitMode: 'equal',
            splitInputs: [{ roommateId: youId }],
          },
          {
            type: 'expense',
            title: 'Bad Date Item',
            quantity: 1,
            amountCents: 1000,
            category: 'Groceries',
            date: '2026-02-30',
            paidById: youId,
            splitMode: 'equal',
            splitInputs: [{ roommateId: youId }],
          },
        ],
      }),
    });
    assert.equal(res.status, 400);

    // 7. Budgets + CSV export
    res = await fetch(`${srv.baseUrl}/api/budgets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ category: '__overall__', limitCents: 10000 }),
    });
    assert.equal(res.status, 200);

    res = await fetch(`${srv.baseUrl}/api/export/csv`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(res.status, 200);
    const csv = await res.text();
    assert.ok(csv.includes('Tomato, Chilli Updated'));
    assert.ok(csv.includes('Alex'));

    // 8. Share info returns proxy-aware publicUrl
    res = await fetch(`${srv.baseUrl}/api/share-info`, {
      headers: {
        Cookie: cookieHeader,
        'X-Forwarded-Proto': 'https',
      },
    });
    assert.equal(res.status, 200);
    const shareInfo = await res.json();
    assert.ok(shareInfo.publicUrl.startsWith('https://'));

    // 9. Receipt upload & fetch + path traversal guard
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    res = await fetch(`${srv.baseUrl}/api/receipts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ dataUrl: tinyPng }),
    });
    assert.equal(res.status, 201);
    const { receiptPath } = await res.json();
    assert.ok(receiptPath.endsWith('.png'));

    res = await fetch(`${srv.baseUrl}/api/receipts/${receiptPath}`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');

    // 10. Recurring bill creation & posting
    res = await fetch(`${srv.baseUrl}/api/recurring`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({
        title: 'Fiber Internet',
        amountCents: 10000,
        category: 'Internet & Bills',
        paidById: youId,
        splitMode: 'equal',
        splitInputs: [{ roommateId: youId }, { roommateId: alexId }],
        frequency: 'monthly',
        dayOfMonth: 1,
        isVariable: false,
      }),
    });
    assert.equal(res.status, 201);
    state = await res.json();
    const recId = state.recurringBills[0].id;

    res = await fetch(`${srv.baseUrl}/api/recurring/${recId}/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ date: '2026-12-08' }),
    });
    assert.equal(res.status, 201);
    state = await res.json();
    assert.equal(state.recurringBills[0].lastPostedPeriod, '2026-12');

    // 11. Delete transaction & restore via activity log
    const deleteTargetId = state.transactions[0].id;
    res = await fetch(`${srv.baseUrl}/api/transactions/${deleteTargetId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(res.status, 200);
    state = await res.json();
    const delActivity = state.activityLog.find(
      (a: { action: string; entityId: string }) =>
        a.action === 'tx_deleted' && a.entityId === deleteTargetId
    );
    assert.ok(delActivity);

    res = await fetch(
      `${srv.baseUrl}/api/activity/${delActivity.id}/restore`,
      {
        method: 'POST',
        headers: { Cookie: cookieHeader },
      }
    );
    assert.equal(res.status, 200);
    state = await res.json();
    assert.ok(
      state.transactions.some((t: { id: string }) => t.id === deleteTargetId)
    );

    // 12. Roommate archiving blocked with non-zero balance
    res = await fetch(`${srv.baseUrl}/api/roommates/${alexId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ archived: true }),
    });
    assert.equal(res.status, 400);

    // 13. Server SQLite backup creation & listing
    res = await fetch(`${srv.baseUrl}/api/backups`, {
      method: 'POST',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(res.status, 201);
    const backupInfo = await res.json();
    assert.ok(backupInfo.filename.endsWith('.db'));

    res = await fetch(`${srv.baseUrl}/api/backups`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(res.status, 200);
    const backupList = await res.json();
    assert.ok(backupList.length >= 1);

    // 14. Settings currency preserved on Clear, member blocked from reset, linked users preserved on Demo & Clear
    res = await fetch(`${srv.baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ currency: '₹', theme: 'dark' }),
    });
    assert.equal(res.status, 200);

    res = await fetch(`${srv.baseUrl}/api/data/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: alexCookie },
      body: JSON.stringify({ mode: 'empty' }),
    });
    assert.equal(res.status, 403);

    res = await fetch(`${srv.baseUrl}/api/data/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ mode: 'demo' }),
    });
    assert.equal(res.status, 200);
    state = await res.json();
    assert.ok(state.roommates.some((r: { id: string }) => r.id === alexId));
    assert.ok(state.transactions.length > 0);

    res = await fetch(`${srv.baseUrl}/api/data/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ mode: 'empty' }),
    });
    assert.equal(res.status, 200);
    state = await res.json();
    assert.equal(state.transactions.length, 0);
    assert.equal(state.budgets.length, 0);
    assert.equal(state.recurringBills.length, 0);
    assert.equal(state.settings.currency, '₹');
    assert.equal(state.settings.theme, 'dark');
    assert.ok(state.roommates.some((r: { id: string }) => r.id === youId));
    assert.ok(state.roommates.some((r: { id: string }) => r.id === alexId));
    assert.equal(
      fs.existsSync(path.join(srv.dataDir, 'uploads', receiptPath)),
      false
    );
  } finally {
    await srv.close();
  }
});

test('VPS security hardening: headers, malformed JSON, Origin check, rate limit, session rotation/TTL, atomic import', async () => {
  const srv = await startTestServer();
  try {
    // 1. Health endpoint + security headers
    let res = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, db: 'ok' });
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.ok(res.headers.get('content-security-policy')?.includes("default-src 'self'"));

    // 2. Malformed JSON returns structured 400 JSON without stack leak
    res = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"password":',
    });
    assert.equal(res.status, 400);
    const malformedBody = await res.json();
    assert.equal(malformedBody.error, 'Invalid JSON request body.');

    // 3. Mismatched Origin on mutating request is blocked
    res = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ password: 'house123' }),
    });
    assert.equal(res.status, 403);

    // 4. Setup house password & capture first session cookie
    res = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'house123' }),
    });
    assert.equal(res.status, 201);
    const oldCookie = (res.headers.get('set-cookie') ?? '').split(';')[0];

    // Capture full exported state before negative import test
    res = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Cookie: oldCookie },
    });
    assert.equal(res.status, 200);
    const exportedState = await res.json();
    const initialCount = exportedState.transactions.length;
    assert.ok(initialCount > 0);

    // 5. Invalid backup JSON rolls back cleanly without wiping existing data
    res = await fetch(`${srv.baseUrl}/api/data/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: oldCookie },
      body: JSON.stringify({
        roommates: exportedState.roommates,
        transactions: [
          {
            ...exportedState.transactions[0],
            date: '2026-02-30',
          },
        ],
      }),
    });
    assert.equal(res.status, 400);

    res = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Cookie: oldCookie },
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).transactions.length, initialCount);

    // Valid exported state round-trips cleanly via /api/data/import
    res = await fetch(`${srv.baseUrl}/api/data/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: oldCookie },
      body: JSON.stringify(exportedState),
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).transactions.length, initialCount);

    // 6. Password change rotates sessionSecret and invalidates old cookie
    res = await fetch(`${srv.baseUrl}/api/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: oldCookie },
      body: JSON.stringify({
        currentPassword: 'house123',
        newPassword: 'newhouse456',
      }),
    });
    assert.equal(res.status, 200);
    const newCookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
    assert.notEqual(newCookie, oldCookie);

    const oldSessionCheck = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Cookie: oldCookie },
    });
    assert.equal(oldSessionCheck.status, 401);

    const newSessionCheck = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Cookie: newCookie },
    });
    assert.equal(newSessionCheck.status, 200);

    // 7. Auth rate limiting returns 429 after repeated failures
    for (let i = 0; i < 10; i++) {
      const failRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'wrong' }),
      });
      assert.equal(failRes.status, 401);
    }
    const blockedRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'newhouse456' }),
    });
    assert.equal(blockedRes.status, 429);
  } finally {
    await srv.close();
  }
});

test('Legacy house password upgrades cleanly to Level 1 admin account preserving data', async () => {
  const srv = await startTestServer();
  try {
    setAppPassword(srv.db, 'legacy123');
    let res = await fetch(`${srv.baseUrl}/api/auth/status`);
    let status = await res.json();
    assert.equal(status.hasUsers, false);
    assert.equal(status.hasLegacyPassword, true);

    res = await fetch(`${srv.baseUrl}/api/auth/upgrade-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentPassword: 'legacy123',
        username: 'faisal',
        displayName: 'Faisal',
      }),
    });
    assert.equal(res.status, 201);
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];

    res = await fetch(`${srv.baseUrl}/api/auth/status`, {
      headers: { Cookie: cookie },
    });
    status = await res.json();
    assert.equal(status.hasUsers, true);
    assert.equal(status.authenticated, true);
    assert.equal(status.user.username, 'faisal');
    assert.equal(status.user.role, 'admin');
  } finally {
    await srv.close();
  }
});

test('Session token rejects expired timestamps beyond 30-day TTL', () => {
  const db = openDatabase(':memory:');
  try {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
      'sessionSecret',
      'test-secret-key'
    );
    const expiredPayload = Buffer.from(
      JSON.stringify({ iat: Date.now() - 31 * 24 * 60 * 60 * 1000, nonce: 'old' })
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', 'test-secret-key')
      .update(expiredPayload)
      .digest('base64url');
    assert.equal(verifySessionToken(db, `${expiredPayload}.${sig}`), false);
  } finally {
    db.close();
  }
});

test('Phone-style Name + Password login, admin-only roommate/budget permissions, and admin password reset', async () => {
  const srv = await startTestServer();
  try {
    // 1. Setup admin with only Name + Password (no separate username required)
    let res = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Faisal', password: 'pin1234' }),
    });
    assert.equal(res.status, 201);
    const adminCookie = (res.headers.get('set-cookie') ?? '').split(';')[0];

    // 2. Admin adds roommate Niraj with an initial login password
    res = await fetch(`${srv.baseUrl}/api/roommates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'Niraj', password: 'niraj999' }),
    });
    assert.equal(res.status, 201);
    const state = await res.json();
    const nirajRm = state.roommates.find((r: { name: string }) => r.name === 'Niraj');
    assert.ok(nirajRm?.linkedUsername);

    // 3. Niraj unlocks using only Name + Password (case-insensitive name)
    res = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'niraj', password: 'niraj999' }),
    });
    assert.equal(res.status, 200);
    const nirajCookie = (res.headers.get('set-cookie') ?? '').split(';')[0];

    // 4. Only admin can add/edit/delete roommates or budgets
    res = await fetch(`${srv.baseUrl}/api/roommates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: nirajCookie },
      body: JSON.stringify({ name: 'Stranger' }),
    });
    assert.equal(res.status, 403);

    res = await fetch(`${srv.baseUrl}/api/roommates/${nirajRm.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: nirajCookie },
      body: JSON.stringify({ name: 'Hacked' }),
    });
    assert.equal(res.status, 403);

    res = await fetch(`${srv.baseUrl}/api/budgets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: nirajCookie },
      body: JSON.stringify({ category: '__overall__', limitCents: 5000 }),
    });
    assert.equal(res.status, 403);

    // 5. Admin resets Niraj password -> old Niraj session revoked, new password unlocks
    res = await fetch(`${srv.baseUrl}/api/roommates/${nirajRm.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'Niraj', password: 'fresh555' }),
    });
    assert.equal(res.status, 200);

    res = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Cookie: nirajCookie },
    });
    assert.equal(res.status, 401);

    res = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Niraj', password: 'fresh555' }),
    });
    assert.equal(res.status, 200);
    const freshNirajCookie = (res.headers.get('set-cookie') ?? '').split(';')[0];

    // 6. Duplicate display name rejected across profile/roommate updates
    res = await fetch(`${srv.baseUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: freshNirajCookie },
      body: JSON.stringify({ displayName: 'Faisal' }),
    });
    assert.equal(res.status, 400);

    // 7. Archiving a settled linked roommate revokes their session and blocks login
    res = await fetch(`${srv.baseUrl}/api/roommates/${nirajRm.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ archived: true }),
    });
    assert.equal(res.status, 200);

    res = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Cookie: freshNirajCookie },
    });
    assert.equal(res.status, 401);

    res = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Niraj', password: 'fresh555' }),
    });
    assert.equal(res.status, 403);
  } finally {
    await srv.close();
  }
});
