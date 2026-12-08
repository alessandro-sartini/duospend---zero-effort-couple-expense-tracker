import { APP_BUILD_SHA, APP_VERSION } from './version';

export const PWA_RELOAD_GUARD_STORAGE_KEY = 'duospend_pwa_reload_guard_v1';
export const PWA_RELOAD_COOLDOWN_MS = 60_000;
export const PWA_UPDATE_CHECK_THROTTLE_MS = 20_000;

export interface ServerHealthVersion {
  version?: unknown;
  buildSha?: unknown;
}

interface ReloadGuardRecord {
  targetKey: string;
  timestamp: number;
}

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const REAL_SHA_PATTERN = /^[0-9a-f]{7,12}$/i;

let activeRegistration: ServiceWorkerRegistration | null = null;
let lastUpdateCheckAt = 0;
let isReloading = false;
let isInitialized = false;

export function resetPwaUpdateStateForTests(): void {
  activeRegistration = null;
  lastUpdateCheckAt = 0;
  isReloading = false;
  isInitialized = false;
}

export function isRealCommitSha(value: unknown): value is string {
  return typeof value === 'string' && REAL_SHA_PATTERN.test(value.trim());
}

/**
 * Compares the running client bundle version/SHA against `/api/health`.
 * Ignores non-commit placeholders such as `'local'` or `'unknown'`.
 */
export function isClientBundleOutdated(
  client: { version: string; buildSha: string },
  server: ServerHealthVersion
): boolean {
  if (
    typeof server.version === 'string' &&
    SEMVER_PATTERN.test(server.version.trim()) &&
    server.version.trim() !== client.version.trim()
  ) {
    return true;
  }

  if (
    isRealCommitSha(client.buildSha) &&
    isRealCommitSha(server.buildSha) &&
    client.buildSha.trim().toLowerCase() !== server.buildSha.trim().toLowerCase()
  ) {
    return true;
  }

  return false;
}

function readReloadGuard(): ReloadGuardRecord | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(PWA_RELOAD_GUARD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ReloadGuardRecord>;
    if (
      typeof parsed?.targetKey === 'string' &&
      typeof parsed?.timestamp === 'number' &&
      Number.isFinite(parsed.timestamp)
    ) {
      return { targetKey: parsed.targetKey, timestamp: parsed.timestamp };
    }
    return null;
  } catch {
    return null;
  }
}

export function canTriggerForcedPwaReload(targetKey: string, nowMs = Date.now()): boolean {
  if (isReloading || !targetKey) return false;
  const previous = readReloadGuard();
  if (
    previous &&
    previous.targetKey === targetKey &&
    nowMs - previous.timestamp < PWA_RELOAD_COOLDOWN_MS
  ) {
    return false;
  }
  return true;
}

export function recordForcedPwaReload(targetKey: string, nowMs = Date.now()): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(
      PWA_RELOAD_GUARD_STORAGE_KEY,
      JSON.stringify({ targetKey, timestamp: nowMs })
    );
  } catch {
    // sessionStorage may be unavailable in restricted browser contexts
  }
}

async function purgeStaticShellCaches(): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith('duospend-shell-'))
        .map((key) => caches.delete(key))
    );
  } catch {
    // Ignore Cache Storage errors during reload
  }
}

/**
 * Purges static app-shell caches and forces a full browser reload, guarded against reload loops.
 */
export async function forcePwaReload(
  targetKey: string,
  options?: { nowMs?: number; onReload?: () => void }
): Promise<boolean> {
  const nowMs = options?.nowMs ?? Date.now();
  if (!canTriggerForcedPwaReload(targetKey, nowMs)) {
    return false;
  }

  isReloading = true;
  recordForcedPwaReload(targetKey, nowMs);
  await purgeStaticShellCaches();

  if (options?.onReload) {
    options.onReload();
  } else if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
    window.location.reload();
  }
  return true;
}

/**
 * Checks `/api/health` with `cache: 'no-store'` and triggers a forced PWA reload if the server
 * runs a newer version or commit SHA than the active client bundle.
 */
