import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import http from 'node:http';
import { openDatabase, verifySessionToken } from '../server/db.ts';
import { createApp } from '../server/index.ts';

async function startTestServer() {
  const db = openDatabase(':memory:');
  const app = createApp(db);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          db.close();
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

    // 5. Add valid expense & edit as Alex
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

    res = await fetch(`${srv.baseUrl}/api/transactions/${txId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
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
        editedById: alexId,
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
        body: JSON.stringify({ password: 'wrong' }),
      });
      assert.equal(failRes.status, 401);
    }
    const blockedRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'newhouse456' }),
    });
    assert.equal(blockedRes.status, 429);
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
