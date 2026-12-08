import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import {
  getDeveloperPassword,
  HOST,
  isDeveloperConsoleEnabled,
  PORT,
  PROJECT_ROOT,
  WEBHOOK_SECRET,
} from './config';
import aiRoutes from './routes/ai';
import gmailRoutes from './routes/gmail';
import notificationRoutes from './routes/notifications';
import dataRoutes from './routes/data';
import devRoutes from './routes/dev';
import authRoutes from './routes/auth';
import savingsChallengesRoutes from './routes/savings-challenges';
import { hasPathTraversalOrForbiddenRoute, stripDangerousKeys } from './utils/security';
import { pruneExpiredGoogleSessions } from './services/google-auth';
import { hasValidWebhookSecret, pruneExpiredDeveloperSessions } from './middleware/auth';
import { formatServerVersionLabel, getAppVersionInfo } from './version';

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(
  helmet({
    contentSecurityPolicy: process.env.NODE_ENV === 'production'
      ? {
          directives: {
            defaultSrc: ["'self'"],
            baseUri: ["'self'"],
            objectSrc: ["'none'"],
            frameAncestors: ["'none'"],
            scriptSrc: ["'self'", 'https://accounts.google.com'],
            scriptSrcAttr: ["'none'"],
            styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
            fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
            imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
            connectSrc: [
              "'self'",
              'https://accounts.google.com',
              'https://www.googleapis.com',
              'https://*.googleapis.com',
            ],
            frameSrc: ["'self'", 'https://accounts.google.com'],
            formAction: ["'self'", 'https://accounts.google.com'],
            manifestSrc: ["'self'"],
            workerSrc: ["'self'"],
          },
        }
      : false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    hsts:
      process.env.NODE_ENV === 'production'
        ? { maxAge: 15552000, includeSubDomains: true, preload: false }
        : false,
    referrerPolicy: { policy: 'no-referrer' },
  })
);
app.use((_req, res, next) => {
  res.setHeader(
    'Permissions-Policy',
    'camera=(self), geolocation=(), microphone=(), payment=(), usb=(), bluetooth=()'
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});
app.use('/api', (req, res, next) => {
  const method = req.method.toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const hasWebhookSecret = hasValidWebhookSecret(req.get('x-duospend-secret'));
    if (!hasWebhookSecret && (req.get('sec-fetch-site') || '').toLowerCase() === 'cross-site') {
      return res.status(403).json({ error: 'Richiesta cross-site non consentita.' });
    }

    const rawProtocol = (
      req.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
      (req.secure ? 'https' : 'http')
    ).toLowerCase();
    const expectedProtocol = rawProtocol.endsWith(':') ? rawProtocol : `${rawProtocol}:`;
    const origin = req.get('origin');
    if (origin) {
      try {
        const parsed = new URL(origin);
        if (
          parsed.protocol !== expectedProtocol ||
          parsed.hostname.toLowerCase() !== req.hostname.toLowerCase()
        ) {
          return res.status(403).json({ error: 'Origine della richiesta non consentita.' });
        }
      } catch {
        return res.status(403).json({ error: 'Origine della richiesta non valida.' });
      }
    } else if (!hasWebhookSecret) {
      const referer = req.get('referer');
      if (referer) {
        try {
          const parsedReferer = new URL(referer);
          if (
            parsedReferer.protocol !== expectedProtocol ||
            parsedReferer.hostname.toLowerCase() !== req.hostname.toLowerCase()
          ) {
            return res.status(403).json({ error: 'Origine referer della richiesta non consentita.' });
          }
        } catch {
          return res.status(403).json({ error: 'Origine referer della richiesta non valida.' });
        }
      }
    }
  }
  next();
});
app.use((req, res, next) => {
  if (
    hasPathTraversalOrForbiddenRoute(req.originalUrl) ||
    hasPathTraversalOrForbiddenRoute(req.path)
  ) {
    return res.status(400).json({ error: 'Percorso richiesta non consentito.' });
  }
  return next();
});
app.use('/api', (req, res, next) => {
  const startedAt = Date.now();
  res.on('finish', () => {
    console.info(`[api] ${req.method} ${req.originalUrl.split('?')[0]} -> ${res.statusCode} (${Date.now() - startedAt}ms)`);
  });
  res.on('close', () => {
    if (!res.writableFinished) {
      console.warn(`[api] ${req.method} ${req.originalUrl.split('?')[0]} -> CLIENT_ABORTED (${Date.now() - startedAt}ms)`);
    }
  });
  next();
});
app.get('/api/health', (_req, res) => {
  const versionInfo = getAppVersionInfo();
  res.status(200).json({
    status: 'ok',
    name: versionInfo.name,
    version: versionInfo.version,
    buildSha: versionInfo.buildSha,
    buildTime: versionInfo.buildTime,
    uptime: Math.round(process.uptime()),
  });
});
export function parseTolerantNotificationJson(
  rawBody: string
): Record<string, unknown> | unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch (err) {
    if (!(err instanceof SyntaxError)) {
      throw err;
    }
    const sanitized = rawBody
      .replace(/[\r\n]+/g, ' ')
      .replace(/[\u0000-\u001F\u007F]/g, ' ');
    parsed = JSON.parse(sanitized);
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new SyntaxError('JSON body must be an object or array');
  }
  return stripDangerousKeys(parsed as Record<string, unknown> | unknown[]);
}

