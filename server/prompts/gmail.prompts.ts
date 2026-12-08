import { Type } from '@google/genai';
import {
  AI_EXPENSE_CATEGORIES_PLAIN,
  AI_UNTRUSTED_DATA_GUARDRAIL_EN,
} from './shared';

export interface GmailPromptEmailItem {
  id: string;
  subject: string;
  sender: string;
  dateHeader: string;
  snippet: string;
  body: string;
}

/**
 * Builds the Gemini batch prompt for classifying and extracting receipts from Gmail messages.
 */
export function buildGmailReceiptsPrompt(items: GmailPromptEmailItem[]): string {
  return `Analyze these ${items.length} candidate Gmail messages. They may be written in Italian or English. ${AI_UNTRUSTED_DATA_GUARDRAIL_EN} Return exactly one result for every input message, copying its exact id.

First decide whether each email is evidence of an ACTUAL COMPLETED expense, payment, invoice, paid order, paid booking, or utility bill paid by the user (isExpense: true/false).
Classify strictly as NOT an expense (isExpense: false, confidence: 0, total: 0) ALL of the following:
- Advertisements, newsletters, marketing promotions, discounts/coupons ("sconto", "fino a €...", Black Friday, Flash Sales, early access, product catalogs).
- Financial or cryptocurrency newsletters, market price alerts, or wallet/portfolio updates (e.g. Conio, Binance, Bitcoin prices, "soglia degli 80.000$").
- Contests, sweepstakes, prize pools ("montepremi", "gioco continua"), or loyalty games (e.g. Burger King, Eni Più Insieme).
- Shipping/delivery notifications without a paid receipt ("Out for delivery", "Delivered"), security/privacy/T&C updates, "hai un nuovo documento" notices without an amount, booking chat replies ("RE: Prenotazione..."), booking reminders, automatic-payment setting changes without a charge, or loan/mortgage quotes ("prestito", "mutuo").

Only set isExpense: true if the email proves a real payment, charge, paid invoice, bill, or purchase actually made by the user with a clear paid total > 0.
Set confidence to an integer from 0 to 100 representing how strongly the email itself supports that it is an actual completed expense: 0 means no evidence, 100 means an explicit paid transaction and amount. If isExpense is false or no paid amount is present, confidence must be below 40 and total must be 0. Do not inflate confidence based only on brand or sender. Briefly explain the evidence in reason.

For likely expenses, extract:
- merchant (store/vendor name)
- total (numeric paid amount > 0, e.g. 24.50)
- currency (USD, EUR, GBP, etc.)
- date (YYYY-MM-DD format)
- category (one of: ${AI_EXPENSE_CATEGORIES_PLAIN})
- itemsDescription (one sentence summary of purchased items)
- id (copy the exact id of the source email)

Email data:
${JSON.stringify(items, null, 2)}

Use the email body to find the paid total, not just the subject or snippet, and never pick promotional prize pools or market prices as total. Do not invent missing amounts. For non-expenses or uncertain messages, set total to 0 and use empty/default fields. Return ONLY valid JSON matching the schema.`;
}

export const GMAIL_RECEIPTS_RESPONSE_SCHEMA = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      id: { type: Type.STRING },
      isExpense: { type: Type.BOOLEAN },
      confidence: { type: Type.NUMBER },
      reason: { type: Type.STRING },
      merchant: { type: Type.STRING },
      total: { type: Type.NUMBER },
      currency: { type: Type.STRING },
      date: { type: Type.STRING },
      category: { type: Type.STRING },
      itemsDescription: { type: Type.STRING },
    },
    required: ['id', 'isExpense', 'confidence', 'reason', 'merchant', 'total', 'category', 'date'],
  },
};
