import type {
  CoupleProfile,
  Expense,
  ExpenseCategory,
  ExpenseSource,
  Payer,
  ReconciliationStatus,
  RecurringExpenseItem,
  ReimbursementStatus,
  SavingGoal,
  Settlement,
  SplitType,
  TripProject,
} from '../../src/types';
import { sanitizeGmailScanState } from '../../src/services/gmail-scan-history';
import {
  dedupeTrustedContacts,
  MAX_CONTACT_NAME_LENGTH,
  resolveForOthersFields,
  type ResolvedForOthersFields,
} from '../../src/services/reimbursement';
import { sanitizeSafeImageUrl } from './image-validation';
import { sanitizePlainText } from './text-and-security';

export const ALLOWED_EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Spesa',
  'Ristoranti e Bar',
  'Casa e Affitto',
  'Bollette e Utenze',
  'Trasporti',
  'Shopping',
  'Svago e Intrattenimento',
  'Salute e Benessere',
  'Viaggi',
  'Matrimonio e Obiettivi',
  'Altro',
  'Groceries',
  'Dining Out',
  'Housing',
  'Utilities',
  'Transportation',
  'Entertainment',
  'Health & Wellness',
  'Travel',
  'Wedding & Goals',
  'Other',
];

const ALLOWED_PAYERS = new Set<Payer>(['user', 'partner']);
const ALLOWED_SPLIT_TYPES = new Set<SplitType>([
  '50_50',
  '100_user',
  '100_partner',
  'custom',
  'for_others',
]);
const ALLOWED_RECURRING_SPLIT_TYPES = new Set<SplitType>([
  '50_50',
  '100_user',
  '100_partner',
  'custom',
]);
const ALLOWED_REIMBURSEMENT_STATUSES = new Set<ReimbursementStatus>([
  'pending',
  'partial',
  'reimbursed',
]);
const ALLOWED_SOURCES = new Set<ExpenseSource>([
  'gmail',
  'camera',
  'manual',
  'notification',
  'recurring',
]);
const ALLOWED_RECONCILIATION_STATUSES = new Set<ReconciliationStatus>([
  'confirmed',
  'zero_quarantine',
  'pending_recurring',
  'possible_duplicate',
]);
const ALLOWED_FREQUENCIES = new Set<RecurringExpenseItem['frequency']>([
  'monthly',
  'bimonthly',
  'yearly',
]);
const ALLOWED_IMAGE_SIZES = new Set(['1K', '2K', '4K']);
const LEGACY_USER_NAMES = new Set(['utente 1', 'legacy_user']);
const LEGACY_PARTNER_NAMES = new Set(['fidanzata']);

const BUILTIN_CATEGORY_LOWER_SET = new Set(
  ALLOWED_EXPENSE_CATEGORIES.map((category) => category.toLowerCase())
);
const NON_HIDEABLE_CATEGORIES = new Set(['Altro', 'Other']);

export function sanitizeIsoDate(value: unknown): string {
  if (typeof value === 'string') {
    const trimmed = value.trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const parsed = Date.parse(`${trimmed}T00:00:00Z`);
      if (Number.isFinite(parsed)) {
        return trimmed;
      }
    }
  }
  return new Date().toISOString().slice(0, 10);
}

function sanitizeCurrency(value: unknown, fallback = 'EUR'): string {
  if (typeof value !== 'string') return fallback;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : fallback;
}

