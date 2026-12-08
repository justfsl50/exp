import { useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  Copy,
  Pencil,
  Plus,
  QrCode,
  Share2,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  buildWhatsAppMonthlySummary,
  computeRoommateBalances,
  formatMoney,
  simplifyDebts,
  todayIsoDate,
} from '../../shared/finance.ts';
import type { LedgerState, Roommate, Transaction } from '../../shared/types.ts';

interface RoommatesViewProps {
  state: LedgerState;
  activeMemberId: string;
  isAdmin: boolean;
  onAddRoommate?: (name: string, upiId?: string, password?: string) => Promise<void>;
  onUpdateRoommate?: (
    id: string,
    patch: { name?: string; upiId?: string; password?: string; archived?: boolean }
  ) => Promise<void>;
  onDeleteRoommate?: (id: string) => Promise<void>;
  onSettleUp: (fromId: string, toId: string, amountCents: number) => void;
  onPayUpi: (from: Roommate, to: Roommate, amountCents: number) => void;
  onAddSharedExpense: () => void;
  onEditTx: (tx: Transaction) => void;
  onOpenShare?: () => void;
}

export function RoommatesView({
  state,
  activeMemberId,
  isAdmin,
  onAddRoommate,
  onUpdateRoommate,
  onDeleteRoommate,
  onSettleUp,
  onPayUpi,
  onAddSharedExpense,
  onEditTx,
  onOpenShare,
}: RoommatesViewProps) {
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newUpi, setNewUpi] = useState('');
  const [editingRmId, setEditingRmId] = useState('');
  const [editName, setEditName] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editUpi, setEditUpi] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [error, setError] = useState('');
  const { currency } = state.settings;

  const roommateById = new Map(state.roommates.map((r) => [r.id, r]));
  const balances = computeRoommateBalances(state.roommates, state.transactions);
  const simplifiedDebts = simplifyDebts(balances);
  const archivedCount = state.roommates.filter((r) => r.archived).length;

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!onAddRoommate) return;
    setError('');
    if (!newName.trim()) return;
    if (newPassword && newPassword.length < 4) {
      setError('Password must be at least 4 characters (or leave blank).');
      return;
    }
    try {
      await onAddRoommate(
        newName.trim(),
        newUpi.trim() || undefined,
        newPassword || undefined
      );
      setNewName('');
      setNewPassword('');
      setNewUpi('');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleSaveEdit(id: string) {
    if (!onUpdateRoommate) return;
    setError('');
    if (editPassword && editPassword.length < 4) {
      setError('Password must be at least 4 characters (or leave blank).');
      return;
    }
    try {
      await onUpdateRoommate(id, {
        name: editName.trim(),
        upiId: editUpi.trim(),
        ...(editPassword ? { password: editPassword } : {}),
      });
      setEditingRmId('');
      setEditPassword('');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleArchiveToggle(rm: Roommate) {
    if (!onUpdateRoommate) return;
    setError('');
    try {
      await onUpdateRoommate(rm.id, { archived: !rm.archived });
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

  async function copySummary() {
    const text = buildWhatsAppMonthlySummary(
      state,
      todayIsoDate().slice(0, 7)
    );
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 1800);
    } catch {
      window.prompt('Summary:', text);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {error && <div className="error-box">{error}</div>}

      <div className="equal-col">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Balances</h3>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {archivedCount > 0 && (
                <button
                  className="btn btn-sm"
                  onClick={() => setShowArchived((s) => !s)}
                >
                  {showArchived ? 'Hide Archived' : `Archived (${archivedCount})`}
                </button>
              )}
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
              if (rm.archived && !showArchived) return null;
              const isEditing = editingRmId === rm.id;
              return (
                <div key={rm.id} className="list-row">
                  <div className="row-main" style={{ flex: 1 }}>
                    <div
                      className="avatar"
                      style={{ background: rm.color || '#111827' }}
                    >
                      {rm.name.slice(0, 1).toUpperCase()}
                    </div>
                    {isEditing ? (
                      <div
                        style={{
                          display: 'flex',
                          gap: 6,
                          flexWrap: 'wrap',
                          flex: 1,
                        }}
                      >
                        <input
                          className="input"
                          style={{ maxWidth: 140, padding: '4px 8px' }}
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          placeholder="Name"
                        />
                        <input
                          type="password"
                          className="input"
                          style={{ maxWidth: 180, padding: '4px 8px' }}
                          value={editPassword}
                          onChange={(e) => setEditPassword(e.target.value)}
                          placeholder="New password (optional)"
                        />
                        <input
                          className="input"
                          style={{ maxWidth: 170, padding: '4px 8px' }}
                          value={editUpi}
                          onChange={(e) => setEditUpi(e.target.value)}
                          placeholder="UPI ID (optional)"
                        />
                        <button
                          className="btn btn-sm btn-primary"
                          onClick={() => handleSaveEdit(rm.id)}
                        >
                          <Check size={13} />
                        </button>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => setEditingRmId('')}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ) : (
                      <div>
                        <div className="row-title">
                          {rm.name}{' '}
                          {rm.id === activeMemberId && (
                            <span className="pill pill-positive">You</span>
                          )}
                          {rm.isSelf && (
                            <span className="pill">Admin</span>
                          )}
                          {rm.linkedUsername && (
                            <span className="pill">Login active</span>
                          )}
                          {rm.archived && <span className="pill">Archived</span>}
                        </div>
                        <div className="row-sub tabular">
                          Paid {formatMoney(b.paidCents, currency)} • Share{' '}
                          {formatMoney(b.shareCents, currency)}
                          {rm.upiId ? ` • UPI: ${rm.upiId}` : ''}
                        </div>
                      </div>
                    )}
                  </div>
                  {!isEditing && (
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
                      {isAdmin && onUpdateRoommate && (
                        <button
                          className="btn btn-ghost btn-sm"
                          title="Edit roommate / password"
                          onClick={() => {
                            setEditingRmId(rm.id);
                            setEditName(rm.name);
                            setEditPassword('');
                            setEditUpi(rm.upiId ?? '');
                          }}
                        >
                          <Pencil size={13} />
                        </button>
                      )}
                      {!rm.isSelf && isAdmin && onUpdateRoommate && (
                        <button
                          className="btn btn-ghost btn-sm"
                          title={rm.archived ? 'Unarchive' : 'Archive'}
                          onClick={() => handleArchiveToggle(rm)}
                        >
                          {rm.archived ? (
                            <ArchiveRestore size={14} />
                          ) : (
                            <Archive size={14} />
                          )}
                        </button>
                      )}
                      {!rm.isSelf && isAdmin && onDeleteRoommate && (
                        <button
                          className="btn btn-ghost btn-sm btn-danger"
                          title="Delete"
                          onClick={() => handleRemove(rm.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {isAdmin && onAddRoommate ? (
            <form
              onSubmit={handleAdd}
              style={{
                display: 'flex',
                gap: 8,
                marginTop: 14,
                flexWrap: 'wrap',
              }}
            >
              <input
                className="input"
                style={{ flex: 1, minWidth: 130 }}
                placeholder="Roommate name..."
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <input
                type="password"
                className="input"
                style={{ flex: 1, minWidth: 160 }}
                placeholder="Login password (optional)"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1, minWidth: 140 }}
                placeholder="UPI ID (optional)"
                value={newUpi}
                onChange={(e) => setNewUpi(e.target.value)}
              />
              <button type="submit" className="btn">
                <UserPlus size={14} /> Add
              </button>
            </form>
          ) : (
            <div className="muted" style={{ fontSize: 12, marginTop: 12 }}>
              Only admin can add or edit roommates.
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Settlements</h3>
            <button className="btn btn-sm" onClick={copySummary}>
              {copiedSummary ? <Check size={13} /> : <Copy size={13} />}
              {copiedSummary ? 'Copied' : 'WhatsApp Summary'}
            </button>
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
                      {from && to && to.upiId && (
                        <button
                          className="btn btn-sm"
                          onClick={() => onPayUpi(from, to, debt.amountCents)}
                        >
                          <QrCode size={13} /> Pay
                        </button>
                      )}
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
