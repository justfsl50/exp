import type {
  Budget,
  Roommate,
  RoommateBalance,
  SimplifiedDebt,
  SplitItem,
  SplitMode,
  Transaction,
} from './types.ts';

export const ROOMMATE_CATEGORIES = [
  'Rent & Utilities',
  'Groceries',
  'Household Supplies',
  'Internet & Bills',
  'Dining',
  'Subscriptions',
  'Maintenance',
  'Other',
] as const;

export const CURRENCY_OPTIONS = [
  { symbol: '$', code: 'USD', label: 'USD ($)' },
  { symbol: '₹', code: 'INR', label: 'INR (₹)' },
  { symbol: '€', code: 'EUR', label: 'EUR (€)' },
  { symbol: '£', code: 'GBP', label: 'GBP (£)' },
  { symbol: '¥', code: 'JPY', label: 'JPY (¥)' },
] as const;

/**
 * Validates strict YYYY-MM-DD calendar date within [1970-01-01, 2100-12-31].
 * Rejects impossible dates like 2026-02-30 or 2026-04-31.
 */
export function isValidIsoDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidMonthPrefix(monthStr: string): boolean {
  if (!/^\d{4}-\d{2}$/.test(monthStr)) return false;
  const [y, m] = monthStr.split('-').map(Number);
  return y >= 1970 && y <= 2100 && m >= 1 && m <= 12;
}

export function todayIsoDate(): string {
  const dt = new Date();
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toCents(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100);
}

export function fromCents(cents: number): number {
  return cents / 100;
}

export function formatMoney(
  cents: number,
  currency = '$',
  showPlus = false
): string {
  const abs = Math.abs(cents) / 100;
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (cents < 0) return `-${currency}${formatted}`;
  if (showPlus && cents > 0) return `+${currency}${formatted}`;
  return `${currency}${formatted}`;
}

function distributeByWeights(
  totalCents: number,
  entries: Array<{ roommateId: string; weight: number; rawValue?: number }>
): SplitItem[] {
  if (entries.length === 0 || totalCents <= 0) {
    return entries.map((e) => ({
      roommateId: e.roommateId,
      amountCents: 0,
      value: e.rawValue,
    }));
  }

  const totalWeight = entries.reduce((sum, e) => sum + Math.max(0, e.weight), 0);
  if (totalWeight <= 0) {
    throw new Error('Split weights must total more than zero.');
  }

  const shares = entries.map((e, index) => {
    const exact = (totalCents * Math.max(0, e.weight)) / totalWeight;
    const floor = Math.floor(exact);
    return {
      index,
      roommateId: e.roommateId,
      rawValue: e.rawValue,
      floor,
      remainder: exact - floor,
    };
  });

  const allocated = shares.reduce((sum, s) => sum + s.floor, 0);
  const remaining = totalCents - allocated;

  const byRemainder = [...shares].sort((a, b) => {
    if (b.remainder !== a.remainder) return b.remainder - a.remainder;
    return a.index - b.index;
  });

  for (let i = 0; i < remaining; i++) {
    byRemainder[i % byRemainder.length].floor += 1;
  }

  return shares.map((s) => ({
    roommateId: s.roommateId,
    amountCents: s.floor,
    ...(s.rawValue !== undefined ? { value: s.rawValue } : {}),
  }));
}

export function calculateSplits(
  totalCents: number,
  mode: SplitMode,
  inputs: Array<{ roommateId: string; value?: number }>
): SplitItem[] {
  if (totalCents < 0) throw new Error('Amount cannot be negative.');
  if (inputs.length === 0) {
    throw new Error('Select at least one roommate to split with.');
  }

  if (mode === 'equal') {
    return distributeByWeights(
      totalCents,
      inputs.map((item) => ({ roommateId: item.roommateId, weight: 1 }))
    );
  }

  if (mode === 'exact') {
    const items = inputs.map((item) => ({
      roommateId: item.roommateId,
      amountCents: Math.round(item.value ?? 0),
    }));
    const sum = items.reduce((acc, item) => acc + item.amountCents, 0);
    if (sum !== totalCents) {
      throw new Error(
        `Exact split amounts must sum to ${fromCents(totalCents).toFixed(2)}.`
      );
    }
    return items;
  }

  if (mode === 'percent') {
    const sumPercent = inputs.reduce((acc, item) => acc + (item.value ?? 0), 0);
    if (Math.abs(sumPercent - 100) > 0.05) {
      throw new Error('Percentage split must add up to 100%.');
    }
    return distributeByWeights(
      totalCents,
      inputs.map((item) => ({
        roommateId: item.roommateId,
        weight: item.value ?? 0,
        rawValue: item.value ?? 0,
      }))
    );
  }

  const totalShares = inputs.reduce((acc, item) => acc + (item.value ?? 0), 0);
  if (totalShares <= 0) {
    throw new Error('Shares must total more than zero.');
  }
  return distributeByWeights(
    totalCents,
    inputs.map((item) => ({
      roommateId: item.roommateId,
      weight: item.value ?? 0,
      rawValue: item.value ?? 0,
    }))
  );
}

