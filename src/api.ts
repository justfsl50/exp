import type {
  AppSettings,
  LedgerState,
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
  createdById?: string | null;
  editedById?: string | null;
}

export interface ShareInfo {
  householdName: string;
  port: number;
  publicUrl: string | null;
  lanUrls: string[];
}

export interface AuthStatus {
  hasPassword: boolean;
  authenticated: boolean;
  householdName: string;
}

export const api = {
  authStatus: () => request<AuthStatus>('/api/auth/status'),

  authSetup: (password: string) =>
    request<{ ok: boolean }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  authLogin: (password: string) =>
    request<{ ok: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  authLogout: () =>
    request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  getState: () => request<LedgerState>('/api/state'),

  getShareInfo: () => request<ShareInfo>('/api/share-info'),

  addRoommate: (name: string) =>
    request<LedgerState>('/api/roommates', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  updateRoommate: (id: string, name: string) =>
    request<LedgerState>(`/api/roommates/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),

  deleteRoommate: (id: string) =>
    request<LedgerState>(`/api/roommates/${id}`, { method: 'DELETE' }),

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
