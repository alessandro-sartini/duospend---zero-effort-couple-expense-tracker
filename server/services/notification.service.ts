import type { Payer } from '../../src/types';
import {
  buildNotificationHistoryPrompt,
  buildSingleNotificationPrompt,
  NOTIFICATION_HISTORY_RESPONSE_SCHEMA,
  SINGLE_NOTIFICATION_RESPONSE_SCHEMA,
} from '../prompts/notifications.prompts';
import { HttpError } from '../utils/http-error';
import {
  classifyNonExpenseNotification,
  EXPLICIT_OUTGOING_PAYMENT_NOTIFICATION_PATTERN,
  parseNotificationHeuristically,
  parseNotificationHistoryHeuristically,
  sanitizePlainText,
  sanitizePromptInput,
} from '../utils/security';
import { generateContentWithFallback, hasGeminiApiKey } from './gemini';
import {
  buildNotificationSourceReference,
  computeNotificationDedupHash,
  deleteInFlightNotificationIngest,
  getCachedCompletedNotificationIngest,
  getInFlightNotificationIngest,
  persistIngestedExpenseIfNeeded,
  setCachedCompletedNotificationIngest,
  setInFlightNotificationIngest,
} from './notifications/dedup-and-persist';
import {
  normalizeNotificationExpense,
  validateNotificationIngestInput,
} from './notifications/normalizer';
import {
  type IngestNotificationResult,
  logNotificationIngestOutcome,
  maskOtpDigitsForLog,
  NOTIFICATION_GEMINI_TIMEOUT_MS,
  UNEXPANDED_MACRODROID_PLACEHOLDER_PATTERN,
} from './notifications/types';

export {
  buildInvalidWebhookPayloadResult,
  type IngestNotificationResult,
  NOTIFICATION_GEMINI_TIMEOUT_MS,
  NOTIFICATION_IDEMPOTENCY_TTL_MS,
  NOTIFICATION_SEMANTIC_DEDUP_WINDOW_MS,
  NOTIFICATION_SMALL_REPEAT_AMOUNT_THRESHOLD,
} from './notifications/types';
export { normalizeNotificationExpense } from './notifications/normalizer';
export {
  buildNotificationSourceReference,
  computeNotificationDedupHash,
  normalizeNotificationDedupSegment,
  resetNotificationIdempotencyCacheForTests,
} from './notifications/dedup-and-persist';

async function runHeuristicNotificationFallback(params: {
  notificationText: string;
  safeAppName: string;
  payer: Payer;
  shouldPersist: boolean;
  nowMs: number;
  sourceReference: string;
}): Promise<IngestNotificationResult> {
  const { notificationText, safeAppName, payer, shouldPersist, nowMs, sourceReference } = params;
  const parsedFallback = parseNotificationHeuristically(notificationText, safeAppName, payer);
  if (parsedFallback.isExpense === false || !(parsedFallback.amount > 0)) {
    return {
      success: true,
      isExpense: false,
      persisted: false,
      ignored: true,
      reason:
        parsedFallback.ignoreReason ||
        'Notifica ignorata: nessun importo di spesa valido rilevato.',
      modelUsed: 'fallback-euristico-locale',
      fallbackUsed: true,
      deduplicated: false,
    };
  }
  const { expense, persisted, reconciled, deduplicated, possibleDuplicate } =
    await persistIngestedExpenseIfNeeded(
      { ...parsedFallback, sourceReference },
      shouldPersist,
      nowMs,
      safeAppName,
      notificationText
    );
  return {
    success: true,
    isExpense: true,
    ignored: false,
    expense,
    persisted,
    reconciled,
    possibleDuplicate,
    modelUsed: 'fallback-euristico-locale',
    fallbackUsed: true,
    deduplicated,
  };
}

/**
 * Ingests a single bank/SMS notification with prompt-injection sanitization, AI/heuristic parsing,
 * in-flight & 5-minute idempotency, and 72h deduplication/reconciliation.
 */
