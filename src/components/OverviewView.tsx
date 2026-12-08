import { ArrowRight, Plus, Users } from 'lucide-react';
import {
  computeBudgetStatuses,
  computeRoommateBalances,
  formatMoney,
  simplifyDebts,
  todayIsoDate,
} from '../../shared/finance.ts';
import type { LedgerState, Roommate, Transaction } from '../../shared/types.ts';

interface OverviewViewProps {
  state: LedgerState;
  activeMemberId: string;
  onAddNew: () => void;
  onEditTx: (tx: Transaction) => void;
  onQuickSettle: (fromId: string, toId: string, amountCents: number) => void;
  onNavigate: (tab: 'transactions' | 'roommates' | 'budgets') => void;
}

export function OverviewView({
  state,
  activeMemberId,
  onAddNew,
  onEditTx,
  onQuickSettle,
  onNavigate,
}: OverviewViewProps) {
  const { currency } = state.settings;
  const currentMonth = todayIsoDate().slice(0, 7);

  const roommateById = new Map<string, Roommate>(
    state.roommates.map((r) => [r.id, r])
  );

  const monthTxs = state.transactions.filter((tx) =>
    tx.date.startsWith(currentMonth)
  );

  const monthExpenseTxs = monthTxs.filter((tx) => tx.type === 'expense');
  const sharedMonthTotalCents = monthExpenseTxs.reduce(
    (sum, tx) => sum + tx.amountCents,
    0
  );
  const averagePerPersonCents = Math.round(
    sharedMonthTotalCents / Math.max(1, state.roommates.length)
  );

  const monthStatsById = new Map<
    string,
    { paidCents: number; shareCents: number }
  >();
  for (const r of state.roommates) {
    monthStatsById.set(r.id, { paidCents: 0, shareCents: 0 });
  }
  for (const tx of monthExpenseTxs) {
    const payer = monthStatsById.get(tx.paidById);
    if (payer) payer.paidCents += tx.amountCents;
    for (const s of tx.splits) {
      const m = monthStatsById.get(s.roommateId);
      if (m) m.shareCents += s.amountCents;
    }
  }

  const allBalances = computeRoommateBalances(
    state.roommates,
    state.transactions
  );
  const balanceById = new Map(allBalances.map((b) => [b.roommateId, b]));
  const simplifiedDebts = simplifyDebts(allBalances);

  const recentTxs = state.transactions.slice(0, 7);

  const overallBudget = computeBudgetStatuses(
    state.budgets,
    state.transactions,
    currentMonth
  ).find((b) => b.budget.category === '__overall__');

  return (
    <>
      <div className="stats-grid">
        <div className="stat-card">
          <span className="stat-label">Total Expenses ({currentMonth})</span>
          <span className="stat-value tabular">
            {formatMoney(sharedMonthTotalCents, currency)}
          </span>
          <span className="stat-meta">
            {monthExpenseTxs.length}{' '}
            {monthExpenseTxs.length === 1 ? 'entry' : 'entries'}
          </span>
        </div>

        <div className="stat-card">
          <span className="stat-label">Average Per Person</span>
          <span className="stat-value tabular">
            {formatMoney(averagePerPersonCents, currency)}
          </span>
          <span className="stat-meta">{state.roommates.length} roommates</span>
        </div>

        <div
          className="stat-card"
          style={{ cursor: 'pointer' }}
          onClick={() => onNavigate('budgets')}
          title="Click to manage monthly budget"
        >
          <span className="stat-label">Budget Remaining</span>
          {overallBudget ? (
            <>
              <span
                className={`stat-value tabular ${
                  overallBudget.remainingCents < 0
                    ? 'negative-text'
                    : 'positive-text'
                }`}
              >
                {overallBudget.remainingCents >= 0
                  ? formatMoney(overallBudget.remainingCents, currency)
                  : `-${formatMoney(
                      Math.abs(overallBudget.remainingCents),
                      currency
                    )}`}
              </span>
              <div className="progress-track" style={{ marginTop: 2 }}>
                <div
                  className={`progress-fill ${
                    overallBudget.status === 'ok' ? '' : overallBudget.status
                  }`}
                  style={{ width: `${Math.min(100, overallBudget.percent)}%` }}
                />
              </div>
              <span className="stat-meta tabular">
                {overallBudget.percent}% of{' '}
                {formatMoney(overallBudget.budget.limitCents, currency)}
              </span>
            </>
          ) : (
            <>
              <span className="stat-value muted">—</span>
              <span className="stat-meta">Click to set budget</span>
            </>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">All Roommates ({currentMonth})</h3>
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => onNavigate('roommates')}
          >
            <Users size={14} /> Manage
          </button>
        </div>

        <div className="list-rows">
          {state.roommates.map((rm) => {
            const monthStats = monthStatsById.get(rm.id) ?? {
              paidCents: 0,
              shareCents: 0,
            };
            const net = balanceById.get(rm.id)?.netCents ?? 0;
            return (
              <div key={rm.id} className="list-row">
                <div className="row-main">
                  <div
                    className="avatar"
                    style={{ background: rm.color || '#111827' }}
                  >
                    {rm.name.slice(0, 1).toUpperCase()}
                  </div>
                  <div>
                    <div className="row-title">
                      {rm.name}{' '}
                      {rm.id === activeMemberId && (
                        <span className="pill pill-positive">Active</span>
                      )}
                    </div>
                    <div className="row-sub tabular">
                      Paid {formatMoney(monthStats.paidCents, currency)} • Share{' '}
                      {formatMoney(monthStats.shareCents, currency)}
                    </div>
                  </div>
                </div>
                <div className="row-right">
                  <div style={{ textAlign: 'right' }}>
                    <div
                      className={`row-amount tabular ${
                        net > 0
                          ? 'positive-text'
                          : net < 0
                            ? 'negative-text'
                            : 'muted'
                      }`}
                    >
                      {net === 0
                        ? 'Settled'
                        : formatMoney(net, currency, true)}
                    </div>
                    <div className="muted" style={{ fontSize: 11 }}>
                      {net > 0 ? 'Overpaid' : net < 0 ? 'Owes' : 'Balanced'}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="two-col">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Recent Expenses</h3>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => onNavigate('transactions')}
            >
              Sheet <ArrowRight size={14} />
            </button>
          </div>

          {recentTxs.length === 0 ? (
            <div className="empty-state">
              No expenses yet.{' '}
              <button
                className="btn btn-sm"
                style={{ marginLeft: 8 }}
                onClick={onAddNew}
              >
                <Plus size={14} /> Add
              </button>
            </div>
          ) : (
            <div className="list-rows">
              {recentTxs.map((tx) => {
                const payer = roommateById.get(tx.paidById);
                const receiver = tx.settlementToId
                  ? roommateById.get(tx.settlementToId)
                  : null;
                const editor = tx.editedById
                  ? roommateById.get(tx.editedById)
                  : null;
                const qty = tx.quantity ?? 1;
                return (
                  <div
                    key={tx.id}
                    className="list-row"
                    style={{ cursor: 'pointer' }}
                    onClick={() => onEditTx(tx)}
                  >
                    <div className="row-main">
                      <div style={{ minWidth: 0 }}>
                        <div className="row-title">
                          {qty > 1 && tx.type === 'expense' ? `${qty}× ` : ''}
                          {tx.title}
                        </div>
                        <div className="row-sub">
                          <span>{tx.date}</span>
                          {payer && (
                            <>
                              <span>•</span>
                              <span className="pill">
                                {tx.type === 'settlement'
                                  ? `${payer.name} → ${receiver?.name ?? ''}`
                                  : payer.name}
                              </span>
                            </>
                          )}
                          {editor && (
                            <span className="pill pill-warning">
                              Edited: {editor.name}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="row-right">
                      <div
                        className={`row-amount tabular ${
                          tx.type === 'settlement' ? 'muted' : ''
                        }`}
                      >
                        {formatMoney(tx.amountCents, currency)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Settle Up</h3>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => onNavigate('roommates')}
            >
              <Users size={14} /> All
            </button>
          </div>

          {simplifiedDebts.length === 0 ? (
            <div className="empty-state" style={{ padding: '12px 8px' }}>
              Settled up.
            </div>
          ) : (
            <div className="list-rows">
              {simplifiedDebts.map((debt, idx) => {
                const from = roommateById.get(debt.fromId);
                const to = roommateById.get(debt.toId);
                return (
                  <div key={idx} className="list-row">
                    <div className="row-main">
                      <div className="row-title">
                        {from?.name ?? ''} → {to?.name ?? ''}
                      </div>
                    </div>
                    <div className="row-right">
                      <span className="row-amount tabular">
                        {formatMoney(debt.amountCents, currency)}
                      </span>
                      <button
                        className="btn btn-sm"
                        onClick={() =>
                          onQuickSettle(
                            debt.fromId,
                            debt.toId,
                            debt.amountCents
                          )
                        }
                      >
                        Settle
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
