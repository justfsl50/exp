import { useEffect, useRef, useState } from 'react';
import {
  Database,
  Download,
  KeyRound,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { CURRENCY_OPTIONS } from '../../shared/finance.ts';
import { api } from '../api.ts';
import type {
  AppSettings,
  AuthUser,
  BackupFileInfo,
  LedgerState,
} from '../../shared/types.ts';

interface SettingsModalProps {
  state: LedgerState;
  user: AuthUser | null;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onUpdateProfile: (patch: {
    displayName?: string;
    upiId?: string;
  }) => Promise<void>;
  onReset: (mode: 'demo' | 'empty') => Promise<void>;
  onImport: (data: LedgerState) => Promise<void>;
  onToast: (msg: string) => void;
}

export function SettingsModal({
  state,
  user,
  onClose,
  onUpdateSettings,
  onUpdateProfile,
  onReset,
  onImport,
  onToast,
}: SettingsModalProps) {
  const isAdmin = user?.role === 'admin';
  const myRoommate =
    state.roommates.find((r) => r.id === user?.roommateId) ??
    state.roommates.find((r) => r.isSelf);
  const [displayName, setDisplayName] = useState(
    user?.displayName ?? myRoommate?.name ?? 'You'
  );
  const [upiId, setUpiId] = useState(myRoommate?.upiId ?? '');
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [backups, setBackups] = useState<BackupFileInfo[]>([]);
  const [backingUp, setBackingUp] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isAdmin) {
      api.listBackups().then(setBackups).catch(() => {});
    }
  }, [isAdmin]);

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

  async function handleCreateBackup() {
    setError('');
    setBackingUp(true);
    try {
      const info = await api.createBackup();
      setBackups((prev) => [info, ...prev.filter((b) => b.filename !== info.filename)]);
      onToast('Server backup created');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBackingUp(false);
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
          <label>
            Your Profile {user ? `(${user.role === 'admin' ? 'Admin' : 'Member'})` : ''}
          </label>
          <div className="form-grid">
            <input
              className="input"
              placeholder="Display Name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
            <input
              className="input"
              placeholder="UPI ID (e.g. name@okaxis)"
              value={upiId}
              onChange={(e) => setUpiId(e.target.value)}
            />
          </div>
          <button
            className="btn btn-sm"
            style={{ alignSelf: 'flex-start', marginTop: 4 }}
            onClick={async () => {
              setError('');
              if (!displayName.trim()) {
                setError('Display name is required.');
                return;
              }
              try {
                await onUpdateProfile({
                  displayName: displayName.trim(),
                  upiId: upiId.trim(),
                });
              } catch (err) {
                setError((err as Error).message);
              }
            }}
          >
            Save Profile
          </button>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Currency</label>
            <select
              className="select"
              disabled={!isAdmin}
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
            borderTop: '1px solid var(--border-hairline)',
            paddingTop: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Change Your Password
          </label>
          <div className="form-grid">
            <input
              type="password"
              className="input"
              placeholder="Current password"
              autoComplete="current-password"
              value={currentPw}
              onChange={(e) => setCurrentPw(e.target.value)}
            />
            <input
              type="password"
              className="input"
              placeholder="New password (min 4 chars)"
              autoComplete="new-password"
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

        {isAdmin && (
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
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Automated SQLite Backups (14-day rotation)
              </label>
              <button
                className="btn btn-sm"
                disabled={backingUp}
                onClick={handleCreateBackup}
              >
                <Database size={13} />{' '}
                {backingUp ? 'Backing up...' : 'Backup Now'}
              </button>
            </div>
            {backups.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {backups.slice(0, 4).map((b) => (
                  <div
                    key={b.filename}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: 12,
                      background: 'var(--surface-subtle)',
                      padding: '5px 8px',
                      borderRadius: 6,
                    }}
                  >
                    <span>
                      {b.filename} ({Math.round(b.sizeBytes / 1024)} KB)
                    </span>
                    <a
                      className="btn btn-ghost btn-sm"
                      href={`/api/backups/${encodeURIComponent(b.filename)}`}
                      download
                    >
                      <Download size={12} />
                    </a>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div
          style={{
            borderTop: '1px solid var(--border-hairline)',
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
            <Download size={14} /> JSON Backup
          </button>
          {isAdmin && (
            <>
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
                disabled={resetting}
                onClick={async () => {
                  setError('');
                  setResetting(true);
                  try {
                    await onReset('demo');
                    onClose();
                  } catch (err) {
                    setError((err as Error).message);
                  } finally {
                    setResetting(false);
                  }
                }}
              >
                <RotateCcw size={14} /> Demo
              </button>
              <button
                className="btn btn-sm btn-danger"
                disabled={resetting}
                title="Clear all expenses, budgets, recurring bills, activity & unlinked roommates"
                onClick={async () => {
                  if (!confirmClear) {
                    setConfirmClear(true);
                    return;
                  }
                  setError('');
                  setResetting(true);
                  try {
                    await onReset('empty');
                    onClose();
                  } catch (err) {
                    setError((err as Error).message);
                    setConfirmClear(false);
                  } finally {
                    setResetting(false);
                  }
                }}
              >
                <Trash2 size={14} />{' '}
                {resetting
                  ? 'Clearing...'
                  : confirmClear
                    ? 'Confirm Clear?'
                    : 'Clear'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