export const NOTIFICATION_INGEST_BODY_LIMIT = '32kb';

export function parseTolerantNotificationBodyMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  if (typeof req.body !== 'string') {
    return next();
  }
  try {
    req.body = parseTolerantNotificationJson(req.body);
    return next();
  } catch (err) {
    if (err instanceof SyntaxError && hasValidWebhookSecret(req.get('x-duospend-secret'))) {
      const contentType = req.get('content-type') || 'missing';
      console.warn(
        `[notifications/ingest-webhook-malformed] ${req.method} ${req.path} content-type="${contentType}" error="${err.message}"`
      );
      req.body = { __malformedWebhookPayload: true };
      return next();
    }
    return next(err);
  }
}

app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }));
app.post(
  '/api/notifications/ingest',
  express.text({
    type: ['application/json', 'application/*+json'],
    limit: NOTIFICATION_INGEST_BODY_LIMIT,
  }),
  parseTolerantNotificationBodyMiddleware
);
app.use(express.json({ limit: '15mb', strict: true }));
app.use((req, _res, next) => {
  if (req.body && typeof req.body === 'object') {
    req.body = stripDangerousKeys(req.body);
  }
  next();
});
app.use('/api/auth/google-code', rateLimit({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: 'draft-8', legacyHeaders: false }));
app.use('/api/auth/google-session', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false }));
app.use(authRoutes);
app.use('/api/gemini', rateLimit({ windowMs: 15 * 60 * 1000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false }));
app.use('/api/gmail/sync', rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false }));
app.use('/api/notifications', rateLimit({ windowMs: 15 * 60 * 1000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false }));
app.use('/api/data', rateLimit({ windowMs: 15 * 60 * 1000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false }));
app.use('/api/savings-challenges', rateLimit({ windowMs: 15 * 60 * 1000, limit: 80, standardHeaders: 'draft-8', legacyHeaders: false }));
app.use(aiRoutes);
app.use(gmailRoutes);
app.use(notificationRoutes);
app.use(dataRoutes);
app.use(savingsChallengesRoutes);
app.use('/api/dev', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false }));
app.use(
  '/api/auth/dev-login',
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false })
);
app.use(devRoutes);
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Endpoint API non trovato.' });
});

app.use(
  (
    err: { type?: string; status?: number; statusCode?: number; message?: string } | null,
    req: Request,
    res: Response,
    _next: NextFunction
  ) => {
    if (err?.type === 'entity.too.large' || err?.status === 413 || err?.statusCode === 413) {
      return res.status(413).json({ error: 'Payload della richiesta troppo grande.' });
    }
    if (err instanceof SyntaxError || err?.type === 'entity.parse.failed') {
      const contentType = req.get('content-type') || 'missing';
      const errMessage = err?.message || 'unknown';
      console.warn(
        `[api-json-error] ${req.method} ${req.path} content-type="${contentType}" error="${errMessage}"`
      );
      return res.status(400).json({ error: 'Corpo JSON della richiesta non valido.' });
    }
    console.error('[api-error]', err);
    return res.status(500).json({ error: 'Errore interno del server.' });
  }
);

export async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(PROJECT_ROOT, 'dist');
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, '/');
          if (
            normalized.endsWith('/sw.js') ||
            normalized.endsWith('/index.html') ||
            normalized.endsWith('/manifest.webmanifest')
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            if (normalized.endsWith('/manifest.webmanifest')) {
              res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            }
          } else if (normalized.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  if (
    process.env.NODE_ENV === 'production' &&
    WEBHOOK_SECRET &&
    (WEBHOOK_SECRET.length < 24 || /replace|changeme|example/i.test(WEBHOOK_SECRET))
  ) {
    console.warn(
      'ATTENZIONE: DUOSPEND_WEBHOOK_SECRET è debole o segnaposto. Generane uno casuale di almeno 24 caratteri.'
    );
  }

  if (
    process.env.NODE_ENV === 'production' &&
    isDeveloperConsoleEnabled() &&
    getDeveloperPassword().length < 10
  ) {
    console.warn(
      'ATTENZIONE: DUOSPEND_DEV_PASSWORD è troppo corta per la produzione (consigliati almeno 12 caratteri).'
    );
  }

  const pruneSessionInterval = setInterval(() => {
    pruneExpiredGoogleSessions();
    pruneExpiredDeveloperSessions();
  }, 5 * 60 * 1000);
  pruneSessionInterval.unref?.();

  const listenHost = process.env.NODE_ENV === 'production' ? HOST : '127.0.0.1';
  app.listen(PORT, listenHost, () => {
    console.log(
      `DuoSpend ${formatServerVersionLabel()} running at http://${listenHost}:${PORT}`
    );
  });
}
