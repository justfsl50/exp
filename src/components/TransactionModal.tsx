import { useMemo, useRef, useState } from 'react';
import { ClipboardPaste, ImagePlus, Plus, Trash2, X } from 'lucide-react';
import {
  ROOMMATE_CATEGORIES,
  calculateSplits,
  formatMoney,
  fromCents,
  getSelfRoommateId,
  isValidIsoDate,
  toCents,
  todayIsoDate,
} from '../../shared/finance.ts';
import { api } from '../api.ts';
import type { SaveTransactionPayload } from '../api.ts';
import type {
  Roommate,
  SplitMode,
  Transaction,
  TransactionType,
} from '../../shared/types.ts';

export interface TransactionDraft {
  type: TransactionType;
  paidById?: string;
  settlementToId?: string;
  amountCents?: number;
  title?: string;
}

interface BatchItemRow {
  key: string;
  title: string;
  quantity: string;
  amount: string;
  category: string;
}

interface TransactionModalProps {
  roommates: Roommate[];
  currency: string;
  editingTx: Transaction | null;
  initialDraft: TransactionDraft | null;
  defaultMemberId?: string;
  onClose: () => void;
  onSave: (
    payload: SaveTransactionPayload,
    existingId?: string
  ) => Promise<void>;
  onSaveBatch: (items: SaveTransactionPayload[]) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
}

