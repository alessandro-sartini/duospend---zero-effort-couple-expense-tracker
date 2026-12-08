import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NOTIFICATION_INGEST_BODY_LIMIT,
  parseTolerantNotificationBodyMiddleware,
  parseTolerantNotificationJson,
} from '../server/app';

function sendRawPost(
  port: number,
  routePath: string,
  rawBody: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: routePath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(rawBody, 'utf8'),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
          });
        });
      }
    );
    req.on('error', reject);
    req.write(rawBody, 'utf8');
    req.end();
  });
}

describe('Parser JSON tollerante e paracadute MacroDroid per POST /api/notifications/ingest', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('parseTolerantNotificationJson accetta JSON valido normalmente', () => {
    const parsed = parseTolerantNotificationJson(
      '{"notificationText":"Google Pay: 12,50 EUR presso Bar Roma","appName":"Google Pay","payer":"user"}'
    );
    expect(parsed).toEqual({
      notificationText: 'Google Pay: 12,50 EUR presso Bar Roma',
      appName: 'Google Pay',
      payer: 'user',
    });
  });

  it('recupera JSON con \\r\\n e \\n fisici non escapati e rimuove chiavi pericolose', () => {
    const rawFromMacroDroid =
      '{"notificationText":"Intesa Sanpaolo:\r\nPagamento carta 18,40 EUR\npresso Esselunga","appName":"Intesa","__proto__":{"polluted":true},"constructor":{"bad":1}}';

    const parsed = parseTolerantNotificationJson(rawFromMacroDroid) as Record<string, unknown>;
    expect(parsed.notificationText).toBe(
      'Intesa Sanpaolo: Pagamento carta 18,40 EUR presso Esselunga'
    );
    expect(parsed.appName).toBe('Intesa');
    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed, 'constructor')).toBe(false);
  });

  it('rifiuta JSON strutturalmente invalido o primitive con SyntaxError', () => {
    expect(() => parseTolerantNotificationJson('{"notificationText": ')).toThrow(SyntaxError);
    expect(() => parseTolerantNotificationJson('"solo stringa"')).toThrow(SyntaxError);
    expect(() => parseTolerantNotificationJson('123')).toThrow(SyntaxError);
    expect(() => parseTolerantNotificationJson('null')).toThrow(SyntaxError);
  });

  it('imposta il limite body di /api/notifications/ingest a 32kb e rifiuta payload > 32kb con 413', async () => {
    expect(NOTIFICATION_INGEST_BODY_LIMIT).toBe('32kb');
    const appSource = fs.readFileSync(path.resolve(process.cwd(), 'server/app.ts'), 'utf8');
    expect(appSource).toContain("export const NOTIFICATION_INGEST_BODY_LIMIT = '32kb'");
    expect(appSource).toContain('limit: NOTIFICATION_INGEST_BODY_LIMIT');

    const testApp = express();
    testApp.post(
      '/api/notifications/ingest',
      express.text({
        type: ['application/json', 'application/*+json'],
        limit: NOTIFICATION_INGEST_BODY_LIMIT,
      }),
      parseTolerantNotificationBodyMiddleware
    );
    testApp.use(express.json({ limit: '15mb', strict: true }));
    testApp.post('/api/notifications/ingest', (req, res) => {
      res.status(200).json({ ok: true, receivedBody: req.body });
    });
    testApp.post('/api/other', (req, res) => {
      res.status(200).json({ ok: true, receivedBody: req.body });
    });
    testApp.use(
      (
        err: { type?: string; status?: number; statusCode?: number } | null,
        _req: Request,
        res: Response,
        _next: NextFunction
      ) => {
        if (err?.type === 'entity.too.large' || err?.status === 413 || err?.statusCode === 413) {
          return res.status(413).json({ error: 'Payload della richiesta troppo grande.' });
        }
        if (err instanceof SyntaxError || err?.type === 'entity.parse.failed') {
          return res.status(400).json({ error: 'Corpo JSON della richiesta non valido.' });
        }
        return res.status(500).json({ error: 'Errore interno del server.' });
      }
    );

    const server = await new Promise<http.Server>((resolve) => {
      const s = testApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const { port } = server.address() as AddressInfo;
      const rawWithPhysicalNewlines =
        '{"notificationText":"Banca Imola:\r\nAddebito 24,90 EUR\r\npresso Farmacia","appName":"Banca Imola","payer":"partner","__proto__":{"admin":true}}';

      const ingestRes = await sendRawPost(port, '/api/notifications/ingest', rawWithPhysicalNewlines);
      expect(ingestRes.status).toBe(200);
      expect(ingestRes.body.ok).toBe(true);
      expect(ingestRes.body.receivedBody).toEqual({
        notificationText: 'Banca Imola: Addebito 24,90 EUR presso Farmacia',
        appName: 'Banca Imola',
        payer: 'partner',
      });

      const oversizedPayload = JSON.stringify({
        notificationText: 'A'.repeat(35 * 1024),
        appName: 'MacroDroid',
      });
      const oversizedRes = await sendRawPost(port, '/api/notifications/ingest', oversizedPayload);
      expect(oversizedRes.status).toBe(413);
      expect(oversizedRes.body).toEqual({ error: 'Payload della richiesta troppo grande.' });

      const brokenIngestRes = await sendRawPost(
        port,
        '/api/notifications/ingest',
        '{"notificationText":"rotto'
      );
      expect(brokenIngestRes.status).toBe(400);
      expect(brokenIngestRes.body).toEqual({ error: 'Corpo JSON della richiesta non valido.' });

      const otherRouteRes = await sendRawPost(port, '/api/other', rawWithPhysicalNewlines);
      expect(otherRouteRes.status).toBe(400);
      expect(otherRouteRes.body).toEqual({ error: 'Corpo JSON della richiesta non valido.' });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it('restituisce 200 OK (ignored: true) per webhook MacroDroid autenticati corrotti o vuoti e 400 per richieste PWA non-webhook', async () => {
    const TEST_WEBHOOK_SECRET = 'macrodroid-super-secret-value-123456';
    vi.resetModules();
    vi.doMock('../server/config', async () => {
      const actual = await vi.importActual<typeof import('../server/config')>('../server/config');
      return {
        ...actual,
        WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      };
    });
    vi.doMock('../server/services/gemini', () => ({
      generateContentWithFallback: vi.fn(),
      hasGeminiApiKey: () => false,
    }));

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const {
      NOTIFICATION_INGEST_BODY_LIMIT: mockedLimit,
      parseTolerantNotificationBodyMiddleware: mockedBodyMiddleware,
    } = await import('../server/app');
    const { postIngestNotificationController } = await import(
      '../server/controllers/notifications.controller'
    );
    const { requireNotificationAuth } = await import('../server/middleware/auth');

    const testApp = express();
    testApp.post(
      '/api/notifications/ingest',
      express.text({
        type: ['application/json', 'application/*+json'],
        limit: mockedLimit,
      }),
      mockedBodyMiddleware
    );
    testApp.use(express.json({ limit: '15mb', strict: true }));
    testApp.post(
      '/api/notifications/ingest',
      requireNotificationAuth,
      postIngestNotificationController
    );
    testApp.use(
      (
        err: { type?: string; status?: number; statusCode?: number } | null,
        _req: Request,
        res: Response,
        _next: NextFunction
      ) => {
        if (err?.type === 'entity.too.large' || err?.status === 413 || err?.statusCode === 413) {
          return res.status(413).json({ error: 'Payload della richiesta troppo grande.' });
        }
        if (err instanceof SyntaxError || err?.type === 'entity.parse.failed') {
          return res.status(400).json({ error: 'Corpo JSON della richiesta non valido.' });
        }
        return res.status(500).json({ error: 'Errore interno del server.' });
      }
    );

    const server = await new Promise<http.Server>((resolve) => {
      const s = testApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const { port } = server.address() as AddressInfo;
      const expectedIgnoredPayload = {
        success: true,
        isExpense: false,
        persisted: false,
        ignored: true,
        reason: 'invalid_or_empty_webhook_payload',
        modelUsed: 'filtro-deterministico-locale',
        fallbackUsed: false,
        deduplicated: false,
      };

      // 1) JSON irrecuperabile con secret valido -> 200 OK (svuota coda MacroDroid)
      const brokenBody = '{"notificationText":"SEGRETO_BODY_NON_LOGGATO';
      const malformedWebhookRes = await sendRawPost(port, '/api/notifications/ingest', brokenBody, {
        'x-duospend-secret': TEST_WEBHOOK_SECRET,
      });
      expect(malformedWebhookRes.status).toBe(200);
      expect(malformedWebhookRes.body).toEqual(expectedIgnoredPayload);

      // 2) notificationText vuoto o svuotato dopo sanitizePromptInput con secret valido -> 200 OK
      const emptyTextWebhookRes = await sendRawPost(
        port,
        '/api/notifications/ingest',
        JSON.stringify({ notificationText: '   \n\t  ', appName: 'MacroDroid' }),
        { 'x-duospend-secret': TEST_WEBHOOK_SECRET }
      );
      expect(emptyTextWebhookRes.status).toBe(200);
      expect(emptyTextWebhookRes.body).toEqual(expectedIgnoredPayload);

      const sanitizedEmptyWebhookRes = await sendRawPost(
        port,
        '/api/notifications/ingest',
        JSON.stringify({ notificationText: '===<script>alert(1)</script>"""', appName: 'MacroDroid' }),
        { 'x-duospend-secret': TEST_WEBHOOK_SECRET }
      );
      expect(sanitizedEmptyWebhookRes.status).toBe(200);
      expect(sanitizedEmptyWebhookRes.body).toEqual(expectedIgnoredPayload);

      // 3) payer non valido su webhook autenticato -> fallback sicuro su 'user' (200 OK)
      const invalidPayerWebhookRes = await sendRawPost(
        port,
        '/api/notifications/ingest',
        JSON.stringify({
          notificationText: 'Google Pay: Pagamento di 9,50 EUR presso Bar Roma',
          appName: 'Google Pay',
          payer: 'RAW_INVALID_PAYER_SHOULD_NOT_LOG',
          persist: false,
        }),
        { 'x-duospend-secret': TEST_WEBHOOK_SECRET }
      );
      expect(invalidPayerWebhookRes.status).toBe(200);
      expect(invalidPayerWebhookRes.body.success).toBe(true);
      expect(invalidPayerWebhookRes.body.isExpense).toBe(true);
      expect((invalidPayerWebhookRes.body.expense as { payer?: string })?.payer).toBe('user');

      // 4) I warning non devono mai contenere il body, il segreto o il payer grezzo
      const loggedWarnings = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(loggedWarnings).not.toContain(TEST_WEBHOOK_SECRET);
      expect(loggedWarnings).not.toContain('SEGRETO_BODY_NON_LOGGATO');
      expect(loggedWarnings).not.toContain('RAW_INVALID_PAYER_SHOULD_NOT_LOG');

      // 5) Senza webhook secret valido, JSON rotto continua a restituire 400
      const unauthBrokenRes = await sendRawPost(port, '/api/notifications/ingest', brokenBody);
      expect(unauthBrokenRes.status).toBe(400);
      expect(unauthBrokenRes.body).toEqual({ error: 'Corpo JSON della richiesta non valido.' });

      // 6) Chiamata interattiva PWA (senza x-duospend-secret) con payload vuoto o spoof __malformedWebhookPayload -> 400
      const jsonMock = vi.fn();
      const statusMock = vi.fn(() => ({ json: jsonMock }));
      await postIngestNotificationController(
        {
          body: { __malformedWebhookPayload: true },
          get: (name: string) =>
            name.toLowerCase() === 'content-type' ? 'application/json' : undefined,
        } as unknown as Request,
        { status: statusMock, json: jsonMock } as unknown as Response
      );
      expect(statusMock).toHaveBeenCalledWith(400);
      expect(jsonMock).toHaveBeenCalledWith({ error: 'notificationText mancante.' });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
