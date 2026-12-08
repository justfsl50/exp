import { useMemo } from 'react';
import { formatMoney, todayIsoDate } from '../../shared/finance.ts';
import type { LedgerState } from '../../shared/types.ts';

interface AnalyticsViewProps {
  state: LedgerState;
}

export function AnalyticsView({ state }: AnalyticsViewProps) {
  const { currency } = state.settings;

  const last6Months = useMemo(() => {
    const result: Array<{
      month: string;
      label: string;
      expenseCents: number;
    }> = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(
        2,
        '0'
      )}`;
      const label = d.toLocaleString('en-US', { month: 'short' });
      result.push({ month, label, expenseCents: 0 });
    }

    const byMonth = new Map(result.map((m) => [m.month, m]));
    for (const tx of state.transactions) {
      if (tx.type !== 'expense') continue;
      const bucket = byMonth.get(tx.date.slice(0, 7));
      if (bucket) bucket.expenseCents += tx.amountCents;
    }
    return result;
  }, [state.transactions]);

  const maxMonthlyVal = Math.max(
    1,
    ...last6Months.map((m) => m.expenseCents)
  );

  const today = todayIsoDate();
  const currentMonth = today.slice(0, 7);
  const activeRoommates = state.roommates.filter((r) => !r.archived);
  const categoryBreakdown = useMemo(() => {
    const map = new Map<string, number>();
    for (const tx of state.transactions) {
      if (!tx.date.startsWith(currentMonth) || tx.type !== 'expense') continue;
      map.set(tx.category, (map.get(tx.category) ?? 0) + tx.amountCents);
    }

    const items = Array.from(map.entries())
      .map(([category, cents]) => ({ category, cents }))
      .sort((a, b) => b.cents - a.cents);
    const total = items.reduce((s, i) => s + i.cents, 0);
    return { items, total };
  }, [state.transactions, currentMonth]);

  const dayOfMonth = Number(today.slice(8, 10));
  const avgDaily = Math.round(
    categoryBreakdown.total / Math.max(1, dayOfMonth)
  );
  const perPersonAvg = Math.round(
    categoryBreakdown.total / Math.max(1, activeRoommates.length)
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="stats-grid">
        <div className="stat-card">
          <span className="stat-label">This Month</span>
          <span className="stat-value tabular">
            {formatMoney(categoryBreakdown.total, currency)}
          </span>
          <span className="stat-meta">{currentMonth}</span>
        </div>

        <div className="stat-card">
          <span className="stat-label">Daily Avg</span>
          <span className="stat-value tabular">
            {formatMoney(avgDaily, currency)}
          </span>
          <span className="stat-meta">{dayOfMonth} days</span>
        </div>

        <div className="stat-card">
          <span className="stat-label">Per Roommate</span>
          <span className="stat-value tabular">
            {formatMoney(perPersonAvg, currency)}
          </span>
          <span className="stat-meta">{activeRoommates.length} roommates</span>
        </div>
      </div>

      <div className="equal-col">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">6-Month Trend</h3>
          </div>

          <svg
            viewBox="0 0 420 200"
            style={{ width: '100%', height: 'auto', display: 'block' }}
          >
            {[0.25, 0.5, 0.75, 1].map((frac) => {
              const y = 165 - frac * 135;
              return (
                <line
                  key={frac}
                  x1="12"
                  y1={y}
                  x2="408"
                  y2={y}
                  stroke="var(--border)"
                  strokeDasharray="3 3"
                />
              );
            })}

            {last6Months.map((m, idx) => {
              const groupX = 28 + idx * 64;
              const expH = (m.expenseCents / maxMonthlyVal) * 135;
              return (
                <g key={m.month}>
                  <rect
                    x={groupX}
                    y={165 - expH}
                    width="24"
                    height={Math.max(2, expH)}
                    rx="5"
                    fill="var(--accent)"
                  />
                  <text
                    x={groupX + 12}
                    y="186"
                    textAnchor="middle"
                    fontSize="11"
                    fill="var(--text-muted)"
                  >
                    {m.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Categories</h3>
          </div>

          {categoryBreakdown.items.length === 0 ? (
            <div className="empty-state">No expenses this month.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {categoryBreakdown.items.map((item) => {
                const pct =
                  categoryBreakdown.total > 0
                    ? Math.round((item.cents / categoryBreakdown.total) * 100)
                    : 0;
                return (
                  <div key={item.category}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 13,
                        marginBottom: 4,
                      }}
                    >
                      <span>{item.category}</span>
                      <span className="tabular muted">
                        {formatMoney(item.cents, currency)} ({pct}%)
                      </span>
                    </div>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
