import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildUpiUri,
  buildWhatsAppMonthlySummary,
  calculateSplits,
  computeBudgetStatuses,
  computeRoommateBalances,
  isRecurringDue,
  isValidIsoDate,
  isValidMonthPrefix,
  simplifyDebts,
  transactionsToCsv,
} from '../shared/finance.ts';
import type {
  Budget,
  LedgerState,
  RecurringBill,
  Roommate,
  Transaction,
} from '../shared/types.ts';

const roommates: Roommate[] = [
  { id: 'u1', name: 'You', isSelf: true, color: '#111', createdAt: '' },
  { id: 'u2', name: 'Alex', isSelf: false, color: '#222', createdAt: '' },
  { id: 'u3', name: 'Sam', isSelf: false, color: '#333', createdAt: '' },
];

test('isValidIsoDate and isValidMonthPrefix enforce real calendar dates', () => {
  assert.equal(isValidIsoDate('2026-12-07'), true);
  assert.equal(isValidIsoDate('2024-02-29'), true); // leap year
  assert.equal(isValidIsoDate('2026-02-29'), false); // non-leap year
  assert.equal(isValidIsoDate('2026-02-30'), false);
  assert.equal(isValidIsoDate('2026-04-31'), false);
  assert.equal(isValidIsoDate('2026-13-01'), false);
  assert.equal(isValidIsoDate('1969-12-31'), false);
  assert.equal(isValidIsoDate('2026-12-7'), false);

  assert.equal(isValidMonthPrefix('2026-12'), true);
  assert.equal(isValidMonthPrefix('2026-13'), false);
});

test('calculateSplits handles equal, exact, percent, and shares splits accurately', () => {
  const equal = calculateSplits(1000, 'equal', [
    { roommateId: 'u1' },
    { roommateId: 'u2' },
    { roommateId: 'u3' },
  ]);
  assert.equal(
    equal.reduce((acc, s) => acc + s.amountCents, 0),
    1000
  );
  assert.deepEqual(
    equal.map((s) => s.amountCents),
    [334, 333, 333]
  );

  const exact = calculateSplits(1000, 'exact', [
    { roommateId: 'u1', value: 700 },
    { roommateId: 'u2', value: 300 },
  ]);
  assert.deepEqual(
    exact.map((s) => s.amountCents),
    [700, 300]
  );
  assert.throws(() =>
    calculateSplits(1000, 'exact', [
      { roommateId: 'u1', value: 600 },
      { roommateId: 'u2', value: 300 },
    ])
  );

  const pct = calculateSplits(10000, 'percent', [
    { roommateId: 'u1', value: 50 },
    { roommateId: 'u2', value: 30 },
    { roommateId: 'u3', value: 20 },
  ]);
  assert.deepEqual(
    pct.map((s) => s.amountCents),
    [5000, 3000, 2000]
  );

  const shares = calculateSplits(1000, 'shares', [
    { roommateId: 'u1', value: 2 },
    { roommateId: 'u2', value: 1 },
  ]);
  assert.equal(shares[0].amountCents, 667);
  assert.equal(shares[1].amountCents, 333);
});

test('computeRoommateBalances maintains zero-sum invariant and simplifyDebts minimizes transfers', () => {
  const txs: Transaction[] = [
    {
      id: 't1',
      type: 'expense',
      title: 'Rent',
      quantity: 1,
      amountCents: 30000,
      category: 'Rent & Utilities',
      date: '2026-12-01',
      notes: '',
      paidById: 'u1',
      settlementToId: null,
      splitMode: 'equal',
      splits: calculateSplits(30000, 'equal', [
        { roommateId: 'u1' },
        { roommateId: 'u2' },
        { roommateId: 'u3' },
      ]),
      createdAt: '',
    },
    {
      id: 't2',
      type: 'expense',
      title: 'Groceries',
      quantity: 3,
      amountCents: 6001,
      category: 'Groceries',
      date: '2026-12-02',
      notes: '',
      paidById: 'u2',
      settlementToId: null,
      splitMode: 'equal',
      splits: calculateSplits(6001, 'equal', [
        { roommateId: 'u1' },
        { roommateId: 'u2' },
        { roommateId: 'u3' },
      ]),
      createdAt: '',
    },
    {
      id: 't3',
      type: 'settlement',
      title: 'Settle',
      quantity: 1,
      amountCents: 5000,
      category: 'Settlement',
      date: '2026-12-03',
      notes: '',
      paidById: 'u3',
      settlementToId: 'u1',
      splitMode: null,
      splits: [],
      createdAt: '',
    },
  ];

  const balances = computeRoommateBalances(roommates, txs);
  const netSum = balances.reduce((s, b) => s + b.netCents, 0);
  assert.equal(netSum, 0);

  const positiveSum = balances
    .filter((b) => b.netCents > 0)
    .reduce((s, b) => s + b.netCents, 0);
  const debts = simplifyDebts(balances);
  const debtSum = debts.reduce((s, d) => s + d.amountCents, 0);
  assert.equal(debtSum, positiveSum);
});

