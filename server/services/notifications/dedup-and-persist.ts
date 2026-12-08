import { createHash } from 'crypto';
import type { Expense, Payer } from '../../../src/types';
import {
  applyMatchedCyclesToRecurring,
  computeExpenseMatchScore,
  daysBetweenIsoDates,
  isDateInsideTrip,
  isWeakOrGenericMerchant,
  matchesRecurringRule,
  mergeReconciledExpenses,
  normalizeMerchantKey,
  reconcileIncomingExpenses,
} from '../../../src/services/reconciliation';
import { insertExpenseRecord, readDatabase, writeDatabase } from '../../database';
import {
  parseNotificationHeuristically,
  sanitizeExpenseRecord,
  sanitizePlainText,
} from '../../utils/security';
import {
  ACCOUNTING_OR_REPOST_NOTIFICATION_PATTERN,
  type IngestNotificationResult,
  MAX_NOTIFICATION_IDEMPOTENCY_CACHE_ENTRIES,
  NOTIFICATION_IDEMPOTENCY_TTL_MS,
  NOTIFICATION_SEMANTIC_DEDUP_WINDOW_MS,
  NOTIFICATION_SMALL_REPEAT_AMOUNT_THRESHOLD,
} from './types';

const inFlightNotificationIngests = new Map<string, Promise<IngestNotificationResult>>();
const completedNotificationIngests = new Map<
  string,
  { expiresAt: number; result: IngestNotificationResult }
>();
const persistQueueByPayer = new Map<Payer, Promise<void>>();

async function withNotificationPersistLock<T>(payer: Payer, action: () => Promise<T> | T): Promise<T> {
  const prev = persistQueueByPayer.get(payer) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  persistQueueByPayer.set(payer, chained);
  await prev;
  try {
    return await action();
  } finally {
    release();
    if (persistQueueByPayer.get(payer) === chained) {
      persistQueueByPayer.delete(payer);
    }
  }
}

export function resetNotificationIdempotencyCacheForTests(): void {
  inFlightNotificationIngests.clear();
  completedNotificationIngests.clear();
}

export function getCachedCompletedNotificationIngest(
  cacheKey: string,
  nowMs: number
): IngestNotificationResult | null {
  const cachedEntry = completedNotificationIngests.get(cacheKey);
  if (!cachedEntry) return null;
  if (cachedEntry.expiresAt > nowMs) {
    return cachedEntry.result;
  }
  completedNotificationIngests.delete(cacheKey);
  return null;
}

export function setCachedCompletedNotificationIngest(
  cacheKey: string,
  result: IngestNotificationResult,
  nowMs: number
): void {
  pruneExpiredNotificationIdempotencyEntries(nowMs);
  completedNotificationIngests.set(cacheKey, {
    expiresAt: nowMs + NOTIFICATION_IDEMPOTENCY_TTL_MS,
    result,
  });
}

export function getInFlightNotificationIngest(
  cacheKey: string
): Promise<IngestNotificationResult> | undefined {
  return inFlightNotificationIngests.get(cacheKey);
}

export function setInFlightNotificationIngest(
  cacheKey: string,
  promise: Promise<IngestNotificationResult>
): void {
  inFlightNotificationIngests.set(cacheKey, promise);
}

export function deleteInFlightNotificationIngest(cacheKey: string): void {
  inFlightNotificationIngests.delete(cacheKey);
}

function pruneExpiredNotificationIdempotencyEntries(nowMs: number): void {
  for (const [key, entry] of completedNotificationIngests.entries()) {
    if (entry.expiresAt <= nowMs) {
      completedNotificationIngests.delete(key);
    }
  }
  while (completedNotificationIngests.size >= MAX_NOTIFICATION_IDEMPOTENCY_CACHE_ENTRIES) {
    const oldestKey = completedNotificationIngests.keys().next().value;
    if (!oldestKey) break;
    completedNotificationIngests.delete(oldestKey);
  }
}

