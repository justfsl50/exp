import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  CalendarClock,
  History,
  LayoutGrid,
  List,
  Lock,
  Moon,
  Plus,
  Settings,
  Share2,
  Sun,
  Users,
  Wallet,
} from 'lucide-react';
import { api } from './api.ts';
import type {
  AuthStatus,
  InvitePreview,
  SaveTransactionPayload,
} from './api.ts';
import { OverviewView } from './components/OverviewView.tsx';
import { TransactionsView } from './components/TransactionsView.tsx';
import { RecurringView } from './components/RecurringView.tsx';
import { RoommatesView } from './components/RoommatesView.tsx';
import { BudgetsView } from './components/BudgetsView.tsx';
import { AnalyticsView } from './components/AnalyticsView.tsx';
import { ActivityView } from './components/ActivityView.tsx';
import { TransactionModal } from './components/TransactionModal.tsx';
import type { TransactionDraft } from './components/TransactionModal.tsx';
import { SettingsModal } from './components/SettingsModal.tsx';
import { ShareModal } from './components/ShareModal.tsx';
import { UpiQrModal } from './components/UpiQrModal.tsx';
import { getSelfRoommateId } from '../shared/finance.ts';
import type { LedgerState, Roommate, Transaction } from '../shared/types.ts';

type TabKey =
  | 'overview'
  | 'transactions'
  | 'recurring'
  | 'roommates'
  | 'budgets'
  | 'analytics'
  | 'activity';

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: typeof LayoutGrid }> =
  [
    { key: 'overview', label: 'Overview', icon: LayoutGrid },
    { key: 'transactions', label: 'Transactions', icon: List },
    { key: 'recurring', label: 'Recurring', icon: CalendarClock },
    { key: 'roommates', label: 'Roommates', icon: Users },
    { key: 'budgets', label: 'Budgets', icon: Wallet },
    { key: 'analytics', label: 'Analytics', icon: BarChart3 },
    { key: 'activity', label: 'Activity', icon: History },
  ];

function readInviteToken(): string | null {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('invite');
  return token ? token.trim() : null;
}