export function sanitizeCustomCategories(
  raw: unknown,
  fallback?: string[]
): string[] | undefined {
  if (raw === undefined) return fallback;
  if (!Array.isArray(raw)) return undefined;

  const cleaned: string[] = [];
  const seenLower = new Set<string>();
  for (const entry of raw) {
    const label = sanitizePlainText(entry, 40);
    if (label.length < 2) continue;
    const lower = label.toLowerCase();
    if (BUILTIN_CATEGORY_LOWER_SET.has(lower) || seenLower.has(lower)) continue;
    seenLower.add(lower);
    cleaned.push(label);
    if (cleaned.length >= 40) break;
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

export function sanitizeTrustedContacts(
  raw: unknown,
  fallback?: string[]
): string[] | undefined {
  if (raw === undefined) return fallback;
  if (!Array.isArray(raw)) return undefined;

  const cleaned = dedupeTrustedContacts(
    raw.map((entry) => sanitizePlainText(entry, MAX_CONTACT_NAME_LENGTH))
  );
  return cleaned.length > 0 ? cleaned : undefined;
}

export function sanitizeHiddenCategories(
  raw: unknown,
  fallback?: string[]
): string[] | undefined {
  if (raw === undefined) return fallback;
  if (!Array.isArray(raw)) return undefined;

  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (
      NON_HIDEABLE_CATEGORIES.has(trimmed) ||
      !ALLOWED_EXPENSE_CATEGORIES.includes(trimmed as ExpenseCategory) ||
      seen.has(trimmed)
    ) {
      continue;
    }
    seen.add(trimmed);
    cleaned.push(trimmed);
    if (cleaned.length >= 30) break;
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

export function buildAllowedCategorySet(
  profile?: Pick<CoupleProfile, 'customCategories'>,
  goals?: Array<Pick<SavingGoal, 'title'>>
): Set<string> {
  const allowed = new Set<string>(ALLOWED_EXPENSE_CATEGORIES);
  if (Array.isArray(profile?.customCategories)) {
    for (const cat of profile.customCategories) {
      const clean = sanitizePlainText(cat, 40);
      if (clean.length >= 2) allowed.add(clean);
    }
  }
  if (Array.isArray(goals)) {
    for (const goal of goals) {
      const clean = sanitizePlainText(goal?.title, 100);
      if (clean.length >= 1) allowed.add(clean);
    }
  }
  return allowed;
}

export function sanitizeExpenseCategory(
  value: unknown,
  fallback: ExpenseCategory = 'Altro',
  allowedCategories?: Set<string>
): ExpenseCategory {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      ALLOWED_EXPENSE_CATEGORIES.includes(trimmed as ExpenseCategory) ||
      (allowedCategories && allowedCategories.has(trimmed))
    ) {
      return trimmed as ExpenseCategory;
    }
  }
  return fallback;
}

export function sanitizeExpenseRecord(
  raw: unknown,
  allowedCategories?: Set<string>
): Expense | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const amount = Number(record.amount);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000) return null;

  const id = sanitizePlainText(
    record.id,
    120,
    `exp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  );
  const splitType: SplitType = ALLOWED_SPLIT_TYPES.has(record.splitType as SplitType)
    ? (record.splitType as SplitType)
    : '50_50';
  const rawRatio = Number(record.customSplitRatio);
  const normalizedRatio =
    Number.isFinite(rawRatio) && rawRatio > 1 && rawRatio <= 100
      ? rawRatio / 100
      : rawRatio;
  const customSplitRatio =
    splitType === 'custom' &&
    Number.isFinite(normalizedRatio) &&
    normalizedRatio >= 0 &&
    normalizedRatio <= 1
      ? Math.round(normalizedRatio * 1000) / 1000
      : undefined;

  const sanitizedItems = Array.isArray(record.items)
    ? record.items
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .slice(0, 100)
        .map((item) => ({
          name: sanitizePlainText(item.name, 120, 'Articolo'),
          price: Math.max(0, Math.min(100_000, Number(item.price) || 0)),
        }))
    : undefined;

  const receiptUrl = sanitizeSafeImageUrl(record.receiptUrl);
  const sourceReference = sanitizePlainText(record.sourceReference, 200);
  const notes = sanitizePlainText(record.notes, 1000);
  const rawTax = Number(record.tax);
  const tripId = sanitizePlainText(record.tripId, 120);
  const recurringRuleId = sanitizePlainText(record.recurringRuleId, 120);
  const reconciliationStatus = ALLOWED_RECONCILIATION_STATUSES.has(
    record.reconciliationStatus as ReconciliationStatus
  )
    ? (record.reconciliationStatus as ReconciliationStatus)
    : undefined;
  const duplicateCandidateId = sanitizePlainText(record.duplicateCandidateId, 120);
  const linkedSources = Array.isArray(record.linkedSources)
    ? Array.from(
        new Set(
          record.linkedSources.filter((src): src is ExpenseSource =>
            ALLOWED_SOURCES.has(src as ExpenseSource)
          )
        )
      ).slice(0, 6)
    : undefined;
  const linkedReferences = Array.isArray(record.linkedReferences)
    ? Array.from(
        new Set(
          record.linkedReferences
            .map((ref) => sanitizePlainText(ref, 220))
            .filter(Boolean)
        )
      ).slice(0, 20)
    : undefined;

  const roundedAmount = Math.round(amount * 100) / 100;
  let forOthersFields: ResolvedForOthersFields = {};

  if (splitType === 'for_others') {
    const rawStatus = ALLOWED_REIMBURSEMENT_STATUSES.has(
      record.reimbursementStatus as ReimbursementStatus
    )
      ? (record.reimbursementStatus as ReimbursementStatus)
      : undefined;
    forOthersFields = resolveForOthersFields({
      amount: roundedAmount,
      forWhom: sanitizePlainText(record.forWhom, MAX_CONTACT_NAME_LENGTH),
      reimbursementStatus: rawStatus,
      reimbursedAmount: record.reimbursedAmount,
      reimbursedAt: sanitizeTrackingStartDate(record.reimbursedAt),
    });
  }

  return {
    id,
    title: sanitizePlainText(record.title, 160, 'Spesa'),
    amount: roundedAmount,
    currency: sanitizeCurrency(record.currency),
    date: sanitizeIsoDate(record.date),
    category: sanitizeExpenseCategory(record.category, 'Altro', allowedCategories),
    payer: ALLOWED_PAYERS.has(record.payer as Payer) ? (record.payer as Payer) : 'user',
    splitType,
    ...(customSplitRatio !== undefined ? { customSplitRatio } : {}),
    ...forOthersFields,
    source: ALLOWED_SOURCES.has(record.source as ExpenseSource)
      ? (record.source as ExpenseSource)
      : 'manual',
    ...(sourceReference ? { sourceReference } : {}),
    ...(notes ? { notes } : {}),
    ...(receiptUrl ? { receiptUrl } : {}),
    ...(sanitizedItems && sanitizedItems.length > 0 ? { items: sanitizedItems } : {}),
    ...(Number.isFinite(rawTax) && rawTax > 0 ? { tax: Math.round(rawTax * 100) / 100 } : {}),
    ...(tripId ? { tripId } : {}),
    ...(recurringRuleId ? { recurringRuleId } : {}),
    ...(reconciliationStatus ? { reconciliationStatus } : {}),
    ...(duplicateCandidateId ? { duplicateCandidateId } : {}),
    ...(linkedSources && linkedSources.length > 0 ? { linkedSources } : {}),
    ...(linkedReferences && linkedReferences.length > 0 ? { linkedReferences } : {}),
  };
}

export function sanitizeSettlementRecord(raw: unknown): Settlement | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const amount = Number(record.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) return null;

  const from: Payer = ALLOWED_PAYERS.has(record.from as Payer)
    ? (record.from as Payer)
    : 'partner';
  const to: Payer =
    ALLOWED_PAYERS.has(record.to as Payer) && record.to !== from
      ? (record.to as Payer)
      : from === 'user'
        ? 'partner'
        : 'user';

  return {
    id: sanitizePlainText(
      record.id,
      120,
      `stl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    ),
    date: sanitizeIsoDate(record.date),
    amount: Math.round(amount * 100) / 100,
    currency: sanitizeCurrency(record.currency),
    from,
    to,
    note: sanitizePlainText(record.note, 300, 'Pareggio spese'),
  };
}

