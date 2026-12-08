import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  ROOMMATE_CATEGORIES,
  computeBudgetStatuses,
  formatMoney,
  isValidMonthPrefix,
  toCents,
  todayIsoDate,
} from '../../shared/finance.ts';
import type { LedgerState } from '../../shared/types.ts';

interface BudgetsViewProps {
  state: LedgerState;
  isAdmin: boolean;
  onSaveBudget: (category: string, limitCents: number) => Promise<void>;
  onDeleteBudget: (id: string) => Promise<void>;
}

export function BudgetsView({
  state,
  isAdmin,
  onSaveBudget,
  onDeleteBudget,
}: BudgetsViewProps) {
  const [category, setCategory] = useState('__overall__');
  const [limitInput, setLimitInput] = useState('');
  const [selectedMonth, setSelectedMonth] = useState(
    todayIsoDate().slice(0, 7)
  );
  const [error, setError] = useState('');

  const { currency } = state.settings;
  const activeMonth = isValidMonthPrefix(selectedMonth)
    ? selectedMonth
    : todayIsoDate().slice(0, 7);

  const statuses = computeBudgetStatuses(
    state.budgets,
    state.transactions,
    activeMonth
  );

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const cents = toCents(Number(limitInput));
    if (cents <= 0) {
      setError('Enter a limit > 0.');
      return;
    }
    try {
      await onSaveBudget(category, cents);
      setLimitInput('');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div
        className="card"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 14,
          padding: '12px 18px',
        }}
      >
        <h3 className="card-title">Monthly Budgets</h3>
        <input
          type="month"
          className="input"
          style={{ width: 155 }}
          value={selectedMonth}
          onChange={(e) => setSelectedMonth(e.target.value)}
        />
      </div>

      {error && <div className="error-box">{error}</div>}

      <div className="equal-col">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Limits ({selectedMonth})</h3>
          </div>

          {statuses.length === 0 ? (
            <div className="empty-state">No budgets set.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {statuses.map((item) => {
                const label =
                  item.budget.category === '__overall__'
                    ? 'Overall'
                    : item.budget.category;
                const widthPct = Math.min(100, item.percent);
                return (
                  <div
                    key={item.budget.id}
                    style={{
                      paddingBottom: 12,
                      borderBottom: '1px solid var(--border)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: 6,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                        }}
                      >
                        <strong>{label}</strong>
                        <span
                          className={`pill ${
                            item.status === 'over'
                              ? 'pill-negative'
                              : item.status === 'warning'
                                ? 'pill-warning'
                                : 'pill-positive'
                          }`}
                        >
                          {item.percent}%
                        </span>
                      </div>
                      {isAdmin && (
                        <button
                          className="btn btn-ghost btn-sm btn-danger"
                          onClick={() => onDeleteBudget(item.budget.id)}
                          title="Delete"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>

                    <div className="progress-track" style={{ marginBottom: 6 }}>
                      <div
                        className={`progress-fill ${
                          item.status === 'ok' ? '' : item.status
                        }`}
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 12.5,
                      }}
                      className="muted tabular"
                    >
                      <span>
                        {formatMoney(item.spentCents, currency)} /{' '}
                        {formatMoney(item.budget.limitCents, currency)}
                      </span>
                      <span
                        className={
                          item.remainingCents < 0 ? 'negative-text' : ''
                        }
                      >
                        {item.remainingCents >= 0
                          ? `${formatMoney(item.remainingCents, currency)} left`
                          : `${formatMoney(
                              Math.abs(item.remainingCents),
                              currency
                            )} over`}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {isAdmin && (
          <div className="card">
            <div className="card-header">
              <h3 className="card-title">Set Budget</h3>
            </div>

            <form
              onSubmit={handleAdd}
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              <div className="field">
                <label>Category</label>
                <select
                  className="select"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  <option value="__overall__">Overall</option>
                  {ROOMMATE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label>Limit ({currency})</label>
                <input
                  type="number"
                  step="0.01"
                  min="1"
                  className="input"
                  placeholder="400.00"
                  value={limitInput}
                  onChange={(e) => setLimitInput(e.target.value)}
                />
              </div>

              <button type="submit" className="btn btn-primary">
                <Plus size={14} /> Save
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
