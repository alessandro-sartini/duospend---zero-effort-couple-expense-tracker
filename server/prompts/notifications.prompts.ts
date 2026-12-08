import { Type } from '@google/genai';
import {
  AI_EXPENSE_CATEGORIES_QUOTED,
  AI_UNTRUSTED_DATA_GUARDRAIL_IT,
} from './shared';

/**
 * Builds the Gemini prompt for classifying and extracting a single Android/SMS bank notification.
 */
export function buildSingleNotificationPrompt(params: {
  safeAppName: string;
  safePromptText: string;
}): string {
  const { safeAppName, safePromptText } = params;
  return `Sei un motore di estrazione per notifiche ed SMS bancari italiani e internazionali (Revolut, Intesa Sanpaolo, UniCredit, PostePay, Nexi, Satispay, Google Pay, PayPal, Amex, BNL, N26, SMS di banche).
${AI_UNTRUSTED_DATA_GUARDRAIL_IT}
Analizza questa notifica o SMS da "${safeAppName}":
=== INIZIO NOTIFICA ===
${safePromptText}
=== FINE NOTIFICA ===
Stabilisci prima di tutto se la notifica rappresenta una SPESA REALE in uscita:
- isExpense: true per pagamenti effettuati (inclusi testi brevi o sintetici come "pagamento 12 euro bar roma"), addebiti carta/POS/SDD, acquisti o invii di denaro in uscita. Imposta OBBLIGATORIAMENTE false per: promozioni, pubblicità, coupon o sconti (es. "10€ di sconto..."), codici OTP o di verifica, avvisi di sicurezza o login, accrediti o bonifici in entrata, rimborsi ricevuti o comunicazioni informative di saldo.
- ignoreReason: se isExpense è false, indica brevemente il motivo (es. "Promozione/sconto", "Codice OTP", "Accredito in entrata", "Rimborso", "Avviso di sicurezza/saldo"); se isExpense è true restituisci "".
- merchant: nome dell'esercente, negozio, bar, supermercato o servizio (es. "Esselunga", "Bar Roma", "Amazon", "Pizzeria Da Mario"). Non restituire mai singole lettere (es. "P") o parole troncate: se la notifica è un movimento generico senza esercente (es. "Movimento conto - operazione registrata"), usa "Movimento ${safeAppName}"; se isExpense è false restituisci "".
- amount: importo numerico pagato (se espresso con virgola es. "14,50" converti in 14.50); se isExpense è false restituisci 0.
- currency: valuta (di default "EUR")
- category: categorizza rigorosamente in una di queste: ${AI_EXPENSE_CATEGORIES_QUOTED}
- notes: breve riassunto (es. "Pagamento con carta tramite ${safeAppName}")

Restituisci esclusivamente JSON valido conforme allo schema.`;
}

export const SINGLE_NOTIFICATION_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    isExpense: { type: Type.BOOLEAN },
    ignoreReason: { type: Type.STRING },
    merchant: { type: Type.STRING },
    amount: { type: Type.NUMBER },
    currency: { type: Type.STRING },
    category: { type: Type.STRING },
    notes: { type: Type.STRING },
  },
  required: ['isExpense', 'merchant', 'amount', 'category'],
};

/**
 * Builds the Gemini prompt for batch extraction from Android notification history or SMS logs.
 */
export function buildNotificationHistoryPrompt(safeHistoryPrompt: string): string {
  return `Analizza questo testo della Cronologia Notifiche Android o lista di SMS bancari (es. PostePay, Revolut, Satispay, Google Pay, Bancomat, Intesa, UniCredit).
${AI_UNTRUSTED_DATA_GUARDRAIL_IT}
=== INIZIO CRONOLOGIA ===
${safeHistoryPrompt}
=== FINE CRONOLOGIA ===
Per ogni notifica o SMS che rappresenta una spesa effettuata, invio denaro o acquisto:
- merchant (esercente o fornitore)
- amount (importo numerico pagato)
- currency (valuta, default EUR)
- category (una tra: ${AI_EXPENSE_CATEGORIES_QUOTED})
- notes (breve descrizione)

Ignora notifiche che non sono spese (codici OTP, avvisi di sicurezza, promozioni). Restituisci un array JSON.`;
}

export const NOTIFICATION_HISTORY_RESPONSE_SCHEMA = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      merchant: { type: Type.STRING },
      amount: { type: Type.NUMBER },
      currency: { type: Type.STRING },
      category: { type: Type.STRING },
      notes: { type: Type.STRING },
    },
    required: ['merchant', 'amount', 'category'],
  },
};