export async function ingestNotification(params: {
  notificationText: unknown;
  appName?: unknown;
  payer?: unknown;
  shouldPersist: boolean;
  eventId?: unknown;
  isAuthenticatedWebhook?: boolean;
}): Promise<IngestNotificationResult> {
  const {
    notificationText: rawNotificationText,
    appName = 'App Bancaria / SMS',
    payer: rawPayer,
    shouldPersist,
    eventId,
    isAuthenticatedWebhook = false,
  } = params;

  const validated = validateNotificationIngestInput({
    rawNotificationText,
    appName,
    rawPayer,
    isAuthenticatedWebhook,
  });
  if (!validated.ok) {
    return validated.result;
  }

  const { notificationText, safeAppName, safePromptText, payer } = validated;
  const textPreview = maskOtpDigitsForLog(safePromptText);

  if (UNEXPANDED_MACRODROID_PLACEHOLDER_PATTERN.test(safePromptText.trim())) {
    const placeholderResult: IngestNotificationResult = {
      success: true,
      isExpense: false,
      persisted: false,
      ignored: true,
      reason: `Variabile MacroDroid non espansa (${safePromptText.trim()}): seleziona la variabile dal pulsante '...' in MacroDroid o invia un testo reale.`,
      modelUsed: 'filtro-deterministico-locale',
      fallbackUsed: false,
      deduplicated: false,
    };
    logNotificationIngestOutcome({
      status: 'ignored',
      shouldPersist,
      result: placeholderResult,
      appName: safeAppName,
      textPreview,
    });
    return placeholderResult;
  }

  const safeEventId = typeof eventId === 'string' ? sanitizePlainText(eventId, 120) : '';
  const dedupHash = computeNotificationDedupHash({
    payer,
    appName: safeAppName,
    notificationText,
    ...(safeEventId ? { eventId: safeEventId } : {}),
  });
  const cacheKey = `${dedupHash}:${shouldPersist ? 'persist' : 'preview'}`;
  const nowMs = Date.now();

  const cachedResult = getCachedCompletedNotificationIngest(cacheKey, nowMs);
  if (cachedResult) {
    const dedupResult: IngestNotificationResult = {
      ...cachedResult,
      deduplicated: true,
    };
    logNotificationIngestOutcome({
      status: 'deduplicated',
      shouldPersist,
      result: dedupResult,
      appName: safeAppName,
      textPreview,
    });
    return dedupResult;
  }

  const existingInFlight = getInFlightNotificationIngest(cacheKey);
  if (existingInFlight) {
    const sharedResult = await existingInFlight;
    const dedupResult: IngestNotificationResult = {
      ...sharedResult,
      deduplicated: true,
    };
    logNotificationIngestOutcome({
      status: 'deduplicated',
      shouldPersist,
      result: dedupResult,
      appName: safeAppName,
      textPreview,
    });
    return dedupResult;
  }

  const executionPromise = (async (): Promise<IngestNotificationResult> => {
    const preFilter = classifyNonExpenseNotification(notificationText);
    if (preFilter.isNonExpense) {
      return {
        success: true,
        isExpense: false,
        persisted: false,
        ignored: true,
        reason: preFilter.reason || 'Notifica non di spesa scartata dal pre-filtro.',
        modelUsed: 'filtro-deterministico-locale',
        fallbackUsed: false,
        deduplicated: false,
      };
    }

    const sourceReference = buildNotificationSourceReference({
      payer,
      appName: safeAppName,
      notificationText,
      ...(safeEventId ? { eventId: safeEventId } : {}),
      nowMs,
    });

    if (!hasGeminiApiKey()) {
      return runHeuristicNotificationFallback({
        notificationText,
        safeAppName,
        payer,
        shouldPersist,
        nowMs,
        sourceReference,
      });
    }

    try {
      const { response: aiRes, modelUsed } = await generateContentWithFallback({
        model: 'gemini-3.5-flash-lite',
        timeoutMs: NOTIFICATION_GEMINI_TIMEOUT_MS,
        contents: buildSingleNotificationPrompt({ safeAppName, safePromptText }),
        config: {
          responseMimeType: 'application/json',
          responseSchema: SINGLE_NOTIFICATION_RESPONSE_SCHEMA,
        },
      });

      const parsed = JSON.parse(aiRes.text || '{}') as Record<string, unknown>;
      const rawAmount = Number(parsed.amount);
      const heuristicCheck = parseNotificationHeuristically(notificationText, safeAppName, payer);
      const hasExplicitOutgoingPaymentSignal =
        heuristicCheck.isExpense !== false &&
        heuristicCheck.amount > 0 &&
        EXPLICIT_OUTGOING_PAYMENT_NOTIFICATION_PATTERN.test(notificationText);

      const isExplicitNonExpense =
        !hasExplicitOutgoingPaymentSignal &&
        (parsed.isExpense === false ||
          (parsed.amount !== undefined &&
            parsed.amount !== null &&
            Number.isFinite(rawAmount) &&
            rawAmount <= 0));

      if (isExplicitNonExpense) {
        const reason = sanitizePlainText(
          parsed.ignoreReason,
          160,
          'Notifica scartata: non rappresenta una spesa reale.'
        );
        return {
          success: true,
          isExpense: false,
          persisted: false,
          ignored: true,
          reason,
          modelUsed,
          fallbackUsed: false,
          deduplicated: false,
        };
      }

      const effectiveParsed = hasExplicitOutgoingPaymentSignal
        ? {
            ...parsed,
            ...(rawAmount > 0 ? {} : { amount: heuristicCheck.amount }),
            ...(typeof parsed.merchant === 'string' && parsed.merchant.trim().length > 0
              ? {}
              : { merchant: heuristicCheck.title }),
          }
        : parsed;

      const normalized = normalizeNotificationExpense(
        effectiveParsed,
        notificationText,
        safeAppName,
        payer,
        `Notifica/SMS da ${safeAppName}`,
        sourceReference
      );

      if (!(normalized.amount > 0)) {
        const reason = sanitizePlainText(
          parsed.ignoreReason,
          160,
          'Notifica ignorata: importo nullo o non valido.'
        );
        return {
          success: true,
          isExpense: false,
          persisted: false,
          ignored: true,
          reason,
          modelUsed,
          fallbackUsed: false,
          deduplicated: false,
        };
      }

      const { expense, persisted, reconciled, deduplicated, possibleDuplicate } =
        await persistIngestedExpenseIfNeeded(
          normalized,
          shouldPersist,
          nowMs,
          safeAppName,
          notificationText
        );
      return {
        success: true,
        isExpense: true,
        ignored: false,
        expense,
        persisted,
        reconciled,
        possibleDuplicate,
        modelUsed,
        fallbackUsed: false,
        deduplicated,
      };
    } catch (error) {
      console.warn('Notification ingest AI error, using local heuristic fallback:', error);
      return runHeuristicNotificationFallback({
        notificationText,
        safeAppName,
        payer,
        shouldPersist,
        nowMs,
        sourceReference,
      });
    }
  })();

  setInFlightNotificationIngest(cacheKey, executionPromise);
  try {
    const result = await executionPromise;
    setCachedCompletedNotificationIngest(cacheKey, result, Date.now());
    logNotificationIngestOutcome({
      status: result.ignored
        ? 'ignored'
        : result.deduplicated
          ? 'deduplicated'
          : result.persisted
            ? 'persisted'
            : 'preview',
      shouldPersist,
      result,
      appName: safeAppName,
      textPreview,
    });
    return result;
  } finally {
    deleteInFlightNotificationIngest(cacheKey);
  }
}

