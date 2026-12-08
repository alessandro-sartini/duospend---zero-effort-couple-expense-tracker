import type { Expense } from '../../../src/types';

export const NOTIFICATION_IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;
export const NOTIFICATION_SEMANTIC_DEDUP_WINDOW_MS = 72 * 60 * 60 * 1000;
export const NOTIFICATION_SMALL_REPEAT_AMOUNT_THRESHOLD = 15;
export const NOTIFICATION_GEMINI_TIMEOUT_MS = 8_000;
export const MAX_NOTIFICATION_IDEMPOTENCY_CACHE_ENTRIES = 500;

export const UNEXPANDED_MACRODROID_PLACEHOLDER_PATTERN =
  /^(?:\{[a-z0-9_]+\}|%[a-z0-9_]+%|\[(?:lv=|v=)?[a-z0-9_]+\])$/i;

export const EXPLICIT_DATE_IN_TEXT_PATTERN =
  /\b(?:20\d{2}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}(?:[/.-](?:20\d{2}|\d{2}))?)\b/;

export const ACCOUNTING_OR_REPOST_NOTIFICATION_PATTERN =
  /\b(?:movimento\s+conto|operazione\s+registrata|contabilizzat[ao]|estratto\s+conto|autorizzazione|notifica\s+movimento)\b/i;

export interface IngestNotificationResult {
  success: true;
  isExpense: boolean;
  persisted: boolean;
  ignored?: boolean;
  reason?: string;
  expense?: Expense;
  reconciled?: boolean;
  deduplicated?: boolean;
  possibleDuplicate?: boolean;
  modelUsed: string;
  fallbackUsed: boolean;
}

/**
 * Returns the deterministic 200 OK anti-jam response used for malformed or empty authenticated webhooks.
 */
export function buildInvalidWebhookPayloadResult(): IngestNotificationResult {
  return {
    success: true,
    isExpense: false,
    persisted: false,
    ignored: true,
    reason: 'invalid_or_empty_webhook_payload',
    modelUsed: 'filtro-deterministico-locale',
    fallbackUsed: false,
    deduplicated: false,
  };
}

export function maskOtpDigitsForLog(text: string): string {
  return text.replace(/\b\d{4,8}\b/g, '[NUM]').slice(0, 90);
}

export function logNotificationIngestOutcome(params: {
  status: 'persisted' | 'ignored' | 'deduplicated' | 'preview';
  shouldPersist: boolean;
  result: IngestNotificationResult;
  appName: string;
  textPreview: string;
}): void {
  const { status, shouldPersist, result, appName, textPreview } = params;
  console.info(
    `[notifications/ingest] status=${status} persisted=${result.persisted} isExpense=${result.isExpense} ignored=${Boolean(result.ignored)} deduplicated=${Boolean(result.deduplicated)} reconciled=${Boolean(result.reconciled)} possibleDuplicate=${Boolean(result.possibleDuplicate)} shouldPersist=${shouldPersist} amount=${result.expense?.amount ?? 0} title="${result.expense?.title ?? ''}" app="${appName}" model=${result.modelUsed}${result.reason ? ` reason="${result.reason}"` : ''} text="${textPreview}"`
  );
}