export function computeRoommateBalances(
  roommates: Roommate[],
  transactions: Transaction[]
): RoommateBalance[] {
  const map = new Map<string, RoommateBalance>();
  for (const r of roommates) {
    map.set(r.id, {
      roommateId: r.id,
      paidCents: 0,
      shareCents: 0,
      netCents: 0,
    });
  }

  for (const tx of transactions) {
    if (tx.type === 'expense' && tx.paidById) {
      const payer = map.get(tx.paidById);
      if (payer) {
        payer.paidCents += tx.amountCents;
        payer.netCents += tx.amountCents;
      }
      for (const split of tx.splits) {
        const participant = map.get(split.roommateId);
        if (participant) {
          participant.shareCents += split.amountCents;
          participant.netCents -= split.amountCents;
        }
      }
    } else if (tx.type === 'settlement' && tx.paidById && tx.settlementToId) {
      const sender = map.get(tx.paidById);
      const receiver = map.get(tx.settlementToId);
      if (sender) sender.netCents += tx.amountCents;
      if (receiver) receiver.netCents -= tx.amountCents;
    }
  }

  return Array.from(map.values());
}

export function simplifyDebts(balances: RoommateBalance[]): SimplifiedDebt[] {
  const debtors = balances
    .filter((b) => b.netCents < 0)
    .map((b) => ({ roommateId: b.roommateId, amount: -b.netCents }))
    .sort((a, b) => b.amount - a.amount);

  const creditors = balances
    .filter((b) => b.netCents > 0)
    .map((b) => ({ roommateId: b.roommateId, amount: b.netCents }))
    .sort((a, b) => b.amount - a.amount);

  const result: SimplifiedDebt[] = [];
  let i = 0;
  let j = 0;

  while (i < debtors.length && j < creditors.length) {
    const debtor = debtors[i];
    const creditor = creditors[j];
    const settleAmount = Math.min(debtor.amount, creditor.amount);

    if (settleAmount > 0) {
      result.push({
        fromId: debtor.roommateId,
        toId: creditor.roommateId,
        amountCents: settleAmount,
      });
    }

    debtor.amount -= settleAmount;
    creditor.amount -= settleAmount;
    if (debtor.amount === 0) i++;
    if (creditor.amount === 0) j++;
  }

  return result;
}

export function getSelfRoommateId(roommates: Roommate[]): string | null {
  return roommates.find((r) => r.isSelf)?.id ?? roommates[0]?.id ?? null;
}

export interface BudgetStatus {
  budget: Budget;
  spentCents: number;
  remainingCents: number;
  percent: number;
  status: 'ok' | 'warning' | 'over';
}

export function computeBudgetStatuses(
  budgets: Budget[],
  transactions: Transaction[],
  monthPrefix: string
): BudgetStatus[] {
  const monthTxs = transactions.filter(
    (tx) => tx.date.startsWith(monthPrefix) && tx.type === 'expense'
  );
  const byCategory = new Map<string, number>();
  let overallSpent = 0;

  for (const tx of monthTxs) {
    overallSpent += tx.amountCents;
    byCategory.set(
      tx.category,
      (byCategory.get(tx.category) ?? 0) + tx.amountCents
    );
  }

  return budgets.map((budget) => {
    const spentCents =
      budget.category === '__overall__'
        ? overallSpent
        : (byCategory.get(budget.category) ?? 0);
    const remainingCents = budget.limitCents - spentCents;
    const percent =
      budget.limitCents > 0
        ? Math.round((spentCents / budget.limitCents) * 100)
        : 0;
    const status =
      percent >= 100 ? 'over' : percent >= 80 ? 'warning' : 'ok';

    return {
      budget,
      spentCents,
      remainingCents,
      percent,
      status,
    };
  });
}

export function transactionsToCsv(
  transactions: Transaction[],
  roommates: Roommate[]
): string {
  const nameById = new Map(roommates.map((r) => [r.id, r.name]));
  const escape = (val: string) => `"${val.replace(/"/g, '""')}"`;

  const header = [
    'Date',
    'Type',
    'Title',
    'Qty',
    'Category',
    'Amount',
    'Paid By',
    'Split Details',
    'Edited By',
    'Notes',
  ].join(',');

  const rows = transactions.map((tx) => {
    const paidBy = tx.paidById ? (nameById.get(tx.paidById) ?? '') : '';
    const editedBy = tx.editedById
      ? `${nameById.get(tx.editedById) ?? tx.editedById}${
          tx.editedAt ? ` (${tx.editedAt.slice(0, 16).replace('T', ' ')})` : ''
        }`
      : '';
    const splitDetails =
      tx.type === 'settlement' && tx.settlementToId
        ? `Paid to ${nameById.get(tx.settlementToId) ?? ''}`
        : tx.splits
            .map(
              (s) =>
                `${nameById.get(s.roommateId) ?? s.roommateId}: ${fromCents(
                  s.amountCents
                ).toFixed(2)}`
            )
            .join('; ');

    return [
      escape(tx.date),
      escape(tx.type),
      escape(tx.title),
      String(tx.quantity ?? 1),
      escape(tx.category),
      fromCents(tx.amountCents).toFixed(2),
      escape(paidBy),
      escape(splitDetails),
      escape(editedBy),
      escape(tx.notes),
    ].join(',');
  });

  return [header, ...rows].join('\n');
}