test('computeBudgetStatuses excludes settlements and flags warning/over accurately', () => {
  const budgets: Budget[] = [
    { id: 'b1', category: '__overall__', limitCents: 20000 },
    { id: 'b2', category: 'Groceries', limitCents: 10000 },
  ];
  const txs: Transaction[] = [
    {
      id: 'r1',
      type: 'expense',
      title: 'Shared Groceries',
      quantity: 2,
      amountCents: 9000,
      category: 'Groceries',
      date: '2026-12-06',
      notes: '',
      paidById: 'u2',
      settlementToId: null,
      splitMode: 'equal',
      splits: [
        { roommateId: 'u1', amountCents: 3000 },
        { roommateId: 'u2', amountCents: 3000 },
        { roommateId: 'u3', amountCents: 3000 },
      ],
      createdAt: '',
    },
    {
      id: 's1',
      type: 'settlement',
      title: 'Settlement',
      quantity: 1,
      amountCents: 50000,
      category: 'Settlement',
      date: '2026-12-07',
      notes: '',
      paidById: 'u1',
      settlementToId: 'u2',
      splitMode: null,
      splits: [],
      createdAt: '',
    },
  ];

  const statuses = computeBudgetStatuses(budgets, txs, '2026-12');
  assert.equal(statuses[0].spentCents, 9000);
  assert.equal(statuses[0].remainingCents, 11000);
  assert.equal(statuses[1].spentCents, 9000);
  assert.equal(statuses[1].status, 'warning');
});

test('transactionsToCsv includes Qty and Edited By headers', () => {
  const csv = transactionsToCsv([], roommates);
  assert.ok(csv.startsWith('Date,Type,Title,Qty,Category,Amount,Paid By,Split Details,Edited By,Notes'));
});

test('isRecurringDue, buildUpiUri, and buildWhatsAppMonthlySummary work accurately', () => {
  const bill: RecurringBill = {
    id: 'rec_1',
    title: 'Rent',
    amountCents: 200000,
    category: 'Rent & Utilities',
    paidById: 'u1',
    splitMode: 'equal',
    splits: [],
    frequency: 'monthly',
    dayOfMonth: 5,
    isVariable: false,
    lastPostedPeriod: null,
    active: true,
    notes: '',
    createdById: 'u1',
    createdAt: '',
  };
  assert.equal(isRecurringDue(bill, '2026-12-04'), false);
  assert.equal(isRecurringDue(bill, '2026-12-05'), true);
  assert.equal(
    isRecurringDue({ ...bill, lastPostedPeriod: '2026-12' }, '2026-12-08'),
    false
  );

  const upi = buildUpiUri({
    upiId: 'faisal@okaxis',
    payeeName: 'Faisal',
    amountCents: 12550,
    note: 'exp settle',
    currencyCode: 'INR',
  });
  assert.ok(upi.startsWith('upi://pay?'));
  assert.ok(upi.includes('pa=faisal%40okaxis'));
  assert.ok(upi.includes('am=125.50'));
  assert.ok(upi.includes('cu=INR'));

  const state: LedgerState = {
    roommates,
    transactions: [
      {
        id: 'tx1',
        type: 'expense',
        title: 'Rent',
        quantity: 1,
        amountCents: 30000,
        category: 'Rent & Utilities',
        date: '2026-12-05',
        notes: '',
        paidById: 'u1',
        settlementToId: null,
        splitMode: 'equal',
        splits: [
          { roommateId: 'u1', amountCents: 10000 },
          { roommateId: 'u2', amountCents: 10000 },
          { roommateId: 'u3', amountCents: 10000 },
        ],
        createdAt: '',
      },
    ],
    budgets: [],
    recurringBills: [],
    activityLog: [],
    settings: {
      currency: '₹',
      theme: 'light',
      householdName: 'exp',
      shareToken: 'abc',
    },
  };
  const summary = buildWhatsAppMonthlySummary(state, '2026-12');
  assert.ok(summary.includes('*exp — 2026-12 Summary*'));
  assert.ok(summary.includes('₹300.00'));
  assert.ok(summary.includes('Alex → You: ₹100.00'));
});