function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read receipt image.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Unsupported image format.'));
      img.onload = () => {
        const maxDim = 1280;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function makeEmptyRow(defaultCategory = 'Groceries'): BatchItemRow {
  return {
    key: Math.random().toString(36).slice(2, 9),
    title: '',
    quantity: '1',
    amount: '',
    category: defaultCategory,
  };
}

export function TransactionModal({
  roommates,
  currency,
  editingTx,
  initialDraft,
  defaultMemberId,
  onClose,
  onSave,
  onSaveBatch,
  onDelete,
}: TransactionModalProps) {
  const selfId =
    defaultMemberId || getSelfRoommateId(roommates) || roommates[0]?.id || '';
  const otherId = roommates.find((r) => r.id !== selfId)?.id ?? selfId;

  const [type, setType] = useState<TransactionType>(
    editingTx?.type ?? initialDraft?.type ?? 'expense'
  );
  const [date, setDate] = useState(editingTx?.date ?? todayIsoDate());
  const [paidById, setPaidById] = useState(
    editingTx?.paidById ?? initialDraft?.paidById ?? selfId
  );
  const [settlementToId, setSettlementToId] = useState(
    editingTx?.settlementToId ?? initialDraft?.settlementToId ?? otherId
  );
  const [notes, setNotes] = useState(editingTx?.notes ?? '');

  // Single-item (for editing or Settle Up)
  const [title, setTitle] = useState(
    editingTx?.title ?? initialDraft?.title ?? ''
  );
  const [quantity, setQuantity] = useState(String(editingTx?.quantity ?? 1));
  const [amount, setAmount] = useState(
    editingTx
      ? fromCents(editingTx.amountCents).toFixed(2)
      : initialDraft?.amountCents
        ? fromCents(initialDraft.amountCents).toFixed(2)
        : ''
  );
  const [category, setCategory] = useState(editingTx?.category ?? 'Groceries');

  // Multi-row items when adding expenses
  const [rows, setRows] = useState<BatchItemRow[]>(() => [makeEmptyRow()]);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [showCustomSplit, setShowCustomSplit] = useState(
    Boolean(editingTx && editingTx.splitMode && editingTx.splitMode !== 'equal')
  );

  const [splitMode, setSplitMode] = useState<SplitMode>(
    editingTx?.splitMode ?? 'equal'
  );
  const activeRoommates = roommates.filter((r) => !r.archived);
  const selectableRoommates = editingTx ? roommates : activeRoommates;

  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    if (editingTx && editingTx.splits.length > 0) {
      return editingTx.splits.map((s) => s.roommateId);
    }
    return activeRoommates.map((r) => r.id);
  });
  const [receiptPath, setReceiptPath] = useState<string | null>(
    editingTx?.receiptPath ?? null
  );
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const receiptInputRef = useRef<HTMLInputElement>(null);
  const [customValues, setCustomValues] = useState<Record<string, string>>(
    () => {
      const map: Record<string, string> = {};
      if (editingTx && editingTx.splits.length > 0) {
        for (const s of editingTx.splits) {
          if (editingTx.splitMode === 'exact') {
            map[s.roommateId] = fromCents(s.amountCents).toFixed(2);
          } else if (s.value !== undefined) {
            map[s.roommateId] = String(s.value);
          }
        }
      } else {
        const equalPct =
          roommates.length > 0 ? (100 / roommates.length).toFixed(1) : '100';
        for (const r of roommates) map[r.id] = equalPct;
      }
      return map;
    }
  );

  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const lastTitleRef = useRef<HTMLInputElement>(null);

  const isEditing = Boolean(editingTx);
  const isBatchAdd = !isEditing && type === 'expense';
  const useCustomSplit =
    showCustomSplit && (isEditing || rows.length === 1) && splitMode !== 'equal';

  const singleAmountCents = toCents(Number(amount || 0));
  const batchTotalCents = rows.reduce(
    (sum, r) => sum + toCents(Number(r.amount || 0)),
    0
  );
  const activeTotalCents = isBatchAdd ? batchTotalCents : singleAmountCents;

  const splitPreview = useMemo(() => {
    if (type !== 'expense' || activeTotalCents <= 0) {
      return { splits: [], error: '' };
    }
    const modeToUse =
      isBatchAdd && rows.length > 1 ? 'equal' : splitMode;
    try {
      const inputs = selectedIds.map((id) => {
        const raw = Number(customValues[id] ?? 0);
        if (modeToUse === 'exact') return { roommateId: id, value: toCents(raw) };
        if (modeToUse === 'percent') return { roommateId: id, value: raw };
        if (modeToUse === 'shares') return { roommateId: id, value: raw || 1 };
        return { roommateId: id };
      });
      return {
        splits: calculateSplits(activeTotalCents, modeToUse, inputs),
        error: '',
      };
    } catch (err) {
      return { splits: [], error: (err as Error).message };
    }
  }, [
    type,
    activeTotalCents,
    isBatchAdd,
    rows.length,
    splitMode,
    selectedIds,
    customValues,
  ]);

  function toggleParticipant(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id)
        ? prev.length > 1
          ? prev.filter((x) => x !== id)
          : prev
        : [...prev, id]
    );
  }

  function handleSplitModeChange(nextMode: SplitMode) {
    setSplitMode(nextMode);
    if (nextMode === 'percent' && selectedIds.length > 0) {
      const each = (100 / selectedIds.length).toFixed(2);
      const next: Record<string, string> = {};
      for (const id of selectedIds) next[id] = each;
      setCustomValues(next);
    } else if (nextMode === 'shares') {
      const next: Record<string, string> = {};
      for (const id of selectedIds) next[id] = '1';
      setCustomValues(next);
    } else if (nextMode === 'exact') {
      const refCents = isBatchAdd
        ? toCents(Number(rows[0]?.amount || 0))
        : singleAmountCents;
      if (refCents > 0) {
        const splits = calculateSplits(
          refCents,
          'equal',
          selectedIds.map((id) => ({ roommateId: id }))
        );
        const next: Record<string, string> = {};
        for (const s of splits) {
          next[s.roommateId] = fromCents(s.amountCents).toFixed(2);
        }
        setCustomValues(next);
      }
    }
  }

  function addRow() {
    setRows((prev) => [...prev, makeEmptyRow()]);
    setShowCustomSplit(false);
    setSplitMode('equal');
    setTimeout(() => lastTitleRef.current?.focus(), 20);
  }

  function updateRow(key: string, patch: Partial<BatchItemRow>) {
    setRows((prev) =>
      prev.map((r) => (r.key === key ? { ...r, ...patch } : r))
    );
  }

  function removeRow(key: string) {
    setRows((prev) => (prev.length > 1 ? prev.filter((r) => r.key !== key) : prev));
  }

  function handleApplyPaste() {
    const lines = pasteText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const parsed: BatchItemRow[] = [];

    for (const line of lines) {
      const parts = line.includes('\t')
        ? line.split('\t').map((p) => p.trim())
        : line.includes(',')
          ? line.split(',').map((p) => p.trim())
          : line.split(/\s{2,}/).map((p) => p.trim());

      if (parts.length >= 3) {
        const amt = Number(parts[parts.length - 1].replace(/[^0-9.]/g, ''));
        const qty = Number(parts[parts.length - 2].replace(/[^0-9]/g, ''));
        const item = parts.slice(0, parts.length - 2).join(', ');
        if (item && amt > 0) {
          parsed.push({
            key: Math.random().toString(36).slice(2, 9),
            title: item,
            quantity: qty > 0 ? String(qty) : '1',
            amount: amt.toFixed(2),
            category: 'Groceries',
          });
        }
      } else if (parts.length === 2) {
        const amt = Number(parts[1].replace(/[^0-9.]/g, ''));
        if (parts[0] && amt > 0) {
          parsed.push({
            key: Math.random().toString(36).slice(2, 9),
            title: parts[0],
            quantity: '1',
            amount: amt.toFixed(2),
            category: 'Groceries',
          });
        }
      }
    }

    if (parsed.length === 0) {
      setError('Could not read rows. Use: Item, Value or Item, Qty, Value');
      return;
    }

    setRows((prev) => {
      const nonEmpty = prev.filter((r) => r.title.trim() || r.amount.trim());
      return [...nonEmpty, ...parsed];
    });
    setPasteText('');
    setPasteOpen(false);
    setError('');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    if (!isValidIsoDate(date)) {
      setError('Enter a valid calendar date (YYYY-MM-DD).');
      return;
    }

    // Batch / Multi-Add path
    if (isBatchAdd) {
      const filled = rows.filter(
        (r) => r.title.trim() || r.amount.trim()
      );
      if (filled.length === 0) {
        setError('Enter at least one item and value.');
        return;
      }

      const effectiveMode: SplitMode =
        filled.length === 1 && showCustomSplit ? splitMode : 'equal';

      if (filled.length === 1 && effectiveMode !== 'equal' && splitPreview.error) {
        setError(splitPreview.error);
        return;
      }

      const payloads: SaveTransactionPayload[] = [];
      for (let i = 0; i < filled.length; i++) {
        const r = filled[i];
        const rowAmt = toCents(Number(r.amount || 0));
        const rowQty = Math.round(Number(r.quantity));
        if (!r.title.trim()) {
          setError(`Row ${i + 1}: enter an item name.`);
          return;
        }
        if (!Number.isFinite(rowQty) || rowQty < 1) {
          setError(`Row ${i + 1}: quantity must be at least 1.`);
          return;
        }
        if (rowAmt <= 0) {
          setError(`Row ${i + 1}: enter a value greater than 0.`);
          return;
        }

        const splitInputs =
          effectiveMode === 'equal'
            ? selectedIds.map((id) => ({ roommateId: id }))
            : selectedIds.map((id) => {
                const raw = Number(customValues[id] ?? 0);
                return {
                  roommateId: id,
                  value:
                    effectiveMode === 'exact'
                      ? toCents(raw)
                      : effectiveMode === 'shares'
                        ? raw || 1
                        : raw,
                };
              });

        payloads.push({
          type: 'expense',
          title: r.title.trim(),
          quantity: rowQty,
          amountCents: rowAmt,
          category: r.category || 'Groceries',
          date,
          notes: '',
          paidById,
          splitMode: effectiveMode,
          splitInputs,
          receiptPath: filled.length === 1 ? receiptPath : null,
        });
      }

      setSaving(true);
      try {
        if (payloads.length === 1) {
          await onSave(payloads[0]);
        } else {
          await onSaveBatch(payloads);
        }
        onClose();
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setSaving(false);
      }
      return;
    }

    // Single edit or Settlement path
    if (!title.trim()) {
      setError('Enter a description.');
      return;
    }
    const parsedQty = Math.round(Number(quantity));
    if (type === 'expense' && (!Number.isFinite(parsedQty) || parsedQty < 1)) {
      setError('Quantity must be at least 1.');
      return;
    }
    if (singleAmountCents <= 0) {
      setError('Enter an amount greater than zero.');
      return;
    }

    const payload: SaveTransactionPayload = {
      type,
      title: title.trim(),
      quantity: type === 'expense' ? parsedQty : 1,
      amountCents: singleAmountCents,
      category: type === 'settlement' ? 'Settlement' : category,
      date,
      notes: notes.trim(),
      paidById,
      receiptPath,
    };

    if (type === 'settlement') {
      payload.settlementToId = settlementToId;
    } else {
      if (splitPreview.error) {
        setError(splitPreview.error);
        return;
      }
      payload.splitMode = splitMode;
      payload.splitInputs = selectedIds.map((id) => {
        const raw = Number(customValues[id] ?? 0);
        return {
          roommateId: id,
          value:
            splitMode === 'exact'
              ? toCents(raw)
              : splitMode === 'shares'
                ? raw || 1
                : raw,
        };
      });
    }

    setSaving(true);
    try {
      await onSave(payload, editingTx?.id);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleReceiptPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    setUploadingReceipt(true);
    try {
      const dataUrl = await compressImageToDataUrl(file);
      const saved = await api.uploadReceipt(dataUrl);
      setReceiptPath(saved.receiptPath);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploadingReceipt(false);
      e.target.value = '';
    }
  }

  const validRowCount = rows.filter(
    (r) => r.title.trim() && toCents(Number(r.amount || 0)) > 0
  ).length;
  const perPersonCents =
    selectedIds.length > 0 && batchTotalCents > 0
      ? Math.round(batchTotalCents / selectedIds.length)
      : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        style={{ maxWidth: isBatchAdd ? 600 : 500 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2>
            {isEditing
              ? 'Edit Entry'
              : type === 'settlement'
                ? 'Settle Up'
                : 'Add Expenses'}
          </h2>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
        >
          {!isEditing && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <div className="segmented">
                <button
                  type="button"
                  className={type === 'expense' ? 'active' : ''}
                  onClick={() => setType('expense')}
                >
                  Expenses
                </button>
                <button
                  type="button"
                  className={type === 'settlement' ? 'active' : ''}
                  onClick={() => {
                    setType('settlement');
                    if (!title) setTitle('Roommate settlement');
                  }}
                >
                  Settle Up
                </button>
              </div>

              {isBatchAdd && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setPasteOpen((v) => !v)}
                >
                  <ClipboardPaste size={13} /> Paste list
                </button>
              )}
            </div>
          )}

          {error && <div className="error-box">{error}</div>}

          {/* Simple multi-add mode */}
          {isBatchAdd ? (
            <>
              <div className="form-grid">
                <div className="field">
                  <label>Paid By</label>
                  <select
                    className="select"
                    value={paidById}
                    onChange={(e) => setPaidById(e.target.value)}
                  >
                    {roommates.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label>Date</label>
                  <input
                    type="date"
                    className="input"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </div>
              </div>

              {pasteOpen && (
                <div
                  style={{
                    padding: 10,
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface-subtle)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <span className="muted" style={{ fontSize: 12 }}>
                    Paste one item per line: <code>Tomato, 2, 20</code> or{' '}
                    <code>Milk, 60</code>
                  </span>
                  <textarea
                    className="input"
                    rows={3}
                    placeholder={'Tomato, 2, 20\nMustard oil, 3, 420'}
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setPasteOpen(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={handleApplyPaste}
                    >
                      Fill Rows
                    </button>
                  </div>
                </div>
              )}

              {/* Item rows */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 64px 104px 32px',
                    gap: 8,
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--text-muted)',
                    padding: '0 2px',
                  }}
                >
                  <span>Item</span>
                  <span style={{ textAlign: 'right' }}>Qty</span>
                  <span style={{ textAlign: 'right' }}>Value ({currency})</span>
                  <span />
                </div>

                {rows.map((row, idx) => (
                  <div
                    key={row.key}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 64px 104px 32px',
                      gap: 8,
                      alignItems: 'center',
                    }}
                  >
                    <input
                      ref={idx === rows.length - 1 ? lastTitleRef : undefined}
                      className="input"
                      placeholder="e.g. Tomato, chilli"
                      value={row.title}
                      onChange={(e) =>
                        updateRow(row.key, { title: e.target.value })
                      }
                      autoFocus={idx === 0}
                    />
                    <input
                      type="number"
                      min="1"
                      step="1"
                      className="input tabular"
                      style={{ textAlign: 'right' }}
                      value={row.quantity}
                      onChange={(e) =>
                        updateRow(row.key, { quantity: e.target.value })
                      }
                      aria-label={`Row ${idx + 1} quantity`}
                    />
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      className="input tabular"
                      style={{ textAlign: 'right' }}
                      placeholder="0.00"
                      value={row.amount}
                      onChange={(e) =>
                        updateRow(row.key, { amount: e.target.value })
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && idx === rows.length - 1) {
                          e.preventDefault();
                          addRow();
                        }
                      }}
                      aria-label={`Row ${idx + 1} value`}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-danger"
                      disabled={rows.length === 1}
                      onClick={() => removeRow(row.key)}
                      title="Remove item"
                      aria-label={`Remove row ${idx + 1}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}

                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ alignSelf: 'flex-start', marginTop: 2 }}
                  onClick={addRow}
                >
                  <Plus size={14} /> Add another item
                </button>
              </div>

              {/* Simple Split Between chips */}
              <div
                style={{
                  borderTop: '1px solid var(--border-hairline)',
                  paddingTop: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    Split between
                  </span>
                  {rows.length === 1 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ fontSize: 11.5, padding: '2px 6px' }}
                      onClick={() => setShowCustomSplit((v) => !v)}
                    >
                      {showCustomSplit ? 'Equal split' : 'Custom split'}
                    </button>
                  )}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {selectableRoommates.map((r) => {
                    const checked = selectedIds.includes(r.id);
                    return (
                      <label
                        key={r.id}
                        className={`pill ${checked ? 'pill-positive' : ''}`}
                        style={{
                          cursor: 'pointer',
                          padding: '4px 10px',
                          gap: 6,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleParticipant(r.id)}
                        />
                        {r.name}
                      </label>
                    );
                  })}
                </div>

                {showCustomSplit && rows.length === 1 && (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      padding: 10,
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface-subtle)',
                    }}
                  >
                    <select
                      className="select"
                      value={splitMode}
                      onChange={(e) =>
                        handleSplitModeChange(e.target.value as SplitMode)
                      }
                    >
                      <option value="equal">Equal</option>
                      <option value="exact">Exact ({currency})</option>
                      <option value="percent">Percentages (%)</option>
                      <option value="shares">Shares (1x, 2x...)</option>
                    </select>

                    {splitMode !== 'equal' &&
                      selectedIds.map((id) => {
                        const rm = roommates.find((r) => r.id === id);
                        const preview = splitPreview.splits.find(
                          (s) => s.roommateId === id
                        );
                        return (
                          <div
                            key={id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                            }}
                          >
                            <span style={{ fontSize: 13 }}>{rm?.name}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <input
                                type="number"
                                step={splitMode === 'shares' ? '1' : '0.01'}
                                min="0"
                                className="input"
                                style={{ width: 92, padding: '4px 8px' }}
                                value={customValues[id] ?? ''}
                                onChange={(e) =>
                                  setCustomValues((prev) => ({
                                    ...prev,
                                    [id]: e.target.value,
                                  }))
                                }
                              />
                              <span className="tabular muted" style={{ fontSize: 12 }}>
                                {preview
                                  ? formatMoney(preview.amountCents, currency)
                                  : '—'}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    {useCustomSplit && splitPreview.error && (
                      <div className="error-box">{splitPreview.error}</div>
                    )}
                  </div>
                )}
              </div>

              {rows.length === 1 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <input
                    ref={receiptInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={handleReceiptPick}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={uploadingReceipt}
                    onClick={() => receiptInputRef.current?.click()}
                  >
                    <ImagePlus size={14} />{' '}
                    {uploadingReceipt
                      ? 'Uploading...'
                      : receiptPath
                        ? 'Replace Receipt'
                        : 'Attach Receipt'}
                  </button>
                  {receiptPath && (
                    <>
                      <a
                        href={`/api/receipts/${encodeURIComponent(receiptPath)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <img
                          src={`/api/receipts/${encodeURIComponent(receiptPath)}`}
                          alt="Receipt"
                          style={{
                            height: 32,
                            width: 32,
                            objectFit: 'cover',
                            borderRadius: 6,
                            border: '1px solid var(--border-hairline)',
                          }}
                        />
                      </a>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm btn-danger"
                        onClick={() => setReceiptPath(null)}
                      >
                        Remove
                      </button>
                    </>
                  )}
                </div>
              )}

              <div
                className="modal-footer"
                style={{
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  borderTop: '1px solid var(--border-hairline)',
                  paddingTop: 12,
                }}
              >
                <div className="tabular" style={{ fontSize: 13 }}>
                  <strong>{formatMoney(batchTotalCents, currency)}</strong>
                  {perPersonCents > 0 && (
                    <span className="muted">
                      {' '}
                      • {formatMoney(perPersonCents, currency)} / person
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn" onClick={onClose}>
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={saving}
                  >
                    {saving
                      ? 'Saving...'
                      : validRowCount > 1
                        ? `Add ${validRowCount} Expenses`
                        : 'Add Expense'}
                  </button>
                </div>
              </div>
            </>
          ) : (
            /* Single edit or Settle Up */
            <>
              <div className="field">
                <label>{type === 'settlement' ? 'Note' : 'Item'}</label>
                <input
                  className="input"
                  placeholder="Description"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  autoFocus
                />
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns:
                    type === 'expense' ? '0.6fr 1fr 1fr' : '1fr 1fr',
                  gap: 12,
                }}
              >
                {type === 'expense' && (
                  <div className="field">
                    <label>Qty</label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      className="input"
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                    />
                  </div>
                )}

                <div className="field">
                  <label>Value ({currency})</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    className="input"
                    placeholder="0.00"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                </div>

                <div className="field">
                  <label>Date</label>
                  <input
                    type="date"
                    className="input"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </div>
              </div>

              {type === 'settlement' ? (
                <div className="form-grid">
                  <div className="field">
                    <label>From</label>
                    <select
                      className="select"
                      value={paidById}
                      onChange={(e) => setPaidById(e.target.value)}
                    >
                      {selectableRoommates.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label>To</label>
                    <select
                      className="select"
                      value={settlementToId}
                      onChange={(e) => setSettlementToId(e.target.value)}
                    >
                      {selectableRoommates.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : (
                <>
                  <div className="form-grid">
                    <div className="field">
                      <label>Paid By</label>
                      <select
                        className="select"
                        value={paidById}
                        onChange={(e) => setPaidById(e.target.value)}
                      >
                        {selectableRoommates.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    </div>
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
                  </div>

                  <div className="field">
                    <label>Split Method</label>
                    <select
                      className="select"
                      value={splitMode}
                      onChange={(e) =>
                        handleSplitModeChange(e.target.value as SplitMode)
                      }
                    >
                      <option value="equal">Equal</option>
                      <option value="exact">Exact ({currency})</option>
                      <option value="percent">Percentages (%)</option>
                      <option value="shares">Shares</option>
                    </select>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {roommates.map((r) => {
                      const checked = selectedIds.includes(r.id);
                      const splitRow = splitPreview.splits.find(
                        (s) => s.roommateId === r.id
                      );
                      return (
                        <div
                          key={r.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                          }}
                        >
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              cursor: 'pointer',
                              fontSize: 13,
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleParticipant(r.id)}
                            />
                            {r.name}
                          </label>
                          {checked && splitMode !== 'equal' && (
                            <input
                              type="number"
                              step={splitMode === 'shares' ? '1' : '0.01'}
                              min="0"
                              className="input"
                              style={{ width: 92, padding: '4px 8px' }}
                              value={customValues[r.id] ?? ''}
                              onChange={(e) =>
                                setCustomValues((prev) => ({
                                  ...prev,
                                  [r.id]: e.target.value,
                                }))
                              }
                            />
                          )}
                          <span className="tabular muted" style={{ fontSize: 12.5 }}>
                            {checked && splitRow
                              ? formatMoney(splitRow.amountCents, currency)
                              : '—'}
                          </span>
                        </div>
                      );
                    })}
                    {splitPreview.error && (
                      <div className="error-box">{splitPreview.error}</div>
                    )}
                  </div>
                </>
              )}

              <div className="field">
                <label>Notes (optional)</label>
                <input
                  className="input"
                  placeholder="Optional note"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              <div className="field">
                <label>Receipt Photo (optional)</label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <input
                    ref={receiptInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={handleReceiptPick}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={uploadingReceipt}
                    onClick={() => receiptInputRef.current?.click()}
                  >
                    <ImagePlus size={14} />{' '}
                    {uploadingReceipt
                      ? 'Uploading...'
                      : receiptPath
                        ? 'Replace Receipt'
                        : 'Attach Receipt'}
                  </button>
                  {receiptPath && (
                    <>
                      <a
                        href={`/api/receipts/${encodeURIComponent(receiptPath)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <img
                          src={`/api/receipts/${encodeURIComponent(receiptPath)}`}
                          alt="Receipt"
                          style={{
                            height: 36,
                            width: 36,
                            objectFit: 'cover',
                            borderRadius: 6,
                            border: '1px solid var(--border-hairline)',
                          }}
                        />
                      </a>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm btn-danger"
                        onClick={() => setReceiptPath(null)}
                      >
                        Remove
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div
                className="modal-footer"
                style={{
                  justifyContent: isEditing ? 'space-between' : 'flex-end',
                }}
              >
                {isEditing && editingTx && onDelete && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={async () => {
                      await onDelete(editingTx.id);
                      onClose();
                    }}
                  >
                    Delete
                  </button>
                )}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn" onClick={onClose}>
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={saving}
                  >
                    {saving
                      ? 'Saving...'
                      : isEditing
                        ? 'Save'
                        : 'Record Settlement'}
                  </button>
                </div>
              </div>
            </>
          )}
        </form>
      </div>
    </div>
  );
}
