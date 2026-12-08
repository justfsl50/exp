import type {
  AppSettings,
  AuthUser,
  BackupFileInfo,
  InviteInfo,
  LedgerState,
  RecurringFrequency,
  SplitMode,
  TransactionType,
} from '../shared/types.ts';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      window.dispatchEvent(new CustomEvent('exp:unauthorized'));
    }
    const err = await res.json().catch(() => ({ error: 'Request failed' }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export interface SaveTransactionPayload {
  type: TransactionType;
  title: string;
  quantity?: number;
  amountCents: number;
  category: string;
  date: string;
  notes: string;
  paidById: string;
  settlementToId?: string | null;
  splitMode?: SplitMode | null;
  splitInputs?: Array<{ roommateId: string; value?: number }>;
  receiptPath?: string | null;
  createdById?: string | null;
  editedById?: string | null;
}

export interface SaveRecurringPayload {
  title: string;
  amountCents: number;
  category: string;
  paidById: string;
  splitMode: SplitMode;
  splitInputs: Array<{ roommateId: string; value?: number }>;
  frequency: RecurringFrequency;
  dayOfMonth: number;
  isVariable: boolean;
  notes: string;
}

export interface ShareInfo {
  householdName: string;
  port: number;
  publicUrl: string | null;
  lanUrls: string[];
}

export interface AuthStatus {
  hasUsers: boolean;
  hasPassword: boolean;
  hasLegacyPassword: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  selfName?: string;
  householdName: string;
}

export interface InvitePreview {
  valid: boolean;
  householdName: string;
  roommateId: string | null;
  roommateName: string | null;
  mode?: 'join' | 'reset';
  role: 'admin' | 'member';
  expiresAt: string;
}

export const api = {
  authStatus: () => request<AuthStatus>('/api/auth/status'),

  authSetup: (payload: {
    name: string;
    password: string;
  }) =>
    request<{ ok: boolean; user: AuthUser }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  upgradeAdmin: (payload: {
    currentPassword: string;
    name: string;
  }) =>
    request<{ ok: boolean; user: AuthUser }>('/api/auth/upgrade-admin', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  authLogin: (name: string, password: string) =>
    request<{ ok: boolean; user?: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ name, password }),
    }),

  authLogout: () =>
    request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  updateProfile: (patch: { displayName?: string; upiId?: string }) =>
    request<{ user: AuthUser; state: LedgerState }>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  getInvitePreview: (token: string) =>
    request<InvitePreview>(`/api/auth/invite/${encodeURIComponent(token)}`),

  acceptInvite: (payload: {
    token: string;
    name: string;
    password: string;
  }) =>
    request<{ ok: boolean; user: AuthUser }>('/api/auth/accept-invite', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listInvites: () => request<InviteInfo[]>('/api/invites'),

  createInvite: (roommateId: string | null, mode: 'join' | 'reset' = 'join') =>
    request<InviteInfo>('/api/invites', {
      method: 'POST',
      body: JSON.stringify({ roommateId, mode }),
    }),

  revokeInvite: (id: string) =>
    request<{ ok: boolean }>(`/api/invites/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getState: () => request<LedgerState>('/api/state'),

  getShareInfo: () => request<ShareInfo>('/api/share-info'),

  addRoommate: (name: string, upiId?: string, password?: string) =>
    request<LedgerState>('/api/roommates', {
      method: 'POST',
      body: JSON.stringify({ name, upiId, password }),
    }),

  updateRoommate: (
    id: string,
    patch: { name?: string; upiId?: string; password?: string; archived?: boolean }
  ) =>
    request<LedgerState>(`/api/roommates/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteRoommate: (id: string) =>
    request<LedgerState>(`/api/roommates/${id}`, { method: 'DELETE' }),

  uploadReceipt: (dataUrl: string) =>
    request<{ receiptPath: string }>('/api/receipts', {
      method: 'POST',
      body: JSON.stringify({ dataUrl }),
    }),

  addTransaction: (payload: SaveTransactionPayload) =>
    request<LedgerState>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  addTransactionsBatch: (items: SaveTransactionPayload[]) =>
    request<LedgerState>('/api/transactions/batch', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),

  updateTransaction: (id: string, payload: SaveTransactionPayload) =>
    request<LedgerState>(`/api/transactions/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteTransaction: (id: string) =>
    request<LedgerState>(`/api/transactions/${id}`, { method: 'DELETE' }),

  restoreDeletedTransaction: (activityId: string) =>
    request<LedgerState>(
      `/api/activity/${encodeURIComponent(activityId)}/restore`,
      { method: 'POST' }
    ),

  createRecurring: (payload: SaveRecurringPayload) =>
    request<LedgerState>('/api/recurring', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleRecurring: (id: string, active: boolean) =>
    request<LedgerState>(`/api/recurring/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    }),

  deleteRecurring: (id: string) =>
    request<LedgerState>(`/api/recurring/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  postRecurring: (
    id: string,
    payload?: { date?: string; amountCents?: number }
  ) =>
    request<LedgerState>(`/api/recurring/${encodeURIComponent(id)}/post`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  saveBudget: (category: string, limitCents: number) =>
    request<LedgerState>('/api/budgets', {
      method: 'POST',
      body: JSON.stringify({ category, limitCents }),
    }),

  deleteBudget: (id: string) =>
    request<LedgerState>(`/api/budgets/${id}`, { method: 'DELETE' }),

  updateSettings: (patch: Partial<AppSettings>) =>
    request<LedgerState>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  listBackups: () => request<BackupFileInfo[]>('/api/backups'),

  createBackup: () =>
    request<BackupFileInfo>('/api/backups', { method: 'POST' }),

  resetData: (mode: 'demo' | 'empty') =>
    request<LedgerState>('/api/data/reset', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),

  importData: (data: LedgerState) =>
    request<LedgerState>('/api/data/import', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};