export async function checkServerVersionAndForceUpdate(options?: {
  force?: boolean;
  clientVersion?: string;
  clientBuildSha?: string;
  nowMs?: number;
  onReload?: () => void;
}): Promise<boolean> {
  const isDev = Boolean(
    (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV
  );
  if (isDev && !options?.force) {
    return false;
  }

  const nowMs = options?.nowMs ?? Date.now();
  if (!options?.force && nowMs - lastUpdateCheckAt < PWA_UPDATE_CHECK_THROTTLE_MS) {
    return false;
  }
  lastUpdateCheckAt = nowMs;

  if (typeof fetch !== 'function') {
    return false;
  }

  try {
    const response = await fetch('/api/health', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!response.ok) return false;

    const serverInfo = (await response.json()) as ServerHealthVersion;
    const clientInfo = {
      version: options?.clientVersion ?? APP_VERSION,
      buildSha: options?.clientBuildSha ?? APP_BUILD_SHA,
    };

    if (!isClientBundleOutdated(clientInfo, serverInfo)) {
      return false;
    }

    if (activeRegistration) {
      void activeRegistration.update().catch(() => {});
    }

    const serverVersion =
      typeof serverInfo.version === 'string' && serverInfo.version.trim()
        ? serverInfo.version.trim()
        : 'updated';
    const serverSha =
      typeof serverInfo.buildSha === 'string' && serverInfo.buildSha.trim()
        ? serverInfo.buildSha.trim()
        : 'unknown';

    return await forcePwaReload(`${serverVersion}@${serverSha}`, {
      nowMs,
      onReload: options?.onReload,
    });
  } catch {
    return false;
  }
}

/**
 * Triggers both Service Worker update discovery and `/api/health` version comparison.
 */
export async function checkForPwaUpdate(force = false): Promise<boolean> {
  if (activeRegistration) {
    void activeRegistration.update().catch(() => {});
  }
  return checkServerVersionAndForceUpdate({ force });
}

function attachWorkerUpdateListeners(registration: ServiceWorkerRegistration): void {
  if (registration.waiting && navigator.serviceWorker.controller) {
    registration.waiting.postMessage({ type: 'SKIP_WAITING' });
  }

  registration.addEventListener('updatefound', () => {
    const installing = registration.installing;
    if (!installing) return;
    installing.addEventListener('statechange', () => {
      if (installing.state === 'installed' && navigator.serviceWorker.controller) {
        installing.postMessage({ type: 'SKIP_WAITING' });
      }
    });
  });
}

/**
 * Registers the Service Worker with `updateViaCache: 'none'`, forces immediate activation
 * and reload on updates, and re-checks version whenever the standalone PWA returns to foreground.
 */
export function initPwaAutoUpdate(config: {
  swUrl: string;
  scope: string;
  updateViaCache: ServiceWorkerUpdateViaCache;
}): void {
  if (typeof window === 'undefined' || isInitialized) return;
  isInitialized = true;

  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault?.();
    void forcePwaReload('vite-preload-error');
  });

  if ('serviceWorker' in navigator) {
    let hadInitialController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadInitialController) {
        void forcePwaReload('sw-controllerchange');
      } else {
        hadInitialController = true;
      }
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register(config.swUrl, {
          scope: config.scope,
          updateViaCache: config.updateViaCache,
        })
        .then((registration) => {
          activeRegistration = registration;
          attachWorkerUpdateListeners(registration);
          void registration.update().catch(() => {});
          void checkServerVersionAndForceUpdate({ force: true });
        })
        .catch((error) => {
          console.warn('Service worker registration skipped:', error);
        });
    });
  } else {
    window.addEventListener('load', () => {
      void checkServerVersionAndForceUpdate({ force: true });
    });
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void checkForPwaUpdate();
      }
    });
  }

  window.addEventListener('pageshow', (event) => {
    if ((event as PageTransitionEvent).persisted) {
      void checkForPwaUpdate(true);
    }
  });

  window.addEventListener('online', () => {
    void checkForPwaUpdate();
  });
}
