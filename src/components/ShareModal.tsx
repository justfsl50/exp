import { useEffect, useState } from 'react';
import { Check, Copy, Link2, Lock, Share2, Trash2, UserPlus, X } from 'lucide-react';
import { api } from '../api.ts';
import type { ShareInfo } from '../api.ts';
import type { InviteInfo, LedgerState } from '../../shared/types.ts';

interface ShareModalProps {
  state: LedgerState;
  isAdmin: boolean;
  onClose: () => void;
  onUpdateHouseholdName: (name: string) => Promise<void>;
}

export function ShareModal({
  state,
  isAdmin,
  onClose,
  onUpdateHouseholdName,
}: ShareModalProps) {
  const [shareInfo, setShareInfo] = useState<ShareInfo | null>(null);
  const [invites, setInvites] = useState<InviteInfo[]>([]);
  const [inviteTargetId, setInviteTargetId] = useState<string>('');
  const [householdName, setHouseholdName] = useState(
    state.settings.householdName
  );
  const [copiedKey, setCopiedKey] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    api.getShareInfo().then(setShareInfo).catch(() => {});
    if (isAdmin) {
      api.listInvites().then(setInvites).catch(() => {});
    }
  }, [state.settings.householdName, isAdmin]);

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

  function buildInviteUrl(token: string) {
    return `${baseOrigin}/?invite=${encodeURIComponent(token)}`;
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

  async function handleCreateInvite() {
    setError('');
    try {
      const isReset = inviteTargetId.startsWith('reset:');
      const targetId = isReset
        ? inviteTargetId.slice('reset:'.length)
        : inviteTargetId || null;
      const created = await api.createInvite(
        targetId,
        isReset ? 'reset' : 'join'
      );
      setInvites((prev) => [created, ...prev]);
      await copyText(`inv-${created.id}`, buildInviteUrl(created.token));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleRevokeInvite(id: string) {
    setError('');
    try {
      await api.revokeInvite(id);
      setInvites((prev) => prev.filter((i) => i.id !== id));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const unlinkedRoommates = state.roommates.filter(
    (r) => !r.archived && !r.linkedUsername
  );
  const linkedRoommates = state.roommates.filter(
    (r) => !r.archived && Boolean(r.linkedUsername)
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Share2 size={17} /> Share & Invites
          </h2>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {error && <div className="error-box">{error}</div>}

        {isAdmin && (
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
        )}

        <div
          style={{
            border: '1px solid var(--border-hairline)',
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
            <strong style={{ fontSize: 13 }}>App Link</strong>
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
        </div>

        {isAdmin && (
          <div
            style={{
              border: '1px solid var(--border-hairline)',
              borderRadius: 'var(--radius-sm)',
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <strong
              style={{
                fontSize: 13,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <UserPlus size={14} /> Invite Roommate Account
            </strong>
            <div style={{ display: 'flex', gap: 8 }}>
              <select
                className="select"
                value={inviteTargetId}
                onChange={(e) => setInviteTargetId(e.target.value)}
              >
                <option value="">New roommate (let them enter name)</option>
                {unlinkedRoommates.map((r) => (
                  <option key={r.id} value={r.id}>
                    Claim profile: {r.name}
                  </option>
                ))}
                {linkedRoommates.map((r) => (
                  <option key={`reset:${r.id}`} value={`reset:${r.id}`}>
                    Reset password: {r.name}
                  </option>
                ))}
              </select>
              <button
                className="btn btn-sm btn-primary"
                onClick={handleCreateInvite}
                style={{ whiteSpace: 'nowrap' }}
              >
                <Link2 size={13} /> Create & Copy
              </button>
            </div>

            {invites.filter((i) => !i.usedAt).length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {invites
                  .filter((i) => !i.usedAt)
                  .slice(0, 5)
                  .map((inv) => (
                    <div
                      key={inv.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        fontSize: 12,
                        background: 'var(--surface-subtle)',
                        padding: '6px 8px',
                        borderRadius: 6,
                      }}
                    >
                      <span>
                        {inv.mode === 'reset'
                          ? `Reset ${inv.roommateName ?? 'account'}`
                          : inv.roommateName
                            ? `For ${inv.roommateName}`
                            : 'New roommate'}{' '}
                        • expires {inv.expiresAt.slice(0, 10)}
                      </span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          className="btn btn-sm"
                          onClick={() =>
                            copyText(`inv-${inv.id}`, buildInviteUrl(inv.token))
                          }
                        >
                          {copiedKey === `inv-${inv.id}` ? (
                            <Check size={12} />
                          ) : (
                            <Copy size={12} />
                          )}
                        </button>
                        <button
                          className="btn btn-ghost btn-sm btn-danger"
                          onClick={() => handleRevokeInvite(inv.id)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </div>
        )}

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
          <span>
            Admin can set a roommate&apos;s password in Roommates or share an invite/reset link here.
          </span>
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
