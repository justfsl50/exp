import { useRef, useState } from 'react';
import { Download, KeyRound, RotateCcw, Trash2, Upload, X } from 'lucide-react';
import { CURRENCY_OPTIONS } from '../../shared/finance.ts';
import { api } from '../api.ts';
import type { AppSettings, LedgerState } from '../../shared/types.ts';

interface SettingsModalProps {
  state: LedgerState;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onUpdateSelfName: (id: string, name: string) => Promise<void>;
  onReset: (mode: 'demo' | 'empty') => Promise<void>;
  onImport: (data: LedgerState) => Promise<void>;
  onToast: (msg: string) => void;
}

export function SettingsModal({
  state,
  onClose,
  onUpdateSettings,
  onUpdateSelfName,
  onReset,
  onImport,
  onToast,
}: SettingsModalProps) {
  const selfProfile = state.roommates.find((r) => r.isSelf);
  const [selfName, setSelfName] = useState(selfProfile?.name ?? 'You');
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  function handleDownloadJson() {
    const blob = new Blob([JSON.stringify(state, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ledger-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleFileImport(e: React.ChangeEvent<HTMLInputElement>) {
    setError('');
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as LedgerState;
      await onImport(parsed);
      onClose();
    } catch (err) {
      setError((err as Error).message || 'Invalid JSON backup.');
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await api.changePassword(currentPw, newPw);
      setCurrentPw('');
      setNewPw('');
      onToast('Password updated');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Settings</h2>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {error && <div className="error-box">{error}</div>}

        <div className="field">
          <label>Your Name</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="input"
              value={selfName}
              onChange={(e) => setSelfName(e.target.value)}
            />
            <button
              className="btn"
              onClick={async () => {
                if (selfProfile && selfName.trim()) {
                  await onUpdateSelfName(selfProfile.id, selfName.trim());
                }
              }}
            >
              Save
            </button>
          </div>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Currency</label>
            <select
              className="select"
              value={state.settings.currency}
              onChange={(e) => onUpdateSettings({ currency: e.target.value })}
            >
              {CURRENCY_OPTIONS.map((c) => (
                <option key={c.code} value={c.symbol}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label>Theme</label>
            <select
              className="select"
              value={state.settings.theme}
              onChange={(e) =>
                onUpdateSettings({
                  theme: e.target.value as 'light' | 'dark',
                })
              }
            >
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </div>
        </div>

        <form
          onSubmit={handleChangePassword}
          style={{
            borderTop: '1px solid var(--border)',
            paddingTop: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Change Password
          </label>
          <div className="form-grid">
            <input
              type="password"
              className="input"
              placeholder="Current password"
              value={currentPw}
              onChange={(e) => setCurrentPw(e.target.value)}
            />
            <input
              type="password"
              className="input"
              placeholder="New password"
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
            />
          </div>
          <button
            type="submit"
            className="btn btn-sm"
            style={{ alignSelf: 'flex-start' }}
          >
            <KeyRound size={13} /> Update Password
          </button>
        </form>

        <div
          style={{
            borderTop: '1px solid var(--border)',
            paddingTop: 12,
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <a className="btn btn-sm" href="/api/export/csv" download>
            <Download size={14} /> CSV
          </a>
          <button className="btn btn-sm" onClick={handleDownloadJson}>
            <Download size={14} /> Backup
          </button>
          <button
            className="btn btn-sm"
            onClick={() => fileRef.current?.click()}
          >
            <Upload size={14} /> Restore
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json"
            style={{ display: 'none' }}
            onChange={handleFileImport}
          />
          <button
            className="btn btn-sm"
            onClick={async () => {
              await onReset('demo');
              onClose();
            }}
          >
            <RotateCcw size={14} /> Demo
          </button>
          <button
            className="btn btn-sm btn-danger"
            onClick={async () => {
              await onReset('empty');
              onClose();
            }}
          >
            <Trash2 size={14} /> Clear
          </button>
        </div>
      </div>
    </div>
  );
}
