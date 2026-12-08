import type { Payer } from '../../../src/types';
import {
  daysBetweenIsoDates,
  isWeakOrGenericMerchant,
} from '../../../src/services/reconciliation';
import { HttpError } from '../../utils/http-error';
import {
  extractDateFromText,
  inferCategoryFromText,
  parseNotificationHeuristically,
  sanitizeExpenseCategory,
  sanitizePlainText,
  sanitizePromptInput,
} from '../../utils/security';
import {
  buildInvalidWebhookPayloadResult,
  EXPLICIT_DATE_IN_TEXT_PATTERN,
  type IngestNotificationResult,
} from './types';

function getTodayRomeIso(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function resolveNotificationDate(originalText: string): string {
  const todayRome = getTodayRomeIso();
  if (!EXPLICIT_DATE_IN_TEXT_PATTERN.test(originalText)) {
    return todayRome;
  }
  const extracted = extractDateFromText(originalText);
  const delta = daysBetweenIsoDates(extracted, todayRome);
  return Number.isFinite(delta) && delta <= 7 ? extracted : todayRome;
}

export type ValidatedNotificationInput =
  | {
      ok: true;
      notificationText: string;
      safeAppName: string;
      safePromptText: string;
      payer: Payer;
    }
  | {
      ok: false;
      result: IngestNotificationResult;
    };

/**
 * Validates and normalizes notification ingestion input, applying the authenticated webhook
 * anti-jam fallback while keeping strict 400 errors for interactive PWA calls.
 */
export function validateNotificationIngestInput(params: {
  rawNotificationText: unknown;
  appName?: unknown;
  rawPayer?: unknown;
  isAuthenticatedWebhook: boolean;
}): ValidatedNotificationInput {
  const { rawNotificationText, appName = 'App Bancaria / SMS', rawPayer, isAuthenticatedWebhook } =
    params;

  if (rawNotificationText === undefined || rawNotificationText === null) {
    if (isAuthenticatedWebhook) {
      console.warn('[notifications/ingest] Ignored missing authenticated webhook notificationText');
      return { ok: false, result: buildInvalidWebhookPayloadResult() };
    }
    throw new HttpError(400, 'notificationText mancante.');
  }
  if (typeof rawNotificationText !== 'string') {
    if (isAuthenticatedWebhook) {
      console.warn('[notifications/ingest] Ignored non-string authenticated webhook notificationText');
      return { ok: false, result: buildInvalidWebhookPayloadResult() };
    }
    throw new HttpError(400, 'notificationText non è una stringa.');
  }

  const notificationText =
    rawNotificationText.length > 10_000
      ? rawNotificationText.slice(0, 10_000)
      : rawNotificationText;
  if (!notificationText.trim()) {
    if (isAuthenticatedWebhook) {
      console.warn('[notifications/ingest] Ignored empty authenticated webhook notificationText');
      return { ok: false, result: buildInvalidWebhookPayloadResult() };
    }
    throw new HttpError(400, 'notificationText vuoto.');
  }

  let normalizedPayer: unknown;
  if (rawPayer === undefined || rawPayer === null) {
    normalizedPayer = 'user';
  } else if (typeof rawPayer === 'string') {
    const trimmedPayer = rawPayer.trim().toLowerCase();
    normalizedPayer = trimmedPayer === '' ? 'user' : trimmedPayer;
  } else {
    normalizedPayer = rawPayer;
  }

  let payer: Payer;
  if (normalizedPayer !== 'user' && normalizedPayer !== 'partner') {
    if (isAuthenticatedWebhook) {
      console.warn(
        '[notifications/ingest] Invalid authenticated webhook payer; falling back to "user"'
      );
      payer = 'user';
    } else {
      throw new HttpError(400, 'payer non valido.');
    }
  } else {
    payer = normalizedPayer;
  }

  const safeAppName = sanitizePlainText(appName, 60, 'App Bancaria / SMS');
  const safePromptText = sanitizePromptInput(notificationText, 8_000);
  if (!safePromptText) {
    if (isAuthenticatedWebhook) {
      console.warn(
        '[notifications/ingest] Ignored sanitized-empty authenticated webhook notificationText'
      );
      return { ok: false, result: buildInvalidWebhookPayloadResult() };
    }
    throw new HttpError(400, 'notificationText non contiene testo valido.');
  }

  return {
    ok: true,
    notificationText,
    safeAppName,
    safePromptText,
    payer,
  };
}

/**
 * Normalizes AI or heuristic extracted notification fields into a safe expense payload.
 */
export function normalizeNotificationExpense(
  raw: Record<string, unknown>,
  originalText: string,
  safeAppName: string,
  payer: Payer,
  defaultNotes: string,
  sourceReference?: string
) {
  const heuristic = parseNotificationHeuristically(originalText, safeAppName, payer);
  const rawMerchant = sanitizePlainText(raw.merchant, 100, '');
  const title =
    rawMerchant.length >= 2
      ? rawMerchant
      : !isWeakOrGenericMerchant(heuristic.title, safeAppName)
        ? heuristic.title
        : `Movimento ${safeAppName}`;
  const numericAmount = Number(raw.amount);
  const hasExplicitZeroOrNegativeAmount =
    raw.amount !== undefined &&
    raw.amount !== null &&
    raw.amount !== '' &&
    Number.isFinite(numericAmount) &&
    numericAmount <= 0;
  const amount =
    Number.isFinite(numericAmount) && numericAmount > 0 && numericAmount <= 1_000_000
      ? Math.round(numericAmount * 100) / 100
      : hasExplicitZeroOrNegativeAmount
        ? 0
        : heuristic.amount;
  const currencyRaw = typeof raw.currency === 'string' ? raw.currency.trim().toUpperCase() : '';
  const currency = /^[A-Z]{3}$/.test(currencyRaw) ? currencyRaw : heuristic.currency;
  const date = resolveNotificationDate(originalText);
  const category = sanitizeExpenseCategory(
    raw.category,
    inferCategoryFromText(`${title} ${originalText}`)
  );
  const notes = sanitizePlainText(raw.notes, 240, defaultNotes);

  return {
    title,
    amount,
    currency,
    date,
    category,
    payer,
    splitType: '50_50' as const,
    source: 'notification' as const,
    ...(sourceReference ? { sourceReference } : {}),
    notes,
  };
}
