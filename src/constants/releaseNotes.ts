export interface ReleaseNoteItem {
  title: string;
  description: string;
}

export interface ReleaseNoteSection {
  id: 'features' | 'notifications' | 'security';
  label: string;
  items: ReleaseNoteItem[];
}

export interface ReleaseNoteEntry {
  version: string;
  date: string;
  headline: string;
  summary: string;
  sections: ReleaseNoteSection[];
}

export const RELEASE_NOTES: ReleaseNoteEntry[] = [
  {
    version: '1.3.1',
    date: '8 dicembre 2026',
    headline: 'Aggiornamento automatico forzato su PWA mobile e rilascio v1.3',
    summary:
      'La PWA installata da manifest su smartphone ora rileva e applica automaticamente ogni nuova versione al ritorno in primo piano o con pull-to-refresh, mostrando questo riepilogo al primo accesso.',
    sections: [
      {
        id: 'features',
        label: 'Aggiornamenti PWA Mobile',
        items: [
          {
            title: 'Aggiornamento automatico forzato su smartphone',
            description:
              'Ricaricamento automatico su cambio Service Worker (controllerchange), controllo versione su /api/health al ritorno in primo piano, ripristino da BFCache, pull-to-refresh e recupero automatico dei chunk JS obsoleti.',
          },
          {
            title: 'Riepilogo novità post-aggiornamento',
            description:
              'Al primo accesso dopo ogni rilascio compare una sola volta questa schermata chiara con tutte le modifiche; puoi riaprirla quando vuoi da Profilo & Sicurezza.',
          },
        ],
      },
      {
        id: 'notifications',
        label: 'Notifiche Android & MacroDroid (incluso da v1.3.0)',
        items: [
          {
            title: 'Parser JSON tollerante e coda sempre sbloccata',
            description:
              'Gli a-capo fisici inviati da MacroDroid vengono normalizzati automaticamente; eventuali payload autenticati vuoti o corrotti ricevono 200 OK evitando blocchi sui messaggi successivi.',
          },
        ],
      },
      {
        id: 'security',
        label: 'Sicurezza & Cache PWA',
        items: [
          {
            title: 'Limite 32 KB, anti-prompt-injection e Service Worker v12',
            description:
              'Limite dedicato di 32 KB sulle notifiche, filtro prompt-injection esteso in italiano, navigazione HTML e manifest sempre no-store e nuova cache statica duospend-shell-v12.',
          },
        ],
      },
    ],
  },
  {
    version: '1.3.0',
    date: '8 dicembre 2026',
    headline: 'Notifiche MacroDroid più robuste, sicurezza estesa e novità in-app',
    summary:
      'Questo aggiornamento elimina ogni blocco della coda notifiche Android, rafforza la protezione anti-prompt-injection e introduce questo riepilogo automatico al primo avvio.',
    sections: [
      {
        id: 'features',
        label: 'Novità',
        items: [
          {
            title: 'Riepilogo novità post-aggiornamento',
            description:
              'Al primo accesso dopo un nuovo rilascio compare una sola volta questa schermata chiara con tutte le modifiche; puoi riaprirla quando vuoi da Profilo & Sicurezza.',
          },
          {
            title: 'Automazione build e sicurezza dipendenze',
            description:
              'Aggiunti controlli automatici CI sulla build ad ogni modifica e aggiornamenti settimanali di sicurezza delle dipendenze.',
          },
        ],
      },
      {
        id: 'notifications',
        label: 'Notifiche Android & MacroDroid',
        items: [
          {
            title: 'Parser JSON tollerante per SMS multi-riga',
            description:
              'Gli a-capo fisici e i caratteri di controllo inviati nei payload MacroDroid vengono normalizzati automaticamente senza mandare in errore la richiesta.',
          },
          {
            title: 'Coda MacroDroid sempre sbloccata',
            description:
              'Eventuali payload autenticati vuoti o corrotti vengono scartati in sicurezza (200 OK) evitando blocchi sui messaggi successivi, con troncamento sicuro dei testi lunghi e fallback automatico del pagatore.',
          },
        ],
      },
      {
        id: 'security',
        label: 'Sicurezza & Stabilità',
        items: [
          {
            title: 'Protezione prompt-injection e limite 32 KB',
            description:
              'Limite dedicato di 32 KB sull’endpoint notifiche e neutralizzazione estesa di delimitatori falsificati e istruzioni malevole anche in italiano.',
          },
          {
            title: 'Patch dipendenze e cache PWA aggiornata',
            description:
              'Aggiornata la libreria di rete ws e rinnovata la cache statica PWA (duospend-shell-v11) per ricevere subito l’interfaccia più recente.',
          },
        ],
      },
    ],
  },
  {
    version: '1.2.0',
    date: '26 novembre 2026',
    headline: 'Deduplicazione notifiche multi-livello (72h) e revisione doppioni',
    summary:
      'Riconoscimento automatico dei duplicati certi tra notifiche bancarie e revisione guidata per piccoli pagamenti ripetuti.',
    sections: [
      {
        id: 'notifications',
        label: 'Notifiche & Riconciliazione',
        items: [
          {
            title: 'Deduplicazione estesa a 72 ore',
            description:
              'Merge automatico delle re-notifiche bancarie e serializzazione concorrente per pagatore per evitare doppioni.',
          },
          {
            title: 'Revisione possibili doppioni in Lista Spese',
            description:
              'Banner inline e menu rapido per scegliere se unire o mantenere separati i movimenti ambigui.',
          },
        ],
      },
    ],
  },
  {
    version: '1.1.0',
    date: '22 novembre 2026',
    headline: 'Dock mobile, swipe ibrido Android e persistenza Gmail',
    summary:
      'Interfaccia mobile modernizzata con dock flottante, chiusura modali con tasto Indietro e pull-to-refresh.',
    sections: [
      {
        id: 'features',
        label: 'Esperienza Mobile & PWA',
        items: [
          {
            title: 'Dock flottante, swipe ibrido e Undo',
            description:
              'Nuova barra inferiore traslucida, azioni rapide con trascinamento laterale e ripristino immediato in caso di eliminazione.',
          },
          {
            title: 'Tasto Indietro Android e Gmail incrementale',
            description:
              'Chiusura naturale delle finestre con il tasto Indietro e ripresa automatica della scansione Gmail dall’ultima data controllata.',
          },
        ],
      },
    ],
  },
];

export const CURRENT_RELEASE_NOTE: ReleaseNoteEntry = RELEASE_NOTES[0]!;

export function shouldShowWhatsNewModal(
  currentVersion: string,
  lastSeenVersion: string | null
): boolean {
  const cleanCurrent = currentVersion.trim();
  if (!cleanCurrent) return false;
  return lastSeenVersion !== cleanCurrent;
}
