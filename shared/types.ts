export type TransactionType = 'expense' | 'settlement';
export type SplitMode = 'equal' | 'exact' | 'percent' | 'shares';

export interface Roommate {
  id: string;
  name: string;
  isSelf: boolean;
  color: string;
  createdAt: string;
}

export interface SplitItem {
  roommateId: string;
  amountCents: number;
  value?: number;
}

export interface Transaction {
  id: string;
  type: TransactionType;
  title: string;
  quantity?: number;
  amountCents: number;
  category: string;
  date: string; // YYYY-MM-DD
  notes: string;
  paidById: string;
  settlementToId: string | null;
  splitMode: SplitMode | null;
  splits: SplitItem[];
  createdById?: string | null;
  editedById?: string | null;
  editedAt?: string | null;
  createdAt: string;
}

export interface Budget {
  id: string;
  category: string;
  limitCents: number;
}

export interface AppSettings {
  currency: string;
  theme: 'light' | 'dark';
  householdName: string;
  shareToken: string;
}

export interface LedgerState {
  roommates: Roommate[];
  transactions: Transaction[];
  budgets: Budget[];
  settings: AppSettings;
}

export interface RoommateBalance {
  roommateId: string;
  paidCents: number;
  shareCents: number;
  netCents: number;
}

export interface SimplifiedDebt {
  fromId: string;
  toId: string;
  amountCents: number;
}
