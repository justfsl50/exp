export type TransactionType = 'expense' | 'settlement';
export type SplitMode = 'equal' | 'exact' | 'percent' | 'shares';
export type UserRole = 'admin' | 'member';
export type RecurringFrequency = 'monthly' | 'weekly';

export interface Roommate {
  id: string;
  name: string;
  isSelf: boolean;
  color: string;
  upiId?: string;
  archived?: boolean;
  linkedUsername?: string | null;
  createdAt: string;
}

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  roommateId: string | null;
}

export interface InviteInfo {
  id: string;
  token: string;
  roommateId: string | null;
  roommateName: string | null;
  mode?: 'join' | 'reset';
  role: UserRole;
  expiresAt: string;
  usedAt: string | null;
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
  receiptPath?: string | null;
  createdById?: string | null;
  editedById?: string | null;
  editedAt?: string | null;
  createdAt: string;
}

export interface RecurringBill {
  id: string;
  title: string;
  amountCents: number;
  category: string;
  paidById: string;
  splitMode: SplitMode;
  splits: SplitItem[];
  frequency: RecurringFrequency;
  dayOfMonth: number;
  isVariable: boolean;
  lastPostedPeriod: string | null;
  active: boolean;
  notes: string;
  createdById: string | null;
  createdAt: string;
}

export interface ActivityEntry {
  id: string;
  actorUserId: string | null;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface BackupFileInfo {
  filename: string;
  sizeBytes: number;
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
  recurringBills: RecurringBill[];
  activityLog: ActivityEntry[];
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
