import type { CoupleProfile, Expense, ReimbursementStatus } from '../types';

export const MAX_TRUSTED_CONTACTS = 40;
export const MIN_CONTACT_NAME_LENGTH = 2;
export const MAX_CONTACT_NAME_LENGTH = 60;

export interface ForOthersPersonSummary {
  name: string;
  key: string;
  openCount: number;
  totalCount: number;
  remaining: number;
  totalAdvanced: number;
}

export interface ForOthersSummary {
  totalCount: number;
  openCount: number;
  reimbursedCount: number;
  totalAdvanced: number;
  totalReimbursed: number;
  totalRemaining: number;
  byPerson: ForOthersPersonSummary[];
}

export interface ResolveForOthersInput {
  amount: number;
  forWhom?: unknown;
  reimbursementStatus?: ReimbursementStatus;
  reimbursedAmount?: unknown;
  reimbursedAt?: string;
  defaultReimbursedAt?: string;
}

export type ResolvedForOthersFields = Pick<
  Expense,
  'forWhom' | 'reimbursementStatus' | 'reimbursedAmount' | 'reimbursedAt'
>;

export interface ReimbursementDraftState {
  forWhom: string;
  reimbursementStatus: ReimbursementStatus;
  reimbursedAmountInput: string;
  reimbursedAt: string;
}

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

export function normalizeTrustedContactName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_CONTACT_NAME_LENGTH);
}

export function dedupeTrustedContacts(
  entries: Iterable<unknown>,
  maxCount = MAX_TRUSTED_CONTACTS
): string[] {
  const cleaned: string[] = [];
  const seenLower = new Set<string>();
  for (const entry of entries) {
    const label = normalizeTrustedContactName(entry);
    if (label.length < MIN_CONTACT_NAME_LENGTH) continue;
    const lower = label.toLowerCase();
    if (seenLower.has(lower)) continue;
    seenLower.add(lower);
    cleaned.push(label);
    if (cleaned.length >= maxCount) break;
  }
  return cleaned;
}

export function isForOthersExpense(expense: Pick<Expense, 'splitType'>): boolean {
  return expense.splitType === 'for_others';
}

export function filterCoupleExpenses(expenses: Expense[]): Expense[] {
  return expenses.filter((exp) => !isForOthersExpense(exp));
}

export function resolveForOthersFields(
  input: ResolveForOthersInput
): ResolvedForOthersFields {
  const roundedAmount = roundCurrency(
    Math.max(0, Number.isFinite(input.amount) ? input.amount : 0)
  );
  const cleanForWhom = normalizeTrustedContactName(input.forWhom);
  const rawReimbursed = Number(input.reimbursedAmount);
  const clampedReimbursed =
    Number.isFinite(rawReimbursed) && rawReimbursed > 0
      ? Math.min(roundedAmount, roundCurrency(rawReimbursed))
      : 0;

  if (
    input.reimbursementStatus === 'reimbursed' ||
    (roundedAmount > 0 && clampedReimbursed >= roundedAmount - 0.005)
  ) {
    const reimbursedAt = input.reimbursedAt || input.defaultReimbursedAt;
    return {
      ...(cleanForWhom ? { forWhom: cleanForWhom } : {}),
      reimbursementStatus: 'reimbursed',
      reimbursedAmount: roundedAmount,
      ...(reimbursedAt ? { reimbursedAt } : {}),
    };
  }

  if (clampedReimbursed > 0 && input.reimbursementStatus !== 'pending') {
    return {
      ...(cleanForWhom ? { forWhom: cleanForWhom } : {}),
      reimbursementStatus: 'partial',
      reimbursedAmount: clampedReimbursed,
    };
  }

  return {
    ...(cleanForWhom ? { forWhom: cleanForWhom } : {}),
    reimbursementStatus: 'pending',
  };
}

export function deriveReimbursementDraft(
  initialData?: Partial<Expense>,
  todayIso: string = new Date().toISOString().slice(0, 10)
): ReimbursementDraftState {
  if (!initialData || initialData.splitType !== 'for_others') {
    return {
      forWhom: '',
      reimbursementStatus: 'pending',
      reimbursedAmountInput: '',
      reimbursedAt: todayIso,
    };
  }

  const probe: Pick<
    Expense,
    'splitType' | 'amount' | 'reimbursementStatus' | 'reimbursedAmount'
  > = {
    splitType: 'for_others',
    amount: Number(initialData.amount || 0),
    reimbursementStatus: initialData.reimbursementStatus,
    reimbursedAmount: initialData.reimbursedAmount,
  };
  const status = getReimbursementStatus(probe) ?? 'pending';
  const existingPartial =
    status === 'partial' ? getReimbursedAmount(probe) : 0;

  return {
    forWhom: initialData.forWhom || '',
    reimbursementStatus: status,
    reimbursedAmountInput: existingPartial > 0 ? String(existingPartial) : '',
    reimbursedAt: initialData.reimbursedAt || todayIso,
  };
}

