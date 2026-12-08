import type { Request, Response } from 'express';
import { hasValidWebhookSecret } from '../middleware/auth';
import {
  buildInvalidWebhookPayloadResult,
  ingestNotification,
  parseNotificationHistory,
} from '../services/notification.service';
import { sendControllerError } from '../utils/http-error';

export async function postIngestNotificationController(req: Request, res: Response) {
  try {
    const isAuthenticatedWebhook = hasValidWebhookSecret(req.get('x-duospend-secret'));
    const contentType = (req.get('content-type') || '').toLowerCase();
    const hasObjectBody =
      Boolean(req.body) && typeof req.body === 'object' && !Array.isArray(req.body);

    if (
      isAuthenticatedWebhook &&
      (!hasObjectBody || req.body?.__malformedWebhookPayload === true)
    ) {
      console.warn(
        '[notifications/ingest] Ignored malformed or non-object authenticated webhook payload'
      );
      return res.status(200).json(buildInvalidWebhookPayloadResult());
    }

    if (!isAuthenticatedWebhook && !hasObjectBody && !contentType.includes('application/json')) {
      return res.status(400).json({ error: 'Content-Type application/json richiesto.' });
    }

    const { notificationText, appName, payer, persist, eventId } = req.body ?? {};
    const isExplicitPreviewOnly =
      persist === false || persist === 'false' || persist === 0 || persist === '0';
    const shouldPersist =
      !isExplicitPreviewOnly &&
      (persist === true ||
        persist === 'true' ||
        persist === 1 ||
        persist === '1' ||
        persist === undefined ||
        isAuthenticatedWebhook);

    const result = await ingestNotification({
      notificationText,
      appName,
      payer,
      shouldPersist,
      eventId,
      isAuthenticatedWebhook,
    });
    return res.json(result);
  } catch (error) {
    return sendControllerError(
      res,
      error,
      500,
      'Errore durante la decodifica della notifica.',
      'Notification ingest error'
    );
  }
}

export async function postParseNotificationHistoryController(req: Request, res: Response) {
  try {
    const { historyText, payer } = req.body ?? {};
    const result = await parseNotificationHistory({ historyText, payer });
    return res.json(result);
  } catch (error) {
    return sendControllerError(
      res,
      error,
      500,
      'Errore durante la decodifica della cronologia notifiche.',
      'Notification history error'
    );
  }
}
