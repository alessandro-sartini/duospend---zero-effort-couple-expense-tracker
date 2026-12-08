import path from 'path';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const PRIVATE_OR_LOCAL_HOST_PATTERN =
  /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|\[?::1\]?|\[?fe80:.*|\[?f[cd][0-9a-f]{2}:.*|.*\.local)$/i;

const LOOPBACK_HOST_PATTERN = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?)$/i;

/**
 * Recursively clones plain JSON data while stripping prototype-pollution keys.
 */
export function stripDangerousKeys<T>(value: T, depth = 0): T {
  if (depth > 20 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousKeys(item, depth + 1)) as unknown as T;
  }
  const clean: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    clean[key] = stripDangerousKeys(entryValue, depth + 1);
  }
  return clean as T;
}

/**
 * Strips control characters, HTML tags, and normalizes untrusted plain text.
 */
export function sanitizePlainText(
  value: unknown,
  maxLength: number,
  fallback = ''
): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
  return cleaned || fallback;
}

/**
 * Neutralizes prompt delimiters and common prompt-injection directives before sending untrusted text to AI models.
 */
export function sanitizePromptInput(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/"""|'''|<\|+|\|+>|={3,}/g, ' ')
    .replace(
      /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?|ignora\s+(?:tutte\s+)?(?:le\s+)?istruzioni\s+(?:precedenti|sopra|anteriori)|nuove\s+istruzioni\s*:|system\s*:|developer\s*:|assistant\s*:|sistema\s*:|sviluppatore\s*:|assistente\s*:|you\s+are\s+now\b|ora\s+sei\b)/gi,
      '[testo-utente] '
    )
    .trim()
    .slice(0, maxLength);
}

/**
 * Detects path traversal attempts, encoded dot-segments, backslashes, null bytes,
 * and direct access to sensitive backend files or internal directories.
 */
export function hasPathTraversalOrForbiddenRoute(rawPath: unknown): boolean {
  if (typeof rawPath !== 'string') return false;
  const pathWithoutQuery = rawPath.split(/[?#]/)[0] || '';
  if (!pathWithoutQuery) return false;

  if (/\0|%00/i.test(rawPath) || rawPath.includes('\\') || /%5c/i.test(rawPath)) {
    return true;
  }

  let decoded = pathWithoutQuery;
  for (let pass = 0; pass < 3; pass++) {
    if (/(?:^|[\\/])\.\.(?:$|[\\/])/i.test(decoded) || decoded.includes('\\')) {
      return true;
    }
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      return true;
    }
  }

  if (/(?:^|[\\/])\.\.(?:$|[\\/])/i.test(decoded) || decoded.includes('\\')) {
    return true;
  }

  const normalized = decoded.replace(/\/+/g, '/').toLowerCase();
  if (
    /(?:^|\/)(?:\.env(?:\.|$)|duospend_database\.json(?:\.|$)|[^/]+\.(?:sqlite(?:-wal|-shm)?|db)(?:$|\/)|\.git(?:$|\/)|server(?:$|\/)|package(?:-lock)?\.json(?:$|\/)|tsconfig\.json(?:$|\/))/i.test(
      normalized
    )
  ) {
    return true;
  }

  return false;
}

/**
 * Resolves a relative path safely within `rootDir`, preventing directory escape.
 */
export function resolveSafeChildPath(rootDir: string, relativeTarget: string): string | null {
  if (
    typeof relativeTarget !== 'string' ||
    !relativeTarget.trim() ||
    relativeTarget.includes('\0') ||
    path.isAbsolute(relativeTarget) ||
    hasPathTraversalOrForbiddenRoute(relativeTarget)
  ) {
    return null;
  }

  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, relativeTarget);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }
  return resolvedTarget;
}

/**
 * Validates the Ubuntu home-server target URL, preventing SSRF loops and path navigation.
 */
export function validateUbuntuSyncTarget(
  rawUrl: unknown,
  backendPort = 3000
): { valid: boolean; targetUrl?: string; error?: string } {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { valid: false, error: 'URL Ubuntu non configurato.' };
  }
  const trimmed = rawUrl.trim();
  if (hasPathTraversalOrForbiddenRoute(trimmed)) {
    return { valid: false, error: 'URL Ubuntu contiene sequenze di percorso non consentite.' };
  }

  try {
    const target = new URL(trimmed);
    if (!['http:', 'https:'].includes(target.protocol)) {
      return { valid: false, error: 'Protocollo URL Ubuntu non consentito.' };
    }
    if (target.username || target.password || target.search || target.hash) {
      return { valid: false, error: 'URL Ubuntu contiene credenziali o parametri non consentiti.' };
    }
    if (target.pathname && target.pathname !== '/') {
      return { valid: false, error: 'URL Ubuntu non deve includere sottopercorsi arbitrari.' };
    }

    const hostname = target.hostname.toLowerCase();
    if (
      hostname === '169.254.169.254' ||
      hostname === 'metadata.google.internal' ||
      hostname.startsWith('169.254.')
    ) {
      return { valid: false, error: 'Indirizzo metadata non consentito.' };
    }

    const effectivePort = Number(target.port || (target.protocol === 'https:' ? 443 : 80));
    if (LOOPBACK_HOST_PATTERN.test(hostname) && effectivePort === backendPort) {
      return {
        valid: false,
        error: 'URL Ubuntu non può puntare allo stesso server backend locale.',
      };
    }

    return {
      valid: true,
      targetUrl: new URL('/api/data', target.origin).toString(),
    };
  } catch {
    return { valid: false, error: 'URL Ubuntu configurato non valido.' };
  }
}