export function sanitizeGoalRecord(raw: unknown): SavingGoal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const targetAmount = Number(record.targetAmount);
  if (!Number.isFinite(targetAmount) || targetAmount <= 0 || targetAmount > 50_000_000) {
    return null;
  }
  const currentAmount = Number(record.currentAmount);
  const safeCurrentAmount =
    Number.isFinite(currentAmount) && currentAmount >= 0
      ? Math.min(50_000_000, Math.round(currentAmount * 100) / 100)
      : 0;
  const imageUrl = sanitizeSafeImageUrl(record.imageUrl);
  const targetDate =
    typeof record.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(record.targetDate.trim())
      ? record.targetDate.trim()
      : undefined;
  const imageResolution =
    typeof record.imageResolution === 'string' && ALLOWED_IMAGE_SIZES.has(record.imageResolution)
      ? record.imageResolution
      : undefined;

  return {
    id: sanitizePlainText(
      record.id,
      120,
      `goal-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    ),
    title: sanitizePlainText(record.title, 160, 'Obiettivo di Coppia'),
    targetAmount: Math.round(targetAmount * 100) / 100,
    currentAmount: safeCurrentAmount,
    ...(targetDate ? { targetDate } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(imageResolution ? { imageResolution } : {}),
  };
}

function sanitizeTrackingStartDate(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return undefined;
  }
  const check = new Date(year, month - 1, day);
  if (
    check.getFullYear() !== year ||
    check.getMonth() !== month - 1 ||
    check.getDate() !== day
  ) {
    return undefined;
  }
  return trimmed;
}

export function sanitizeTripRecord(
  raw: unknown,
  allowedCategories?: Set<string>
): TripProject | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const name = sanitizePlainText(record.name, 120);
  const startDate = sanitizeTrackingStartDate(record.startDate);
  if (!name || !startDate) return null;

  const endDate = sanitizeTrackingStartDate(record.endDate);
  const rawBudget = Number(record.budget);
  const budget =
    Number.isFinite(rawBudget) && rawBudget > 0 && rawBudget <= 10_000_000
      ? Math.round(rawBudget * 100) / 100
      : undefined;
  const aiSummary = sanitizePlainText(record.aiSummary, 1500);

  return {
    id: sanitizePlainText(
      record.id,
      120,
      `trip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    ),
    name,
    startDate,
    ...(endDate && endDate >= startDate ? { endDate } : {}),
    ...(budget !== undefined ? { budget } : {}),
    defaultCategory: sanitizeExpenseCategory(
      record.defaultCategory,
      'Viaggi',
      allowedCategories
    ),
    isActive: Boolean(record.isActive),
    ...(aiSummary ? { aiSummary } : {}),
  };
}

