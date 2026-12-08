import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WhatsNewModal } from '../src/components/ui/WhatsNewModal';
import { CURRENT_RELEASE_NOTE, shouldShowWhatsNewModal } from '../src/constants/releaseNotes';
import { loadLastSeenAppVersion, saveLastSeenAppVersion } from '../src/services/storage';
import { formatServerVersionLabel, getAppVersionInfo } from '../server/version';
import { APP_VERSION, formatAppVersionLabel } from '../src/services/version';

describe('Versionamento applicativo SemVer e modale Novità', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('espone una versione SemVer valida coerente con package.json, CHANGELOG e releaseNotes', () => {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      name: string;
      version: string;
    };

    expect(pkg.name).toBe('duospend');
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);

    const serverInfo = getAppVersionInfo();
    expect(serverInfo.name).toBe('duospend');
    expect(serverInfo.version).toBe(pkg.version);
    expect(serverInfo.buildSha.length).toBeGreaterThan(0);
    expect(formatServerVersionLabel(serverInfo)).toContain(`v${pkg.version}`);

    expect(APP_VERSION).toBe(pkg.version);
    expect(formatAppVersionLabel()).toContain(`v${pkg.version}`);
    expect(CURRENT_RELEASE_NOTE.version).toBe(pkg.version);

    const changelog = fs.readFileSync(path.resolve(process.cwd(), 'CHANGELOG.md'), 'utf8');
    expect(changelog).toContain(`## [${pkg.version}]`);
  });

  it('mostra il riepilogo novità una sola volta per versione e lo rende accessibile in UI', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });

    expect(shouldShowWhatsNewModal(APP_VERSION, loadLastSeenAppVersion())).toBe(true);
    expect(shouldShowWhatsNewModal(APP_VERSION, '1.2.0')).toBe(true);

    saveLastSeenAppVersion(APP_VERSION);
    expect(loadLastSeenAppVersion()).toBe(APP_VERSION);
    expect(shouldShowWhatsNewModal(APP_VERSION, loadLastSeenAppVersion())).toBe(false);

    const html = renderToStaticMarkup(
      React.createElement(WhatsNewModal, {
        isOpen: true,
        onClose: () => {},
      })
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('Novità in DuoSpend');
    expect(html).toContain(`v${CURRENT_RELEASE_NOTE.version}`);
    expect(html).toContain(CURRENT_RELEASE_NOTE.headline);
    expect(html).toContain('Perfetto, inizia');
  });
});