export function getReimbursementStatus(
  expense: Pick<Expense, 'splitType' | 'amount' | 'reimbursementStatus' | 'reimbursedAmount'>
): ReimbursementStatus | null {
  if (!isForOthersExpense(expense)) return null;
  const amount = Number.isFinite(expense.amount) ? Math.max(0, expense.amount) : 0;
  const reimbursedRaw = Number(expense.reimbursedAmount);
  const reimbursed = Number.isFinite(reimbursedRaw) ? Math.max(0, reimbursedRaw) : 0;

  if (expense.reimbursementStatus === 'reimbursed') return 'reimbursed';
  if (amount > 0 && reimbursed >= amount - 0.005) return 'reimbursed';
  if (reimbursed > 0) return 'partial';
  return 'pending';
}

export function getReimbursedAmount(
  expense: Pick<Expense, 'splitType' | 'amount' | 'reimbursementStatus' | 'reimbursedAmount'>
): number {
  const status = getReimbursementStatus(expense);
  if (!status) return 0;
  const amount = Number.isFinite(expense.amount) ? Math.max(0, roundCurrency(expense.amount)) : 0;
  if (status === 'reimbursed') return amount;
  if (status === 'pending') return 0;
  const raw = Number(expense.reimbursedAmount);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(amount, roundCurrency(raw));
}

export function getRemainingReimbursement(
  expense: Pick<Expense, 'splitType' | 'amount' | 'reimbursementStatus' | 'reimbursedAmount'>
): number {
  if (!isForOthersExpense(expense)) return 0;
  const amount = Number.isFinite(expense.amount) ? Math.max(0, roundCurrency(expense.amount)) : 0;
  const reimbursed = getReimbursedAmount(expense);
  return Math.max(0, roundCurrency(amount - reimbursed));
}

export function toggleExpenseReimbursed(
  expense: Expense,
  todayIso: string = new Date().toISOString().slice(0, 10)
): Expense {
  const currentStatus = getReimbursementStatus(expense);
  const {
    forWhom: _oldForWhom,
    reimbursementStatus: _oldStatus,
    reimbursedAmount: _oldAmount,
    reimbursedAt: _oldDate,
    ...baseExpense
  } = expense;

  const resolved = resolveForOthersFields({
    amount: expense.amount,
    forWhom: expense.forWhom,
    reimbursementStatus: currentStatus === 'reimbursed' ? 'pending' : 'reimbursed',
    defaultReimbursedAt: todayIso,
  });

  return {
    ...baseExpense,
    splitType: 'for_others',
    ...resolved,
  };
}

export function normalizeForWhomKey(value?: string): string {
  return normalizeTrustedContactName(value).toLowerCase();
}

export function summarizeForOthersExpenses(expenses: Expense[]): ForOthersSummary {
  let totalCount = 0;
  let openCount = 0;
  let reimbursedCount = 0;
  let totalAdvanced = 0;
  let totalReimbursed = 0;
  let totalRemaining = 0;

  const byPersonMap = new Map<string, ForOthersPersonSummary>();

  for (const exp of expenses) {
    if (!isForOthersExpense(exp)) continue;

    const amount = Number.isFinite(exp.amount) ? Math.max(0, exp.amount) : 0;
    const status = getReimbursementStatus(exp) ?? 'pending';
    const reimbursed = getReimbursedAmount(exp);
    const remaining = getRemainingReimbursement(exp);

    totalCount += 1;
    totalAdvanced += amount;
    totalReimbursed += reimbursed;
    totalRemaining += remaining;
    if (status === 'reimbursed') {
      reimbursedCount += 1;
    } else {
      openCount += 1;
    }

    const cleanName = normalizeTrustedContactName(exp.forWhom);
    const key = cleanName.toLowerCase();
    const displayName = cleanName || 'Senza destinatario';
    const existing = byPersonMap.get(key);

    if (existing) {
      existing.totalCount += 1;
      existing.totalAdvanced += amount;
      existing.remaining += remaining;
      if (status !== 'reimbursed') {
        existing.openCount += 1;
      }
    } else {
      byPersonMap.set(key, {
        name: displayName,
        key,
        openCount: status !== 'reimbursed' ? 1 : 0,
        totalCount: 1,
        remaining,
        totalAdvanced: amount,
      });
    }
  }

  const byPerson = Array.from(byPersonMap.values())
    .map((entry) => ({
      ...entry,
      remaining: roundCurrency(entry.remaining),
      totalAdvanced: roundCurrency(entry.totalAdvanced),
    }))
    .sort((a, b) => b.remaining - a.remaining || b.totalAdvanced - a.totalAdvanced);

  return {
    totalCount,
    openCount,
    reimbursedCount,
    totalAdvanced: roundCurrency(totalAdvanced),
    totalReimbursed: roundCurrency(totalReimbursed),
    totalRemaining: roundCurrency(totalRemaining),
    byPerson,
  };
}

export function buildTrustedContactsList(
  profile: Pick<CoupleProfile, 'trustedContacts'>,
  expenses: Expense[] = []
): string[] {
  const historicalContacts = expenses
    .filter(isForOthersExpense)
    .map((exp) => exp.forWhom);
  return dedupeTrustedContacts(
    [...(profile.trustedContacts ?? []), ...historicalContacts],
    MAX_TRUSTED_CONTACTS
  );
}