export function sanitizeRecurringExpenseRecord(
  raw: unknown,
  allowedCategories?: Set<string>
): RecurringExpenseItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const title = sanitizePlainText(record.title, 140);
  if (!title) return null;

  const rawExpected = Number(record.expectedAmount);
  const expectedAmount =
    Number.isFinite(rawExpected) && rawExpected >= 0 && rawExpected <= 1_000_000
      ? Math.round(rawExpected * 100) / 100
      : 0;
  const rawTolerance = Number(record.amountTolerancePercent);
  const amountTolerancePercent =
    Number.isFinite(rawTolerance) && rawTolerance >= 0 && rawTolerance <= 200
      ? Math.round(rawTolerance * 10) / 10
      : undefined;

  const splitType: SplitType = ALLOWED_RECURRING_SPLIT_TYPES.has(record.splitType as SplitType)
    ? (record.splitType as SplitType)
    : '50_50';
  const rawRatio = Number(record.customSplitRatio);
  const normalizedRatio =
    Number.isFinite(rawRatio) && rawRatio > 1 && rawRatio <= 100 ? rawRatio / 100 : rawRatio;
  const customSplitRatio =
    splitType === 'custom' &&
    Number.isFinite(normalizedRatio) &&
    normalizedRatio >= 0 &&
    normalizedRatio <= 1
      ? Math.round(normalizedRatio * 1000) / 1000
      : undefined;

  const rawDay = Math.round(Number(record.dayOfMonth));
  const dayOfMonth = Number.isFinite(rawDay) ? Math.min(31, Math.max(1, rawDay)) : 1;

  const merchantAliases = Array.isArray(record.merchantAliases)
    ? Array.from(
        new Set(
          record.merchantAliases
            .map((alias) => sanitizePlainText(alias, 80))
            .filter((alias) => alias.length >= 2)
        )
      ).slice(0, 15)
    : undefined;

  const lastMatchedCycleRaw =
    typeof record.lastMatchedCycle === 'string' ? record.lastMatchedCycle.trim() : '';
  const lastMatchedCycle = /^\d{4}-\d{2}$/.test(lastMatchedCycleRaw)
    ? lastMatchedCycleRaw
    : undefined;

  return {
    id: sanitizePlainText(
      record.id,
      120,
      `rec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    ),
    title,
    ...(merchantAliases && merchantAliases.length > 0 ? { merchantAliases } : {}),
    expectedAmount,
    ...(amountTolerancePercent !== undefined ? { amountTolerancePercent } : {}),
    currency: sanitizeCurrency(record.currency),
    category: sanitizeExpenseCategory(record.category, 'Altro', allowedCategories),
    payer: ALLOWED_PAYERS.has(record.payer as Payer) ? (record.payer as Payer) : 'user',
    splitType,
    ...(customSplitRatio !== undefined ? { customSplitRatio } : {}),
    frequency: ALLOWED_FREQUENCIES.has(record.frequency as RecurringExpenseItem['frequency'])
      ? (record.frequency as RecurringExpenseItem['frequency'])
      : 'monthly',
    dayOfMonth,
    autoMatchNotifications: record.autoMatchNotifications !== false,
    active: record.active !== false,
    ...(lastMatchedCycle ? { lastMatchedCycle } : {}),
  };
}

export function sanitizeCategoryBudgets(
  raw: unknown,
  fallback?: Partial<Record<ExpenseCategory, number>>,
  allowedCategories?: Set<string>
): Partial<Record<ExpenseCategory, number>> | undefined {
  if (raw === undefined) return fallback;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const cleaned: Partial<Record<ExpenseCategory, number>> = {};
  const validKeys = allowedCategories ?? new Set<string>(ALLOWED_EXPENSE_CATEGORIES);
  for (const category of validKeys) {
    const rawValue = record[category];
    if (rawValue === undefined || rawValue === null || rawValue === '') continue;
    const numeric = Number(rawValue);
    if (Number.isFinite(numeric) && numeric >= 1 && numeric <= 1_000_000) {
      cleaned[category] = Math.round(numeric * 100) / 100;
    }
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

export function sanitizeProfileRecord(
  raw: Record<string, unknown>,
  currentProfile: CoupleProfile,
  partnerEmail: string,
  extraAllowedCategories?: Set<string>
): CoupleProfile {
  const rawUserName = sanitizePlainText(raw.userName, 100);
  const rawPartnerName = sanitizePlainText(raw.partnerName, 100);

  const userName =
    !rawUserName || LEGACY_USER_NAMES.has(rawUserName.toLowerCase())
      ? currentProfile.userName && !LEGACY_USER_NAMES.has(currentProfile.userName.toLowerCase())
        ? currentProfile.userName
        : 'Partner 1'
      : rawUserName;
  const partnerName =
    !rawPartnerName || LEGACY_PARTNER_NAMES.has(rawPartnerName.toLowerCase())
      ? currentProfile.partnerName &&
        !LEGACY_PARTNER_NAMES.has(currentProfile.partnerName.toLowerCase())
        ? currentProfile.partnerName
        : 'Partner 2'
      : rawPartnerName;

  const rawBudget = Number(raw.monthlyBudget);
  const monthlyBudget =
    Number.isFinite(rawBudget) && rawBudget > 0 && rawBudget <= 1_000_000
      ? Math.round(rawBudget * 100) / 100
      : currentProfile.monthlyBudget;
  const rawWeddingGoal = Number(raw.weddingBudgetGoal);
  const weddingBudgetGoal =
    Number.isFinite(rawWeddingGoal) && rawWeddingGoal >= 0 && rawWeddingGoal <= 10_000_000
      ? Math.round(rawWeddingGoal * 100) / 100
      : currentProfile.weddingBudgetGoal;

  const customCategories = sanitizeCustomCategories(
    raw.customCategories,
    currentProfile.customCategories
  );
  const hiddenCategories = sanitizeHiddenCategories(
    raw.hiddenCategories,
    currentProfile.hiddenCategories
  );
  const trustedContacts = sanitizeTrustedContacts(
    raw.trustedContacts,
    currentProfile.trustedContacts
  );

  const mergedAllowed = buildAllowedCategorySet({ customCategories });
  if (extraAllowedCategories) {
    for (const entry of extraAllowedCategories) {
      mergedAllowed.add(entry);
    }
  }

  const categoryBudgets = sanitizeCategoryBudgets(
    raw.categoryBudgets,
    currentProfile.categoryBudgets,
    mergedAllowed
  );

  const result: CoupleProfile = {
    ...currentProfile,
    userName,
    partnerName,
    monthlyBudget,
    currency: sanitizeCurrency(raw.currency, currentProfile.currency || 'EUR'),
    weddingBudgetGoal,
    userEmail: currentProfile.userEmail,
    partnerEmail,
    categoryBudgets,
  };

  if (raw.trackingStartDate === '' || raw.trackingStartDate === null) {
    delete result.trackingStartDate;
  } else if (raw.trackingStartDate !== undefined) {
    const validStartDate = sanitizeTrackingStartDate(raw.trackingStartDate);
    if (validStartDate) {
      result.trackingStartDate = validStartDate;
    } else if (currentProfile.trackingStartDate) {
      result.trackingStartDate = currentProfile.trackingStartDate;
    } else {
      delete result.trackingStartDate;
    }
  } else if (currentProfile.trackingStartDate) {
    result.trackingStartDate = currentProfile.trackingStartDate;
  }

  if (customCategories && customCategories.length > 0) {
    result.customCategories = customCategories;
  } else {
    delete result.customCategories;
  }

  if (hiddenCategories && hiddenCategories.length > 0) {
    result.hiddenCategories = hiddenCategories;
  } else {
    delete result.hiddenCategories;
  }

  if (trustedContacts && trustedContacts.length > 0) {
    result.trustedContacts = trustedContacts;
  } else {
    delete result.trustedContacts;
  }

  if (raw.gmailScanState !== undefined) {
    const cleanGmailState = sanitizeGmailScanState(
      raw.gmailScanState,
      currentProfile.gmailScanState
    );
    if (cleanGmailState) {
      result.gmailScanState = cleanGmailState;
    } else {
      delete result.gmailScanState;
    }
  } else if (currentProfile.gmailScanState) {
    result.gmailScanState = currentProfile.gmailScanState;
  }

  return result;
}
