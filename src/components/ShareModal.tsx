import { useEffect, useState } from 'react';
import { Check, Copy, Lock, Share2, X } from 'lucide-react';
import { api } from '../api.ts';
import type { ShareInfo } from '../api.ts';
import type { LedgerState } from '../../shared/types.ts';

interface ShareModalProps {
  state: LedgerState;
  onClose: () => void;
  onUpdateHouseholdName: (name: string) => Promise<void>;
}

export function ShareModal({
  state,
  onClose,
  onUpdateHouseholdName,
}: ShareModalProps) {
  const [shareInfo, setShareInfo] = useState<ShareInfo | null>(null);
  const [householdName, setHouseholdName] = useState(
    state.settings.householdName
  );
  const [copiedKey, setCopiedKey] = useState('');

  useEffect(() => {
    api.getShareInfo().then(setShareInfo).catch(() => {});
  }, [state.settings.householdName]);

  const browserOrigin =
    typeof window !== 'undefined' ? window.location.origin : '';
  const isLocalhost =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1');

  const baseOrigin =
    (!isLocalhost && browserOrigin) ||
    shareInfo?.lanUrls[0] ||
    shareInfo?.publicUrl ||
    browserOrigin ||
    'http://localhost:3001';

  function buildLink(memberId?: string) {
    if (!memberId) return `${baseOrigin}/`;
    const params = new URLSearchParams({ member: memberId });
    return `${baseOrigin}/?${params.toString()}`;
  }

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((c) => (c === key ? '' : c)), 1800);
    } catch {
      window.prompt('Copy link:', text);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Share2 size={17} /> Share
          </h2>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="field">
          <label>House Name</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="input"
              value={householdName}
              onChange={(e) => setHouseholdName(e.target.value)}
            />
            <button
              className="btn"
              onClick={() => onUpdateHouseholdName(householdName)}
            >
              Save
            </button>
          </div>
        </div>

        <div
          style={{
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-sm)',
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <strong style={{ fontSize: 13 }}>Roommate Link</strong>
            <button
              className="btn btn-sm btn-primary"
              onClick={() => copyText('general', buildLink())}
            >
              {copiedKey === 'general' ? (
                <>
                  <Check size={13} /> Copied
                </>
              ) : (
                <>
                  <Copy size={13} /> Copy
                </>
              )}
            </button>
          </div>
          <div
            className="muted"
            style={{
              fontSize: 12,
              wordBreak: 'break-all',
              background: 'var(--surface-subtle)',
              padding: '7px 9px',
              borderRadius: 6,
            }}
          >
            {buildLink()}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {state.roommates.map((r) => {
              const key = `rm-${r.id}`;
              return (
                <button
                  key={r.id}
                  className="btn btn-sm"
                  onClick={() => copyText(key, buildLink(r.id))}
                >
                  {copiedKey === key ? (
                    <>
                      <Check size={12} /> {r.name}
                    </>
                  ) : (
                    <>
                      <Copy size={12} /> {r.name}
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div
          style={{
            background: 'var(--surface-subtle)',
            borderRadius: 'var(--radius-sm)',
            padding: 10,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 12.5,
          }}
        >
          <Lock size={14} />
          <span>Roommates enter the house password to unlock and edit.</span>
        </div>

        <div className="modal-footer">
          <button className="btn btn-primary btn-sm" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
