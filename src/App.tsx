import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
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
import type { AuthStatus, SaveTransactionPayload } from './api.ts';
import { OverviewView } from './components/OverviewView.tsx';
import { TransactionsView } from './components/TransactionsView.tsx';
import { RoommatesView } from './components/RoommatesView.tsx';
import { BudgetsView } from './components/BudgetsView.tsx';
import { AnalyticsView } from './components/AnalyticsView.tsx';
import { TransactionModal } from './components/TransactionModal.tsx';
import type { TransactionDraft } from './components/TransactionModal.tsx';
import { SettingsModal } from './components/SettingsModal.tsx';
import { ShareModal } from './components/ShareModal.tsx';
import { getSelfRoommateId } from '../shared/finance.ts';
import type { LedgerState, Transaction } from '../shared/types.ts';

type TabKey =
  | 'overview'
  | 'transactions'
  | 'roommates'
  | 'budgets'
  | 'analytics';

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: typeof LayoutGrid }> =
  [
    { key: 'overview', label: 'Overview', icon: LayoutGrid },
    { key: 'transactions', label: 'Transactions', icon: List },
    { key: 'roommates', label: 'Roommates', icon: Users },
    { key: 'budgets', label: 'Budgets', icon: Wallet },
    { key: 'analytics', label: 'Analytics', icon: BarChart3 },
  ];

function readUrlMember() {
  const params = new URLSearchParams(window.location.search);
  const member = params.get('member');
  return member ? member.trim() : null;
}

export function App() {
  const [urlMemberId] = useState(readUrlMember);

  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [pwInput, setPwInput] = useState('');
  const [authError, setAuthError] = useState('');

  const [state, setState] = useState<LedgerState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<TabKey>('overview');
  const [activeMemberId, setActiveMemberId] = useState<string>(() => {
    if (urlMemberId) return urlMemberId;
    return localStorage.getItem('exp_active_member') ?? '';
  });

  const [txModalOpen, setTxModalOpen] = useState(false);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [txDraft, setTxDraft] = useState<TransactionDraft | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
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
      if (status.authenticated) {
        const data = await api.getState();
        setState(data);
        setActiveMemberId((curr) => {
          const validCurr = data.roommates.some((r) => r.id === curr);
          const nextId = validCurr
            ? curr
            : getSelfRoommateId(data.roommates) || '';
          if (urlMemberId && validCurr) {
            localStorage.setItem('exp_active_member', nextId);
          }
          return nextId;
        });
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
        shareOpen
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

  function selectMember(id: string) {
    setActiveMemberId(id);
    localStorage.setItem('exp_active_member', id);
  }

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    try {
      if (auth?.hasPassword) {
        await api.authLogin(pwInput);
      } else {
        await api.authSetup(pwInput);
      }
      setPwInput('');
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
    const actorId = activeMemberId || getSelfRoommateId(state?.roommates ?? []);
    const enriched: SaveTransactionPayload = {
      ...payload,
      createdById: payload.createdById ?? actorId,
      editedById: existingId ? (payload.editedById ?? actorId) : undefined,
    };
    const next = existingId
      ? await api.updateTransaction(existingId, enriched)
      : await api.addTransaction(enriched);
    setState(next);
    showToast(existingId ? 'Updated' : 'Added');
  }

  async function handleSaveBatch(items: SaveTransactionPayload[]) {
    const actorId = activeMemberId || getSelfRoommateId(state?.roommates ?? []);
    const enriched = items.map((item) => ({
      ...item,
      createdById: item.createdById ?? actorId,
    }));
    const next = await api.addTransactionsBatch(enriched);
    setState(next);
    showToast(`Added ${items.length} expenses`);
  }

  async function handleDeleteTransaction(id: string) {
    const next = await api.deleteTransaction(id);
    setState(next);
    showToast('Deleted');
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
    return (
      <div className="modal-backdrop">
        <form
          className="modal"
          style={{ maxWidth: 370 }}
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
            {auth?.hasPassword
              ? 'Enter house password to unlock.'
              : 'Set a house password (min 4 chars).'}
          </p>
          {authError && <div className="error-box">{authError}</div>}
          <input
            type="password"
            className="input"
            placeholder="Password"
            value={pwInput}
            onChange={(e) => setPwInput(e.target.value)}
            autoFocus
          />
          <button type="submit" className="btn btn-primary">
            {auth?.hasPassword ? 'Unlock' : 'Set Password & Enter'}
          </button>
        </form>
      </div>
    );
  }

  if (!state) return null;

  const resolvedMemberId =
    activeMemberId || getSelfRoommateId(state.roommates) || '';
  const activeMember = state.roommates.find((r) => r.id === resolvedMemberId);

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
            title="Sign out and require house password"
          >
            <Lock size={16} />
            <span>Lock</span>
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
              title="Currently active roommate (used for Paid By & Edited By)"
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
                {(activeMember?.name ?? 'Y').slice(0, 1).toUpperCase()}
              </span>
              <span className="active-user-label">Active:</span>
              <select
                className="active-user-select"
                value={resolvedMemberId}
                onChange={(e) => selectMember(e.target.value)}
                aria-label="Active roommate"
              >
                {state.roommates.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>

            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setShareOpen(true)}
              title="Share"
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
              activeMemberId={resolvedMemberId}
              onAddNew={() => openNewTxModal()}
              onEditTx={openEditTxModal}
              onQuickSettle={openQuickSettle}
              onNavigate={(nextTab) => setTab(nextTab)}
            />
          )}

          {tab === 'transactions' && (
            <TransactionsView
              state={state}
              activeMemberId={resolvedMemberId}
              onSaveTx={handleSaveTransaction}
              onEdit={openEditTxModal}
              onDelete={handleDeleteTransaction}
            />
          )}

          {tab === 'roommates' && (
            <RoommatesView
              state={state}
              activeMemberId={resolvedMemberId}
              onAddRoommate={async (name) => {
                setState(await api.addRoommate(name));
                showToast('Added');
              }}
              onDeleteRoommate={async (id) => {
                setState(await api.deleteRoommate(id));
                showToast('Removed');
              }}
              onSettleUp={openQuickSettle}
              onAddSharedExpense={() =>
                openNewTxModal({
                  type: 'expense',
                  paidById: resolvedMemberId,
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
          defaultMemberId={resolvedMemberId}
          onClose={() => setTxModalOpen(false)}
          onSave={handleSaveTransaction}
          onSaveBatch={handleSaveBatch}
          onDelete={handleDeleteTransaction}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          state={state}
          onClose={() => setSettingsOpen(false)}
          onUpdateSettings={async (patch) => {
            setState(await api.updateSettings(patch));
            showToast('Saved');
          }}
          onUpdateSelfName={async (id, name) => {
            setState(await api.updateRoommate(id, name));
            showToast('Saved');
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
