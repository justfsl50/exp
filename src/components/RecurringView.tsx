import { useState } from 'react';
import { CalendarClock, Check, Pause, Play, Plus, Trash2 } from 'lucide-react';
import {
  ROOMMATE_CATEGORIES,
  formatMoney,
  fromCents,
  isRecurringDue,
  toCents,
  todayIsoDate,
} from '../../shared/finance.ts';
import type { SaveRecurringPayload } from '../api.ts';
import type {
  LedgerState,
  RecurringBill,
  RecurringFrequency,
} from '../../shared/types.ts';

interface RecurringViewProps {
  state: LedgerState;
  defaultMemberId: string;
  onCreate: (payload: SaveRecurringPayload) => Promise<void>;
  onToggle: (id: string, active: boolean) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onPost: (
    id: string,
    payload?: { date?: string; amountCents?: number }
  ) => Promise<void>;
}

export function RecurringView({
  state,
  defaultMemberId,
  onCreate,
  onToggle,
  onDelete,
  onPost,
}: RecurringViewProps) {
  const activeRoommates = state.roommates.filter((r) => !r.archived);
  const roommateById = new Map(state.roommates.map((r) => [r.id, r]));
  const { currency } = state.settings;

  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState<string>('Rent & Utilities');
  const [paidById, setPaidById] = useState(
    defaultMemberId || activeRoommates[0]?.id || ''
  );
  const [frequency, setFrequency] = useState<RecurringFrequency>('monthly');
  const [dayOfMonth, setDayOfMonth] = useState('1');
  const [isVariable, setIsVariable] = useState(false);
  const [participants, setParticipants] = useState<string[]>(() =>
    activeRoommates.map((r) => r.id)
  );
  const [variableAmounts, setVariableAmounts] = useState<
    Record<string, string>
  >({});
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const amountCents = toCents(Number(amount || 0));
    if (!title.trim() || amountCents <= 0) {
      setError('Enter a bill title and positive amount.');
      return;
    }
    if (participants.length === 0) {
      setError('Select at least one roommate to split with.');
      return;
    }
    try {
      await onCreate({
        title: title.trim(),
        amountCents,
        category,
        paidById,
        splitMode: 'equal',
        splitInputs: participants.map((id) => ({ roommateId: id })),
        frequency,
        dayOfMonth: Math.min(28, Math.max(1, Number(dayOfMonth || 1))),
        isVariable,
        notes: '',
      });
      setTitle('');
      setAmount('');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handlePost(bill: RecurringBill) {
    setError('');
    setBusyId(bill.id);
    try {
      const override = variableAmounts[bill.id];
      const amountCents =
        bill.isVariable && override !== undefined && override.trim() !== ''
          ? toCents(Number(override))
          : bill.amountCents;
      await onPost(bill.id, { date: todayIsoDate(), amountCents });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId('');
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && <div className="error-box">{error}</div>}

      <div className="card">
        <div className="card-header">
          <h3
            className="card-title"
            style={{ display: 'flex', alignItems: 'center', gap: 8 }}
          >
            <CalendarClock size={16} /> Add Recurring Bill
          </h3>
        </div>
        <form
          onSubmit={handleCreate}
          style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <div className="form-grid">
            <div className="field">
              <label>Bill Name</label>
              <input
                className="input"
                placeholder="Rent, Wi-Fi, Electricity, Maid..."
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="field">
              <label>Default Amount</label>
              <input
                className="input tabular"
                type="number"
                step="0.01"
                min="0"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label>Category</label>
              <select
                className="select"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                {ROOMMATE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Usually Paid By</label>
              <select
                className="select"
                value={paidById}
                onChange={(e) => setPaidById(e.target.value)}
              >
                {activeRoommates.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label>Schedule</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <select
                  className="select"
                  value={frequency}
                  onChange={(e) =>
                    setFrequency(e.target.value as RecurringFrequency)
                  }
                >
                  <option value="monthly">Monthly</option>
                  <option value="weekly">Weekly</option>
                </select>
                {frequency === 'monthly' && (
                  <input
                    className="input tabular"
                    type="number"
                    min="1"
                    max="28"
                    style={{ width: 90 }}
                    title="Day of month (1-28)"
                    value={dayOfMonth}
                    onChange={(e) => setDayOfMonth(e.target.value)}
                  />
                )}
              </div>
            </div>
            <div className="field">
              <label>Amount Type</label>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 0',
                  fontSize: 13,
                  color: 'var(--text)',
                }}
              >
                <input
                  type="checkbox"
                  checked={isVariable}
                  onChange={(e) => setIsVariable(e.target.checked)}
                />
                Variable bill (e.g. electricity — confirm amount before posting)
              </label>
            </div>
          </div>

          <div className="field">
            <label>Split Equally Between</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {activeRoommates.map((r) => {
                const selected = participants.includes(r.id);
                return (
                  <button
                    key={r.id}
                    type="button"
                    className={`btn btn-sm ${selected ? 'btn-primary' : ''}`}
                    onClick={() =>
                      setParticipants((prev) =>
                        prev.includes(r.id)
                          ? prev.filter((id) => id !== r.id)
                          : [...prev, r.id]
                      )
                    }
                  >
                    {r.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <button type="submit" className="btn btn-primary btn-sm">
              <Plus size={14} /> Save Recurring Bill
            </button>
          </div>
        </form>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Configured Bills</h3>
        </div>

        {state.recurringBills.length === 0 ? (
          <div className="empty-state">
            No recurring bills yet. Add rent, Wi-Fi, or utilities above.
          </div>
        ) : (
          <div className="list-rows">
            {state.recurringBills.map((bill) => {
              const due = isRecurringDue(bill);
              const payer = roommateById.get(bill.paidById);
              return (
                <div key={bill.id} className="list-row">
                  <div className="row-main">
                    <div>
                      <div className="row-title">
                        {bill.title}{' '}
                        {due && <span className="pill pill-warning">Due</span>}
                        {!bill.active && <span className="pill">Paused</span>}
                      </div>
                      <div className="row-sub">
                        <span>
                          {bill.frequency === 'weekly'
                            ? 'Weekly'
                            : `Monthly on day ${bill.dayOfMonth}`}
                        </span>
                        <span>•</span>
                        <span>{payer?.name ?? 'Roommate'}</span>
                        {bill.lastPostedPeriod && (
                          <>
                            <span>•</span>
                            <span>Last: {bill.lastPostedPeriod}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="row-right" style={{ flexWrap: 'wrap' }}>
                    {bill.isVariable ? (
                      <input
                        className="input tabular"
                        type="number"
                        step="0.01"
                        style={{ width: 96, padding: '5px 8px' }}
                        value={
                          variableAmounts[bill.id] ??
                          fromCents(bill.amountCents).toFixed(2)
                        }
                        onChange={(e) =>
                          setVariableAmounts((prev) => ({
                            ...prev,
                            [bill.id]: e.target.value,
                          }))
                        }
                      />
                    ) : (
                      <span className="row-amount tabular">
                        {formatMoney(bill.amountCents, currency)}
                      </span>
                    )}
                    <button
                      className="btn btn-sm btn-primary"
                      disabled={busyId === bill.id}
                      onClick={() => handlePost(bill)}
                    >
                      <Check size={13} />{' '}
                      {busyId === bill.id ? 'Posting...' : 'Post Now'}
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      title={bill.active ? 'Pause' : 'Resume'}
                      onClick={() => onToggle(bill.id, !bill.active)}
                    >
                      {bill.active ? <Pause size={14} /> : <Play size={14} />}
                    </button>
                    <button
                      className="btn btn-ghost btn-sm btn-danger"
                      title="Delete"
                      onClick={() => onDelete(bill.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
