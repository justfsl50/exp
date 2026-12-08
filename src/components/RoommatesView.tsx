import { useState } from 'react';
import { Check, Pencil, Plus, Share2, Trash2, UserPlus } from 'lucide-react';
import {
  computeRoommateBalances,
  formatMoney,
  simplifyDebts,
} from '../../shared/finance.ts';
import type { LedgerState, Transaction } from '../../shared/types.ts';

interface RoommatesViewProps {
  state: LedgerState;
  activeMemberId: string;
  onAddRoommate?: (name: string) => Promise<void>;
  onDeleteRoommate?: (id: string) => Promise<void>;
  onSettleUp: (fromId: string, toId: string, amountCents: number) => void;
  onAddSharedExpense: () => void;
  onEditTx: (tx: Transaction) => void;
  onOpenShare?: () => void;
}

export function RoommatesView({
  state,
  activeMemberId,
  onAddRoommate,
  onDeleteRoommate,
  onSettleUp,
  onAddSharedExpense,
  onEditTx,
  onOpenShare,
}: RoommatesViewProps) {
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');
  const { currency } = state.settings;

  const roommateById = new Map(state.roommates.map((r) => [r.id, r]));
  const balances = computeRoommateBalances(state.roommates, state.transactions);
  const simplifiedDebts = simplifyDebts(balances);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!onAddRoommate) return;
    setError('');
    if (!newName.trim()) return;
    try {
      await onAddRoommate(newName.trim());
      setNewName('');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleRemove(id: string) {
    if (!onDeleteRoommate) return;
    setError('');
    try {
      await onDeleteRoommate(id);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {error && <div className="error-box">{error}</div>}

      <div className="equal-col">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Balances</h3>
            <div style={{ display: 'flex', gap: 8 }}>
              {onOpenShare && (
                <button className="btn btn-sm" onClick={onOpenShare}>
                  <Share2 size={14} /> Share
                </button>
              )}
              <button
                className="btn btn-sm btn-primary"
                onClick={onAddSharedExpense}
              >
                <Plus size={14} /> Split
              </button>
            </div>
          </div>

          <div className="list-rows">
            {balances.map((b) => {
              const rm = roommateById.get(b.roommateId);
              if (!rm) return null;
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
                          <span className="pill">Active</span>
                        )}
                      </div>
                      <div className="row-sub tabular">
                        Paid {formatMoney(b.paidCents, currency)} • Share{' '}
                        {formatMoney(b.shareCents, currency)}
                      </div>
                    </div>
                  </div>
                  <div className="row-right">
                    <span
                      className={`row-amount tabular ${
                        b.netCents > 0
                          ? 'positive-text'
                          : b.netCents < 0
                            ? 'negative-text'
                            : 'muted'
                      }`}
                    >
                      {b.netCents === 0
                        ? 'Settled'
                        : formatMoney(b.netCents, currency, true)}
                    </span>
                    {!rm.isSelf && onDeleteRoommate && (
                      <button
                        className="btn btn-ghost btn-sm btn-danger"
                        title="Remove"
                        onClick={() => handleRemove(rm.id)}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {onAddRoommate && (
            <form
              onSubmit={handleAdd}
              style={{ display: 'flex', gap: 8, marginTop: 14 }}
            >
              <input
                className="input"
                placeholder="Add roommate..."
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <button type="submit" className="btn">
                <UserPlus size={14} /> Add
              </button>
            </form>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Settlements</h3>
          </div>

          {simplifiedDebts.length === 0 ? (
            <div className="empty-state">
              <Check size={18} style={{ marginBottom: 4 }} />
              <div>All settled.</div>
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
                        <strong>{from?.name}</strong> →{' '}
                        <strong>{to?.name}</strong>
                      </div>
                    </div>
                    <div className="row-right">
                      <span className="row-amount tabular">
                        {formatMoney(debt.amountCents, currency)}
                      </span>
                      <button
                        className="btn btn-sm btn-primary"
                        onClick={() =>
                          onSettleUp(debt.fromId, debt.toId, debt.amountCents)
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

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Split Breakdown</h3>
        </div>

        {state.transactions.length === 0 ? (
          <div className="empty-state">No entries yet.</div>
        ) : (
          <div className="list-rows">
            {state.transactions.map((tx) => {
              const payer = roommateById.get(tx.paidById);
              const receiver = tx.settlementToId
                ? roommateById.get(tx.settlementToId)
                : null;
              const editor = tx.editedById
                ? roommateById.get(tx.editedById)
                : null;
              return (
                <div key={tx.id} className="list-row">
                  <div className="row-main">
                    <div>
                      <div className="row-title">
                        {tx.title}{' '}
                        {editor && (
                          <span className="pill pill-warning">
                            Edited: {editor.name}
                          </span>
                        )}
                      </div>
                      <div className="row-sub">
                        <span>{tx.date}</span>
                        <span>•</span>
                        {tx.type === 'settlement' ? (
                          <span>
                            {payer?.name} → {receiver?.name}
                          </span>
                        ) : (
                          <span>
                            {payer?.name} •{' '}
                            {tx.splits
                              .map(
                                (s) =>
                                  `${
                                    roommateById.get(s.roommateId)?.name ?? ''
                                  }: ${formatMoney(s.amountCents, currency)}`
                              )
                              .join(', ')}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="row-right">
                    <span className="row-amount tabular">
                      {formatMoney(tx.amountCents, currency)}
                    </span>
                    <button
                      className="btn btn-ghost btn-sm"
                      title="Edit"
                      onClick={() => onEditTx(tx)}
                    >
                      <Pencil size={14} />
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
