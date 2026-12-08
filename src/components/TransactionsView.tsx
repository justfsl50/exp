import { useEffect, useMemo, useState } from 'react';
import { Download, Paperclip, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import {
  ROOMMATE_CATEGORIES,
  calculateSplits,
  computeRoommateBalances,
  formatMoney,
  fromCents,
  isValidIsoDate,
  toCents,
  todayIsoDate,
} from '../../shared/finance.ts';
import type { SaveTransactionPayload } from '../api.ts';
import type { LedgerState, Transaction } from '../../shared/types.ts';

interface TransactionsViewProps {
  state: LedgerState;
  activeMemberId: string;
  onSaveTx: (
    payload: SaveTransactionPayload,
    existingId?: string
  ) => Promise<void>;
  onEdit: (tx: Transaction) => void;
  onDelete: (id: string) => Promise<void>;
}

export function TransactionsView({
  state,
  activeMemberId,
  onSaveTx,
  onEdit,
  onDelete,
}: TransactionsViewProps) {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [monthFilter, setMonthFilter] = useState('all');

  const activeRoommates = useMemo(
    () => state.roommates.filter((r) => !r.archived),
    [state.roommates]
  );

  const [newDate, setNewDate] = useState(todayIsoDate());
  const [newTitle, setNewTitle] = useState('');
  const [newQty, setNewQty] = useState('1');
  const [newAmount, setNewAmount] = useState('');
  const [newPaidById, setNewPaidById] = useState(
    activeMemberId || activeRoommates[0]?.id || state.roommates[0]?.id || ''
  );
  const [newParticipants, setNewParticipants] = useState<string[]>(() =>
    activeRoommates.map((r) => r.id)
  );
  const [savingNew, setSavingNew] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (activeMemberId) setNewPaidById(activeMemberId);
  }, [activeMemberId]);

  useEffect(() => {
    setNewParticipants((prev) => {
      const valid = prev.filter((id) =>
        activeRoommates.some((r) => r.id === id)
      );
      return valid.length > 0 ? valid : activeRoommates.map((r) => r.id);
    });
  }, [activeRoommates]);

  const { currency } = state.settings;
  const roommateById = useMemo(
    () => new Map(state.roommates.map((r) => [r.id, r])),
    [state.roommates]
  );

  const months = useMemo(() => {
    const set = new Set<string>();
    for (const tx of state.transactions) set.add(tx.date.slice(0, 7));
    return Array.from(set).sort().reverse();
  }, [state.transactions]);

  const categories = useMemo(() => {
    const set = new Set<string>([...ROOMMATE_CATEGORIES]);
    for (const tx of state.transactions) {
      if (tx.type === 'expense') set.add(tx.category);
    }
    return Array.from(set).sort();
  }, [state.transactions]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return state.transactions.filter((tx) => {
      if (categoryFilter !== 'all' && tx.category !== categoryFilter)
        return false;
      if (monthFilter !== 'all' && !tx.date.startsWith(monthFilter))
        return false;
      if (q) {
        const payerName = roommateById.get(tx.paidById)?.name ?? '';
        const editorName = tx.editedById
          ? (roommateById.get(tx.editedById)?.name ?? '')
          : '';
        const haystack =
          `${tx.title} ${tx.category} ${payerName} ${editorName}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [state.transactions, categoryFilter, monthFilter, search, roommateById]);

  const totalFilteredExpenses = filtered
    .filter((t) => t.type === 'expense')
    .reduce((sum, t) => sum + t.amountCents, 0);

  const filteredBalances = useMemo(
    () => computeRoommateBalances(state.roommates, filtered),
    [state.roommates, filtered]
  );

  const newAmountCents = toCents(Number(newAmount || 0));
  const previewSplits = useMemo(() => {
    if (newAmountCents <= 0 || newParticipants.length === 0) return [];
    try {
      return calculateSplits(
        newAmountCents,
        'equal',
        newParticipants.map((id) => ({ roommateId: id }))
      );
    } catch {
      return [];
    }
  }, [newAmountCents, newParticipants]);

  async function handleQuickAdd() {
    setError('');
    if (!isValidIsoDate(newDate)) {
      setError('Enter a valid calendar date (YYYY-MM-DD).');
      return;
    }
    if (!newTitle.trim()) {
      setError('Enter an item purchased.');
      return;
    }
    const parsedQty = Math.round(Number(newQty));
    if (!Number.isFinite(parsedQty) || parsedQty < 1) {
      setError('Quantity must be at least 1.');
      return;
    }
    if (newAmountCents <= 0) {
      setError('Value must be greater than zero.');
      return;
    }

    setSavingNew(true);
    try {
      await onSaveTx({
        type: 'expense',
        title: newTitle.trim(),
        quantity: parsedQty,
        amountCents: newAmountCents,
        category: 'Groceries',
        date: newDate,
        notes: '',
        paidById: newPaidById || activeMemberId || state.roommates[0]?.id,
        splitMode: 'equal',
        splitInputs: newParticipants.map((id) => ({ roommateId: id })),
        createdById: activeMemberId || null,
      });
      setNewTitle('');
      setNewQty('1');
      setNewAmount('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingNew(false);
    }
  }

  async function handleInlineUpdate(
    tx: Transaction,
    patch: Partial<{
      date: string;
      title: string;
      quantity: number;
      paidById: string;
      amountCents: number;
      participantIds: string[];
    }>
  ): Promise<boolean> {
    setError('');
    const nextAmount = patch.amountCents ?? tx.amountCents;
    const nextTitle = (patch.title ?? tx.title).trim();
    const nextQty = patch.quantity ?? tx.quantity ?? 1;
    const nextDate = patch.date ?? tx.date;
    const nextPaidById = patch.paidById ?? tx.paidById;

    if (!isValidIsoDate(nextDate)) {
      setError('Invalid calendar date. Use YYYY-MM-DD.');
      return false;
    }
    if (!nextTitle) {
      setError('Item description cannot be empty.');
      return false;
    }
    if (!Number.isFinite(nextQty) || nextQty < 1) {
      setError('Quantity must be at least 1.');
      return false;
    }
    if (nextAmount <= 0) {
      setError('Value must be greater than zero.');
      return false;
    }

    const participantIds =
      patch.participantIds ??
      (tx.splits.length > 0
        ? tx.splits.map((s) => s.roommateId)
        : state.roommates.map((r) => r.id));

    const mode = patch.participantIds
      ? 'equal'
      : tx.splitMode === 'exact' && tx.amountCents !== nextAmount
        ? 'equal'
        : (tx.splitMode ?? 'equal');

    const splitInputs =
      mode === 'equal'
        ? participantIds.map((id) => ({ roommateId: id }))
        : mode === 'exact'
          ? tx.splits.map((s) => ({
              roommateId: s.roommateId,
              value: s.amountCents,
            }))
          : tx.splits.map((s) => ({
              roommateId: s.roommateId,
              value: s.value ?? 1,
            }));

    try {
      await onSaveTx(
        {
          type: tx.type,
          title: nextTitle,
          quantity: nextQty,
          amountCents: nextAmount,
          category: tx.category,
          date: nextDate,
          notes: tx.notes,
          paidById: nextPaidById,
          settlementToId: tx.settlementToId,
          splitMode: tx.type === 'settlement' ? null : mode,
          splitInputs: tx.type === 'settlement' ? undefined : splitInputs,
          editedById: activeMemberId || null,
        },
        tx.id
      );
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {error && <div className="error-box">{error}</div>}

      <div className="card" style={{ padding: '12px 16px' }}>
        <div className="filters-bar">
          <div style={{ position: 'relative', flex: 1, minWidth: 180 }}>
            <Search
              size={14}
              style={{
                position: 'absolute',
                left: 11,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-muted)',
              }}
            />
            <input
              className="input"
              style={{ paddingLeft: 32 }}
              placeholder="Search..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <select
            className="select"
            value={monthFilter}
            onChange={(e) => setMonthFilter(e.target.value)}
          >
            <option value="all">All months</option>
            {months.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>

          <select
            className="select"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="all">All categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <a className="btn btn-sm" href="/api/export/csv" download>
            <Download size={14} /> Export CSV
          </a>
        </div>
      </div>

      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="sheet-scroll">
          <table className="sheet-table">
            <thead>
              <tr>
                <th style={{ width: 42, textAlign: 'center' }}>S.no</th>
                <th style={{ width: 128 }}>Date</th>
                <th style={{ minWidth: 200 }}>Item Purchased</th>
                <th style={{ width: 64, textAlign: 'right' }}>Qty</th>
                <th style={{ width: 105, textAlign: 'right' }}>
                  Value ({currency})
                </th>
                <th style={{ width: 115 }}>Purchased By</th>
                {state.roommates.map((r) => (
                  <th
                    key={r.id}
                    style={{
                      width: 96,
                      textAlign: 'right',
                      borderLeft: '1px solid var(--border-hairline)',
                    }}
                  >
                    {r.name}
                  </th>
                ))}
                <th
                  style={{
                    width: 96,
                    borderLeft: '1px solid var(--border-hairline)',
                  }}
                >
                  Edited
                </th>
                <th style={{ width: 68 }} />
              </tr>
            </thead>

            <tbody>
              <tr className="sheet-add-row">
                <td className="muted" style={{ textAlign: 'center' }}>
                  +
                </td>
                <td>
                  <input
                    type="date"
                    className="sheet-input tabular"
                    value={newDate}
                    onChange={(e) => setNewDate(e.target.value)}
                    aria-label="New date"
                  />
                </td>
                <td>
                  <input
                    className="sheet-input"
                    placeholder="Item purchased & press Enter..."
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleQuickAdd();
                    }}
                    aria-label="New item purchased"
                  />
                </td>
                <td>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    className="sheet-input tabular"
                    value={newQty}
                    onChange={(e) => setNewQty(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleQuickAdd();
                    }}
                    aria-label="New quantity"
                  />
                </td>
                <td>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    className="sheet-input tabular"
                    placeholder="0.00"
                    value={newAmount}
                    onChange={(e) => setNewAmount(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleQuickAdd();
                    }}
                    aria-label="New value"
                  />
                </td>
                <td>
                  <select
                    className="sheet-input"
                    value={newPaidById}
                    onChange={(e) => setNewPaidById(e.target.value)}
                    aria-label="Purchased by"
                  >
                    {activeRoommates.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </td>
                {state.roommates.map((r) => {
                  const checked = !r.archived && newParticipants.includes(r.id);
                  const preview = previewSplits.find(
                    (s) => s.roommateId === r.id
                  );
                  return (
                    <td
                      key={r.id}
                      style={{
                        textAlign: 'right',
                        borderLeft: '1px solid var(--border-hairline)',
                      }}
                    >
                      {r.archived ? (
                        <span className="muted" style={{ fontSize: 11 }}>
                          Archived
                        </span>
                      ) : (
                        <label
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            cursor: 'pointer',
                            fontSize: 12,
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setNewParticipants((prev) =>
                                prev.includes(r.id)
                                  ? prev.length > 1
                                    ? prev.filter((x) => x !== r.id)
                                    : prev
                                  : [...prev, r.id]
                              )
                            }
                          />
                          <span className="tabular muted">
                            {checked && preview
                              ? formatMoney(preview.amountCents, currency)
                              : '—'}
                          </span>
                        </label>
                      )}
                    </td>
                  );
                })}
                <td
                  className="muted"
                  style={{
                    borderLeft: '1px solid var(--border-hairline)',
                    fontSize: 12,
                  }}
                >
                  —
                </td>
                <td style={{ textAlign: 'right' }}>
                  <button
                    className="btn btn-sm btn-primary"
                    disabled={savingNew}
                    onClick={handleQuickAdd}
                    title="Add row"
                    aria-label="Add row"
                  >
                    <Plus size={13} />
                  </button>
                </td>
              </tr>

              {filtered.length === 0 ? (
                <tr>
                  <td
                    colSpan={8 + state.roommates.length}
                    className="empty-state"
                  >
                    No matching rows.
                  </td>
                </tr>
              ) : (
                filtered.map((tx, idx) => (
                  <SheetRow
                    key={tx.id}
                    index={idx + 1}
                    tx={tx}
                    roommates={state.roommates}
                    roommateById={roommateById}
                    currency={currency}
                    onInlineUpdate={handleInlineUpdate}
                    onEdit={onEdit}
                    onDelete={() => onDelete(tx.id)}
                  />
                ))
              )}
            </tbody>

            <tfoot>
              <tr className="sheet-sum-row">
                <td colSpan={4} style={{ fontWeight: 600 }}>
                  Total ({filtered.length})
                </td>
                <td
                  className="tabular"
                  style={{ textAlign: 'right', fontWeight: 700 }}
                >
                  {formatMoney(totalFilteredExpenses, currency)}
                </td>
                <td className="muted" style={{ fontSize: 12 }}>
                  Share / Paid
                </td>
                {state.roommates.map((r) => {
                  const bal = filteredBalances.find(
                    (b) => b.roommateId === r.id
                  );
                  const net = bal?.netCents ?? 0;
                  return (
                    <td
                      key={r.id}
                      style={{
                        textAlign: 'right',
                        borderLeft: '1px solid var(--border-hairline)',
                      }}
                    >
                      <div
                        className={`tabular ${
                          net > 0
                            ? 'positive-text'
                            : net < 0
                              ? 'negative-text'
                              : 'muted'
                        }`}
                        style={{ fontWeight: 700 }}
                      >
                        {net === 0
                          ? 'Settled'
                          : formatMoney(net, currency, true)}
                      </div>
                      <div className="tabular muted" style={{ fontSize: 11 }}>
                        Paid {formatMoney(bal?.paidCents ?? 0, currency)}
                      </div>
                    </td>
                  );
                })}
                <td
                  colSpan={2}
                  style={{ borderLeft: '1px solid var(--border-hairline)' }}
                />
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
}

interface SheetRowProps {
  index: number;
  tx: Transaction;
  roommates: LedgerState['roommates'];
  roommateById: Map<string, LedgerState['roommates'][number]>;
  currency: string;
  onInlineUpdate: (
    tx: Transaction,
    patch: Partial<{
      date: string;
      title: string;
      quantity: number;
      paidById: string;
      amountCents: number;
      participantIds: string[];
    }>
  ) => Promise<boolean>;
  onEdit: (tx: Transaction) => void;
  onDelete: () => void;
}

function SheetRow({
  index,
  tx,
  roommates,
  roommateById,
  currency,
  onInlineUpdate,
  onEdit,
  onDelete,
}: SheetRowProps) {
  const [date, setDate] = useState(tx.date);
  const [title, setTitle] = useState(tx.title);
  const [qty, setQty] = useState(String(tx.quantity ?? 1));
  const [amount, setAmount] = useState(fromCents(tx.amountCents).toFixed(2));

  useEffect(() => {
    if (document.activeElement?.getAttribute('data-tx') !== `${tx.id}-date`) {
      setDate(tx.date);
    }
    if (document.activeElement?.getAttribute('data-tx') !== `${tx.id}-title`) {
      setTitle(tx.title);
    }
    if (document.activeElement?.getAttribute('data-tx') !== `${tx.id}-qty`) {
      setQty(String(tx.quantity ?? 1));
    }
    if (document.activeElement?.getAttribute('data-tx') !== `${tx.id}-amt`) {
      setAmount(fromCents(tx.amountCents).toFixed(2));
    }
  }, [tx.id, tx.date, tx.title, tx.quantity, tx.amountCents]);

  const isSettlement = tx.type === 'settlement';
  const editor = tx.editedById ? roommateById.get(tx.editedById) : null;
  const editedTime = tx.editedAt
    ? tx.editedAt.slice(0, 16).replace('T', ' ')
    : '';

  function toggleParticipant(rmId: string) {
    if (isSettlement) return;
    const current = tx.splits.map((s) => s.roommateId);
    const exists = current.includes(rmId);
    if (exists && current.length <= 1) return;
    const next = exists
      ? current.filter((x) => x !== rmId)
      : [...current, rmId];
    onInlineUpdate(tx, { participantIds: next });
  }

  return (
    <tr>
      <td className="muted tabular" style={{ textAlign: 'center', fontSize: 12 }}>
        {index}
      </td>
      <td>
        <input
          type="date"
          data-tx={`${tx.id}-date`}
          className="sheet-input tabular"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          onBlur={async () => {
            if (date !== tx.date) {
              const ok = await onInlineUpdate(tx, { date });
              if (!ok) setDate(tx.date);
            }
          }}
        />
      </td>
      <td>
        <input
          data-tx={`${tx.id}-title`}
          className="sheet-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={async () => {
            if (title.trim() !== tx.title) {
              const ok = await onInlineUpdate(tx, { title });
              if (!ok) setTitle(tx.title);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
      </td>
      <td>
        {isSettlement ? (
          <span
            className="muted"
            style={{ display: 'block', textAlign: 'right' }}
          >
            —
          </span>
        ) : (
          <input
            type="number"
            min="1"
            step="1"
            data-tx={`${tx.id}-qty`}
            className="sheet-input tabular"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            onBlur={async () => {
              const nextQty = Math.round(Number(qty));
              if (nextQty !== (tx.quantity ?? 1)) {
                const ok = await onInlineUpdate(tx, { quantity: nextQty });
                if (!ok) setQty(String(tx.quantity ?? 1));
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
        )}
      </td>
      <td>
        <input
          type="number"
          step="0.01"
          min="0.01"
          data-tx={`${tx.id}-amt`}
          className="sheet-input tabular"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          onBlur={async () => {
            const cents = toCents(Number(amount));
            if (cents !== tx.amountCents) {
              const ok = await onInlineUpdate(tx, { amountCents: cents });
              if (!ok) setAmount(fromCents(tx.amountCents).toFixed(2));
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
      </td>
      <td>
        <select
          className="sheet-input"
          value={tx.paidById}
          disabled={isSettlement}
          onChange={(e) => onInlineUpdate(tx, { paidById: e.target.value })}
        >
          {roommates.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </td>

      {roommates.map((r) => {
        if (isSettlement) {
          const text =
            tx.paidById === r.id
              ? `+${formatMoney(tx.amountCents, currency)}`
              : tx.settlementToId === r.id
                ? `-${formatMoney(tx.amountCents, currency)}`
                : '—';
          return (
            <td
              key={r.id}
              className="tabular muted"
              style={{
                textAlign: 'right',
                borderLeft: '1px solid var(--border-hairline)',
              }}
            >
              {text}
            </td>
          );
        }

        const split = tx.splits.find((s) => s.roommateId === r.id);
        return (
          <td
            key={r.id}
            style={{
              textAlign: 'right',
              borderLeft: '1px solid var(--border-hairline)',
            }}
          >
            <button
              type="button"
              className="split-toggle tabular"
              onClick={() => toggleParticipant(r.id)}
              title={`Toggle ${r.name}`}
              style={{
                color: split ? 'var(--text)' : 'var(--text-faint)',
              }}
            >
              {split ? formatMoney(split.amountCents, currency) : '—'}
            </button>
          </td>
        );
      })}

      <td
        style={{
          borderLeft: '1px solid var(--border-hairline)',
          whiteSpace: 'nowrap',
        }}
      >
        {editor ? (
          <span
            className="pill pill-warning"
            title={`Edited by ${editor.name} at ${editedTime}`}
          >
            {editor.name}
          </span>
        ) : (
          <span className="muted" style={{ fontSize: 12 }}>
            —
          </span>
        )}
      </td>

      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
        {tx.receiptPath && (
          <a
            href={`/api/receipts/${encodeURIComponent(tx.receiptPath)}`}
            target="_blank"
            rel="noreferrer"
            className="btn btn-ghost btn-sm"
            title="View receipt"
          >
            <Paperclip size={13} />
          </a>
        )}
        <button
          className="btn btn-ghost btn-sm"
          title="Edit details"
          aria-label={`Edit ${tx.title}`}
          onClick={() => onEdit(tx)}
        >
          <Pencil size={13} />
        </button>
        <button
          className="btn btn-ghost btn-sm btn-danger"
          title="Delete"
          aria-label={`Delete ${tx.title}`}
          onClick={onDelete}
        >
          <Trash2 size={13} />
        </button>
      </td>
    </tr>
  );
}