/**
 * Parses pasted Android notification history or SMS batches via AI with local heuristic fallback.
 */
export async function parseNotificationHistory(params: {
  historyText: unknown;
  payer?: unknown;
}) {
  const { historyText, payer = 'user' } = params;
  if (typeof historyText !== 'string' || !historyText.trim() || historyText.length > 50_000) {
    throw new HttpError(400, 'historyText è obbligatorio.');
  }
  if (payer !== 'user' && payer !== 'partner') {
    throw new HttpError(400, 'payer non valido.');
  }

  const safeHistoryPrompt = sanitizePromptInput(historyText, 40_000);
  if (!safeHistoryPrompt) {
    throw new HttpError(400, 'historyText non contiene righe valide.');
  }

  if (!hasGeminiApiKey()) {
    const fallbackExpenses = parseNotificationHistoryHeuristically(historyText, payer);
    return {
      success: true,
      expenses: fallbackExpenses,
      count: fallbackExpenses.length,
      modelUsed: 'fallback-euristico-locale',
      fallbackUsed: true,
    };
  }

  try {
    const { response: aiRes, modelUsed } = await generateContentWithFallback({
      model: 'gemini-3.8-flash',
      contents: buildNotificationHistoryPrompt(safeHistoryPrompt),
      config: {
        responseMimeType: 'application/json',
        responseSchema: NOTIFICATION_HISTORY_RESPONSE_SCHEMA,
      },
    });

    const parsedList = JSON.parse(aiRes.text || '[]');
    if (!Array.isArray(parsedList)) {
      throw new Error('Risposta AI cronologia notifiche non valida.');
    }

    const expenses = parsedList
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item, idx) => ({
        id: `exp-notif-${Date.now()}-${idx}`,
        ...normalizeNotificationExpense(
          item,
          `${String(item.merchant ?? '')} ${String(item.amount ?? '')}`,
          'Cronologia Android / SMS',
          payer,
          'Estratto da Cronologia Notifiche Android / SMS'
        ),
      }));

    if (expenses.length === 0) {
      const heuristicList = parseNotificationHistoryHeuristically(historyText, payer);
      if (heuristicList.length > 0) {
        return {
          success: true,
          expenses: heuristicList,
          count: heuristicList.length,
          modelUsed: 'fallback-euristico-locale',
          fallbackUsed: true,
        };
      }
    }

    return {
      success: true,
      expenses,
      count: expenses.length,
      modelUsed,
      fallbackUsed: false,
    };
  } catch (error) {
    console.warn('Notification history AI error, using local heuristic fallback:', error);
    const fallbackExpenses = parseNotificationHistoryHeuristically(historyText, payer);
    return {
      success: true,
      expenses: fallbackExpenses,
      count: fallbackExpenses.length,
      modelUsed: 'fallback-euristico-locale',
      fallbackUsed: true,
    };
  }
}