export function normalizeNotificationDedupSegment(value: string): string {
  return sanitizePlainText(value, 8_000)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeNotificationDedupHash(params: {
  payer: Payer;
  appName: string;
  notificationText: string;
  eventId?: string;
}): string {
  const normalizedApp = normalizeNotificationDedupSegment(params.appName || 'App Bancaria / SMS');
  const normalizedText = normalizeNotificationDedupSegment(params.notificationText);
  const cleanEventId = params.eventId
    ? normalizeNotificationDedupSegment(params.eventId)
    : '';
  const payload = cleanEventId
    ? `${params.payer}|${normalizedApp}|${normalizedText}|evt:${cleanEventId}`
    : `${params.payer}|${normalizedApp}|${normalizedText}`;
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

export function buildNotificationSourceReference(params: {
  payer: Payer;
  appName: string;
  notificationText: string;
  eventId?: string;
  nowMs?: number;
}): string {
  const cleanEventId = params.eventId ? sanitizePlainText(params.eventId, 120) : '';
  if (cleanEventId) {
    return `notif:evt:${cleanEventId}`;
  }
  const hash16 = computeNotificationDedupHash(params).slice(0, 16);
  const bucket5min = Math.floor((params.nowMs ?? Date.now()) / NOTIFICATION_IDEMPOTENCY_TTL_MS);
  return `notif:${hash16}:${bucket5min}`;
}

function extractNotificationIngestionTimestampMs(expense: Pick<Expense, 'id'>): number | null {
  const match = /^exp-notif-(\d{12,14})\b/.exec(expense.id || '');
  if (!match) return null;
  const ts = Number(match[1]);
  return Number.isFinite(ts) && ts > 0 ? ts : null;
}

type NotificationDuplicateDecision =
  | { kind: 'merge'; index: number }
  | { kind: 'flag_possible_duplicate'; candidateId: string }
  | { kind: 'none' };

function findNotificationDuplicateAction(
  existingList: Expense[],
  incoming: Expense,
  nowMs: number,
  safeAppName: string,
  originalText: string,
  recurringExpenses?: ReturnType<typeof readDatabase>['recurringExpenses']
): NotificationDuplicateDecision {
  const incomingMerchantKey = normalizeMerchantKey(incoming.title);
  const incomingWeak = isWeakOrGenericMerchant(incoming.title, safeAppName);
  const incomingHashPrefix =
    incoming.sourceReference && /^notif:[a-f0-9]{16}:\d+$/.test(incoming.sourceReference)
      ? incoming.sourceReference.slice(0, 'notif:'.length + 16 + 1)
      : null;
  const isAccountingOrRepostSignal = ACCOUNTING_OR_REPOST_NOTIFICATION_PATTERN.test(originalText);

  let possibleDuplicateCandidateId: string | null = null;
  let possibleDuplicateCandidateIsConfirmed = false;

  for (let i = 0; i < existingList.length; i += 1) {
    const existing = existingList[i]!;
    if (
      existing.reconciliationStatus === 'zero_quarantine' ||
      existing.reconciliationStatus === 'pending_recurring'
    ) {
      continue;
    }

    const existingTs = extractNotificationIngestionTimestampMs(existing);
    const deltaDays = daysBetweenIsoDates(incoming.date, existing.date);
    const isWithinSemanticWindow =
      (existingTs !== null && Math.abs(nowMs - existingTs) <= NOTIFICATION_SEMANTIC_DEDUP_WINDOW_MS) ||
      (Number.isFinite(deltaDays) && deltaDays <= 3);

    if (!isWithinSemanticWindow) {
      continue;
    }

    const isExistingNotification =
      existing.source === 'notification' || (existing.linkedSources ?? []).includes('notification');

    // 1) Stesso hash testo/app/payer anche oltre i 5 minuti (es. re-notifica Android o bucket diverso)
    if (isExistingNotification && incomingHashPrefix && deltaDays <= 3) {
      const allRefs = [existing.sourceReference, ...(existing.linkedReferences ?? [])].filter(
        (ref): ref is string => Boolean(ref)
      );
      if (allRefs.some((ref) => ref.includes(incomingHashPrefix))) {
        return { kind: 'merge', index: i };
      }
    }

    // 2) Confronto semantico su stesso pagatore, stesso importo e stessa valuta
    if (
      existing.payer === incoming.payer &&
      existing.currency === incoming.currency &&
      existing.amount > 0 &&
      Math.abs(existing.amount - incoming.amount) < 0.01
    ) {
      const existingWeak = isWeakOrGenericMerchant(existing.title);
      const existingMerchantKey = normalizeMerchantKey(existing.title);
      const sameNormalizedMerchant =
        Boolean(incomingMerchantKey) &&
        Boolean(existingMerchantKey) &&
        incomingMerchantKey === existingMerchantKey;
      const matchScore = computeExpenseMatchScore(incoming, existing, recurringExpenses);
      const isSameStrongMerchant =
        !incomingWeak &&
        !existingWeak &&
        (sameNormalizedMerchant || matchScore.score >= 75);

      if (isExistingNotification && isSameStrongMerchant && deltaDays <= 3) {
        return { kind: 'merge', index: i };
      }

      const isWithinTightWindow =
        existingTs !== null && Math.abs(nowMs - existingTs) <= NOTIFICATION_IDEMPOTENCY_TTL_MS;

      if (isExistingNotification && (incomingWeak || existingWeak)) {
        // Entro 5 minuti (es. fallback + Gemini sullo stesso pagamento) -> auto-merge sicuro
        if (isWithinTightWindow && deltaDays <= 1) {
          return { kind: 'merge', index: i };
        }
        // Importi > 15€ senza esercente certo o contabilizzazione/re-notifica della stessa app -> auto-merge
        const sameAppInNotes =
          Boolean(safeAppName) &&
          (existing.notes || '').toLowerCase().includes(safeAppName.toLowerCase());
        const bothWeakAndSameTitle =
          incomingWeak &&
          existingWeak &&
          incoming.title.trim().toLowerCase() === existing.title.trim().toLowerCase();
        if (
          incoming.amount > NOTIFICATION_SMALL_REPEAT_AMOUNT_THRESHOLD &&
          (isAccountingOrRepostSignal || sameAppInNotes || bothWeakAndSameTitle)
        ) {
          return { kind: 'merge', index: i };
        }
      }

      // Caso indeciso: stesso importo e payer entro ±2 giorni -> scelta all'utente
      if (deltaDays <= 2) {
        const existingIsConfirmed = existing.reconciliationStatus !== 'possible_duplicate';
        if (!possibleDuplicateCandidateId || (!possibleDuplicateCandidateIsConfirmed && existingIsConfirmed)) {
          possibleDuplicateCandidateId = existing.id;
          possibleDuplicateCandidateIsConfirmed = existingIsConfirmed;
        }
      }
    }
  }

  if (possibleDuplicateCandidateId) {
    return { kind: 'flag_possible_duplicate', candidateId: possibleDuplicateCandidateId };
  }

  return { kind: 'none' };
}

/**
 * Persists an ingested notification expense in SQLite using per-payer locking, 72h deduplication,
 * possible-duplicate flagging, and multi-channel reconciliation.
 */
export async function persistIngestedExpenseIfNeeded(
  rawExpense: ReturnType<typeof parseNotificationHeuristically> & { sourceReference?: string },
  shouldPersist: boolean,
  nowMs = Date.now(),
  safeAppName = 'App Bancaria / SMS',
  originalText = ''
) {
  const candidate: Expense = {
    id: `exp-notif-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
    ...rawExpense,
  };

  if (!shouldPersist || !(candidate.amount > 0)) {
    return {
      expense: candidate,
      persisted: false,
      reconciled: false,
      deduplicated: false,
      possibleDuplicate: false,
    };
  }

  const sanitized = sanitizeExpenseRecord(candidate);
  if (!sanitized) {
    return {
      expense: candidate,
      persisted: false,
      reconciled: false,
      deduplicated: false,
      possibleDuplicate: false,
    };
  }

  return withNotificationPersistLock(sanitized.payer, () => {
    const db = readDatabase();
    const existingList = db.expenses ?? [];
    const activeTrip = (db.trips ?? []).find((t) => t.isActive) ?? null;
    const recurringList = db.recurringExpenses ?? [];

    const decision = findNotificationDuplicateAction(
      existingList,
      sanitized,
      nowMs,
      safeAppName,
      originalText,
      recurringList
    );

    if (decision.kind === 'merge') {
      const merged = mergeReconciledExpenses(existingList[decision.index]!, sanitized);
      const updatedExpenses = [...existingList];
      updatedExpenses[decision.index] = merged;
      writeDatabase({ expenses: updatedExpenses });
      return {
        expense: merged,
        persisted: true,
        reconciled: true,
        deduplicated: true,
        possibleDuplicate: false,
      };
    }

    if (decision.kind === 'flag_possible_duplicate') {
      let enriched: Expense = { ...sanitized };
      if (!enriched.tripId && activeTrip && isDateInsideTrip(enriched.date, activeTrip)) {
        enriched = { ...enriched, tripId: activeTrip.id };
      }
      if (!enriched.recurringRuleId && recurringList.length > 0) {
        const matchedRule = recurringList.find(
          (rule) => rule.active && rule.autoMatchNotifications && matchesRecurringRule(enriched, rule)
        );
        if (matchedRule) {
          enriched = { ...enriched, recurringRuleId: matchedRule.id };
        }
      }
      const flagged: Expense = {
        ...enriched,
        reconciliationStatus: 'possible_duplicate',
        duplicateCandidateId: decision.candidateId,
        linkedSources: enriched.linkedSources?.length ? enriched.linkedSources : [enriched.source],
      };
      insertExpenseRecord(flagged);
      if (flagged.recurringRuleId) {
        const updatedRecurring = applyMatchedCyclesToRecurring(recurringList, [
          {
            ruleId: flagged.recurringRuleId,
            cycle: flagged.date.slice(0, 7),
          },
        ]);
        writeDatabase({ recurringExpenses: updatedRecurring });
      }
      return {
        expense: flagged,
        persisted: true,
        reconciled: false,
        deduplicated: false,
        possibleDuplicate: true,
      };
    }

    const result = reconcileIncomingExpenses(existingList, [sanitized], {
      activeTrip,
      recurringExpenses: recurringList,
      idPrefix: 'exp-notif',
    });

    if (result.mergedCount > 0 || result.matchedRecurringCycles.length > 0) {
      const updatedRecurring = applyMatchedCyclesToRecurring(
        recurringList,
        result.matchedRecurringCycles
      );
      writeDatabase({
        expenses: result.expenses,
        ...(result.matchedRecurringCycles.length > 0
          ? { recurringExpenses: updatedRecurring }
          : {}),
      });
      const touched =
        result.expenses.find((exp, idx) => exp !== existingList[idx]) ??
        result.expenses[0] ??
        sanitized;
      return {
        expense: touched,
        persisted: true,
        reconciled: result.mergedCount > 0,
        deduplicated: result.mergedCount > 0 && result.addedCount === 0,
        possibleDuplicate: false,
      };
    }

    const created = result.expenses[0] ?? sanitized;
    insertExpenseRecord(created);
    return {
      expense: created,
      persisted: true,
      reconciled: false,
      deduplicated: false,
      possibleDuplicate: false,
    };
  });
}