export function App() {
  const [inviteToken, setInviteToken] = useState<string | null>(readInviteToken);
  const [invitePreview, setInvitePreview] = useState<InvitePreview | null>(null);
  const [inviteError, setInviteError] = useState('');

  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [usernameInput, setUsernameInput] = useState('');
  const [displayNameInput, setDisplayNameInput] = useState('');
  const [pwInput, setPwInput] = useState('');
  const [newPwInput, setNewPwInput] = useState('');
  const [authError, setAuthError] = useState('');

  const [state, setState] = useState<LedgerState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<TabKey>('overview');

  const [txModalOpen, setTxModalOpen] = useState(false);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [txDraft, setTxDraft] = useState<TransactionDraft | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [upiTarget, setUpiTarget] = useState<{
    from: Roommate;
    to: Roommate;
    amountCents: number;
  } | null>(null);
  const [toast, setToast] = useState('');

  const refreshState = useCallback(async () => {
    const data = await api.getState();
    setState(data);
    return data;
  }, []);

  const loadApp = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const status = await api.authStatus();
      setAuth(status);
      if (status.hasLegacyPassword && status.selfName) {
        setDisplayNameInput((prev) => prev || status.selfName || '');
      }
      if (status.authenticated) {
        const data = await api.getState();
        setState(data);
      }
    } catch (err) {
      setLoadError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadApp();
  }, [loadApp]);

  useEffect(() => {
    if (!inviteToken) return;
    api
      .getInvitePreview(inviteToken)
      .then((preview) => {
        setInvitePreview(preview);
        if (preview.roommateName) {
          setDisplayNameInput((prev) => prev || preview.roommateName || '');
        }
      })
      .catch((err) => setInviteError((err as Error).message));
  }, [inviteToken]);

  useEffect(() => {
    if (!auth?.authenticated) return;
    const es = new EventSource('/api/events');
    es.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'state_updated') {
          refreshState().catch(() => {});
        }
      } catch {
        // ignore parse issues
      }
    };
    return () => es.close();
  }, [auth?.authenticated, refreshState]);

  useEffect(() => {
    if (!state) return;
    document.documentElement.setAttribute('data-theme', state.settings.theme);
  }, [state]);

  const activeMemberId =
    auth?.user?.roommateId ||
    getSelfRoommateId(state?.roommates ?? []) ||
    '';
  const isAdmin = auth?.user?.role === 'admin';

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT');
      if (
        isInput ||
        !auth?.authenticated ||
        txModalOpen ||
        settingsOpen ||
        shareOpen ||
        upiTarget
      ) {
        return;
      }
      if (e.key.toLowerCase() === 'n' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        openNewTxModal();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast((curr) => (curr === msg ? '' : curr)), 2200);
  }

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    try {
      if (inviteToken && invitePreview?.valid) {
        await api.acceptInvite({
          token: inviteToken,
          username: usernameInput,
          displayName: displayNameInput,
          password: pwInput,
        });
        window.history.replaceState({}, '', '/');
        setInviteToken(null);
        setInvitePreview(null);
      } else if (!auth?.hasUsers && auth?.hasLegacyPassword) {
        await api.upgradeAdmin({
          currentPassword: pwInput,
          username: usernameInput,
          displayName: displayNameInput || auth.selfName || 'Admin',
          newPassword: newPwInput || undefined,
        });
      } else if (!auth?.hasUsers && !auth?.hasLegacyPassword) {
        await api.authSetup({
          username: usernameInput || 'admin',
          displayName: displayNameInput || 'You',
          password: pwInput,
        });
      } else {
        await api.authLogin(usernameInput, pwInput);
      }
      setPwInput('');
      setNewPwInput('');
      await loadApp();
    } catch (err) {
      setAuthError((err as Error).message);
    }
  }

  async function handleLogout() {
    await api.authLogout();
    setState(null);
    await loadApp();
  }

  function openNewTxModal(draft?: TransactionDraft) {
    setEditingTx(null);
    setTxDraft(
      draft ?? {
        type: 'expense',
        paidById: activeMemberId || undefined,
      }
    );
    setTxModalOpen(true);
  }

  function openEditTxModal(tx: Transaction) {
    setEditingTx(tx);
    setTxDraft(null);
    setTxModalOpen(true);
  }

  function openQuickSettle(fromId: string, toId: string, amountCents: number) {
    const fromName =
      state?.roommates.find((r) => r.id === fromId)?.name ?? 'Roommate';
    const toName =
      state?.roommates.find((r) => r.id === toId)?.name ?? 'Roommate';
    openNewTxModal({
      type: 'settlement',
      paidById: fromId,
      settlementToId: toId,
      amountCents,
      title: `${fromName} → ${toName}`,
    });
  }

  async function handleSaveTransaction(
    payload: SaveTransactionPayload,
    existingId?: string
  ) {
    const next = existingId
      ? await api.updateTransaction(existingId, payload)
      : await api.addTransaction(payload);
    setState(next);
    showToast(existingId ? 'Updated' : 'Added');
  }

  async function handleSaveBatch(items: SaveTransactionPayload[]) {
    const next = await api.addTransactionsBatch(items);
    setState(next);
    showToast(`Added ${items.length} expenses`);
  }

  async function handleDeleteTransaction(id: string) {
    const next = await api.deleteTransaction(id);
    setState(next);
    showToast('Deleted (undo available in Activity)');
  }

  if (loading) {
    return (
      <div className="empty-state" style={{ marginTop: 80 }}>
        Loading exp...
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="empty-state" style={{ marginTop: 80 }}>
        <div className="error-box" style={{ display: 'inline-block' }}>
          {loadError}
        </div>
      </div>
    );
  }

  if (!auth?.authenticated) {
    const isInvite = Boolean(inviteToken);
    const isUpgrade = !isInvite && !auth?.hasUsers && auth?.hasLegacyPassword;
    const isFreshSetup =
      !isInvite && !auth?.hasUsers && !auth?.hasLegacyPassword;

    return (
      <div className="modal-backdrop">
        <form
          className="modal"
          style={{ maxWidth: 400 }}
          onSubmit={handleAuthSubmit}
        >
          <div className="modal-header">
            <h2 style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              <span
                className="brand-mark"
                style={{ width: 26, height: 26, fontSize: 13 }}
              >
                E
              </span>
              {auth?.householdName || 'exp'}
            </h2>
            <Lock size={16} className="muted" />
          </div>

          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            {isInvite
              ? invitePreview
                ? `Join ${invitePreview.householdName}${invitePreview.roommateName ? ` as ${invitePreview.roommateName}` : ''}.`
                : 'Checking invite link...'
              : isUpgrade
                ? 'Upgrade your house to individual accounts. Verify your current house password and pick a username.'
                : isFreshSetup
                  ? 'Create the household admin account.'
                  : 'Sign in with your account.'}
          </p>

          {(authError || inviteError) && (
            <div className="error-box">{authError || inviteError}</div>
          )}

          {(isInvite || isUpgrade || isFreshSetup) && (
            <input
              className="input"
              placeholder="Display Name (e.g. Faisal)"
              value={displayNameInput}
              onChange={(e) => setDisplayNameInput(e.target.value)}
            />
          )}

          <input
            className="input"
            placeholder="Username (e.g. faisal)"
            autoComplete="username"
            value={usernameInput}
            onChange={(e) => setUsernameInput(e.target.value)}
            autoFocus={!isInvite}
          />

          <input
            type="password"
            className="input"
            placeholder={
              isUpgrade ? 'Current house password' : 'Password (min 4 chars)'
            }
            autoComplete={isUpgrade || !auth?.hasUsers ? 'new-password' : 'current-password'}
            value={pwInput}
            onChange={(e) => setPwInput(e.target.value)}
          />

          {isUpgrade && (
            <input
              type="password"
              className="input"
              placeholder="New personal password (optional — leave blank to keep)"
              autoComplete="new-password"
              value={newPwInput}
              onChange={(e) => setNewPwInput(e.target.value)}
            />
          )}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={isInvite && !invitePreview?.valid}
          >
            {isInvite
              ? 'Join & Enter'
              : isUpgrade
                ? 'Upgrade & Sign In'
                : isFreshSetup
                  ? 'Create Admin & Enter'
                  : 'Sign In'}
          </button>

          {isInvite && inviteError && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                window.history.replaceState({}, '', '/');
                setInviteToken(null);
                setInviteError('');
              }}
            >
              Back to Sign In
            </button>
          )}
        </form>
      </div>
    );
  }

  if (!state) return null;

  const activeMember = state.roommates.find((r) => r.id === activeMemberId);
  const activeTitle =
    NAV_ITEMS.find((n) => n.key === tab)?.label ?? 'Overview';

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div>
          <div className="brand">
            <div className="brand-mark">E</div>
            <div>
              <div className="brand-name">{state.settings.householdName}</div>
              <div className="brand-sub">exp</div>
            </div>
          </div>

          <nav className="nav-list">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  className={`nav-btn ${tab === item.key ? 'active' : ''}`}
                  onClick={() => setTab(item.key)}
                >
                  <Icon size={16} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="sidebar-footer">
          <button className="nav-btn" onClick={() => setShareOpen(true)}>
            <Share2 size={16} />
            <span>Share</span>
          </button>
          <button
            className="nav-btn"
            onClick={async () => {
              const nextTheme =
                state.settings.theme === 'light' ? 'dark' : 'light';
              setState(await api.updateSettings({ theme: nextTheme }));
            }}
          >
            {state.settings.theme === 'light' ? (
              <Moon size={16} />
            ) : (
              <Sun size={16} />
            )}
            <span>
              {state.settings.theme === 'light' ? 'Dark' : 'Light'}
            </span>
          </button>
          <button className="nav-btn" onClick={() => setSettingsOpen(true)}>
            <Settings size={16} />
            <span>Settings</span>
          </button>
          <button
            className="nav-btn"
            onClick={handleLogout}
            title="Sign out"
          >
            <Lock size={16} />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <h1 className="page-title">{activeTitle}</h1>
            <span className="pill pill-positive">Live</span>
          </div>

          <div className="topbar-actions">
            <div
              className="active-user-pill"
              title={
                auth.user
                  ? `Signed in as @${auth.user.username} (${auth.user.role})`
                  : 'Signed in'
              }
            >
              <span
                className="avatar"
                style={{
                  width: 22,
                  height: 22,
                  fontSize: 11,
                  background: activeMember?.color ?? '#0f172a',
                }}
              >
                {(auth.user?.displayName ?? activeMember?.name ?? 'Y')
                  .slice(0, 1)
                  .toUpperCase()}
              </span>
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                {auth.user?.displayName ?? activeMember?.name ?? 'User'}
              </span>
              {isAdmin && (
                <span className="pill" style={{ fontSize: 10.5, padding: '1px 6px' }}>
                  Admin
                </span>
              )}
            </div>

            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setShareOpen(true)}
              title="Share & Invites"
            >
              <Share2 size={16} />
            </button>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setSettingsOpen(true)}
              title="Settings"
            >
              <Settings size={16} />
            </button>

            <button
              className="btn btn-primary"
              onClick={() => openNewTxModal()}
              title="Shortcut: N"
            >
              <Plus size={15} /> Add
            </button>
          </div>
        </header>

        <main className="content">
          {tab === 'overview' && (
            <OverviewView
              state={state}
              activeMemberId={activeMemberId}
              onAddNew={() => openNewTxModal()}
              onEditTx={openEditTxModal}
              onQuickSettle={openQuickSettle}
              onPayUpi={(from, to, amountCents) =>
                setUpiTarget({ from, to, amountCents })
              }
              onPostRecurring={async (id) => {
                setState(await api.postRecurring(id));
                showToast('Recurring bill posted');
              }}
              onNavigate={(nextTab) => setTab(nextTab)}
            />
          )}

          {tab === 'transactions' && (
            <TransactionsView
              state={state}
              activeMemberId={activeMemberId}
              onSaveTx={handleSaveTransaction}
              onEdit={openEditTxModal}
              onDelete={handleDeleteTransaction}
            />
          )}

          {tab === 'recurring' && (
            <RecurringView
              state={state}
              defaultMemberId={activeMemberId}
              onCreate={async (payload) => {
                setState(await api.createRecurring(payload));
                showToast('Recurring bill saved');
              }}
              onToggle={async (id, active) => {
                setState(await api.toggleRecurring(id, active));
                showToast(active ? 'Resumed' : 'Paused');
              }}
              onDelete={async (id) => {
                setState(await api.deleteRecurring(id));
                showToast('Deleted');
              }}
              onPost={async (id, payload) => {
                setState(await api.postRecurring(id, payload));
                showToast('Posted to transactions');
              }}
            />
          )}

          {tab === 'roommates' && (
            <RoommatesView
              state={state}
              activeMemberId={activeMemberId}
              isAdmin={isAdmin}
              onAddRoommate={async (name, upiId) => {
                setState(await api.addRoommate(name, upiId));
                showToast('Added');
              }}
              onUpdateRoommate={async (id, patch) => {
                setState(await api.updateRoommate(id, patch));
                showToast('Updated');
              }}
              onDeleteRoommate={async (id) => {
                setState(await api.deleteRoommate(id));
                showToast('Removed');
              }}
              onSettleUp={openQuickSettle}
              onPayUpi={(from, to, amountCents) =>
                setUpiTarget({ from, to, amountCents })
              }
              onAddSharedExpense={() =>
                openNewTxModal({
                  type: 'expense',
                  paidById: activeMemberId,
                })
              }
              onEditTx={openEditTxModal}
              onOpenShare={() => setShareOpen(true)}
            />
          )}

          {tab === 'budgets' && (
            <BudgetsView
              state={state}
              onSaveBudget={async (category, limitCents) => {
                setState(await api.saveBudget(category, limitCents));
                showToast('Saved');
              }}
              onDeleteBudget={async (id) => {
                setState(await api.deleteBudget(id));
                showToast('Removed');
              }}
            />
          )}

          {tab === 'analytics' && <AnalyticsView state={state} />}

          {tab === 'activity' && (
            <ActivityView
              entries={state.activityLog}
              onRestoreDeleted={async (activityId) => {
                setState(await api.restoreDeletedTransaction(activityId));
                showToast('Transaction restored');
              }}
            />
          )}
        </main>
      </div>

      <nav className="mobile-nav">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.key}
              className={tab === item.key ? 'active' : ''}
              onClick={() => setTab(item.key)}
            >
              <Icon size={17} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {txModalOpen && (
        <TransactionModal
          roommates={state.roommates}
          currency={state.settings.currency}
          editingTx={editingTx}
          initialDraft={txDraft}
          defaultMemberId={activeMemberId}
          onClose={() => setTxModalOpen(false)}
          onSave={handleSaveTransaction}
          onSaveBatch={handleSaveBatch}
          onDelete={handleDeleteTransaction}
        />
      )}

      {upiTarget && (
        <UpiQrModal
          from={upiTarget.from}
          to={upiTarget.to}
          amountCents={upiTarget.amountCents}
          currency={state.settings.currency}
          householdName={state.settings.householdName}
          onClose={() => setUpiTarget(null)}
          onMarkSettled={() =>
            openQuickSettle(
              upiTarget.from.id,
              upiTarget.to.id,
              upiTarget.amountCents
            )
          }
        />
      )}

      {settingsOpen && (
        <SettingsModal
          state={state}
          user={auth.user}
          onClose={() => setSettingsOpen(false)}
          onUpdateSettings={async (patch) => {
            setState(await api.updateSettings(patch));
            showToast('Saved');
          }}
          onUpdateProfile={async (patch) => {
            const res = await api.updateProfile(patch);
            setAuth((curr) => (curr ? { ...curr, user: res.user } : curr));
            setState(res.state);
            showToast('Profile saved');
          }}
          onReset={async (mode) => {
            setState(await api.resetData(mode));
            showToast(mode === 'demo' ? 'Demo loaded' : 'Cleared');
          }}
          onImport={async (data) => {
            setState(await api.importData(data));
            showToast('Restored');
          }}
          onToast={showToast}
        />
      )}

      {shareOpen && (
        <ShareModal
          state={state}
          isAdmin={isAdmin}
          onClose={() => setShareOpen(false)}
          onUpdateHouseholdName={async (name) => {
            setState(await api.updateSettings({ householdName: name }));
            showToast('Saved');
          }}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

export default App;
