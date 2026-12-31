import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { mockRegisterSchemesAsPrivileged, mockHandle, mockIsReady } = vi.hoisted(() => ({
  mockRegisterSchemesAsPrivileged: vi.fn(),
  mockHandle: vi.fn(),
  mockIsReady: vi.fn(() => false),
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    isReady: mockIsReady,
    getPath: () => '/mock/path',
  },
  protocol: {
    registerSchemesAsPrivileged: mockRegisterSchemesAsPrivileged,
  },
  session: {
    defaultSession: {
      protocol: {
        handle: mockHandle,
      },
    },
  },
}));

import {
  ROA_ASSET_SCHEME,
  ROA_ASSET_PRIVILEGES,
  parseRoaAssetRequest,
  createRoaAssetHandler,
  registerRoaAssetScheme,
  installRoaAssetProtocolHandler,
} from '../../src/main/services/character-asset-protocol';
import { CharacterRegistry } from '../../src/main/services/character-registry';
import { SettingsStore } from '../../src/main/services/settings-store';
import type Database from 'better-sqlite3';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const tempDirs: string[] = [];
function makeTempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roa-proto-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  mockRegisterSchemesAsPrivileged.mockClear();
  mockHandle.mockClear();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createMockStore(): SettingsStore {
  const data = new Map<string, { key: string; value_json: string; updated_at: number }>();
  const db = {
    prepare: (sql: string) => {
      if (sql.includes('SELECT key, value_json FROM settings')) {
        return { all: () => Array.from(data.values()) };
      }
      if (sql.includes('INSERT INTO settings')) {
        return {
          run: (key: string, value_json: string, updated_at: number) => {
            data.set(key, { key, value_json, updated_at });
            return { changes: 1 };
          },
        };
      }
      if (sql.includes('SELECT value_json FROM settings WHERE key = ?')) {
        return { get: (key: string) => data.get(key) };
      }
      return { run: () => ({ changes: 1 }), get: () => undefined, all: () => [] };
    },
  } as unknown as Database.Database;
  return new SettingsStore(db);
}

describe('parseRoaAssetRequest (URL & Attack Cases)', () => {
  it('accepts valid PNG and WebP GET/HEAD requests', () => {
    expect(parseRoaAssetRequest({ url: 'roa-asset://roa-cat/preview.png', method: 'GET' })).toEqual({
      ok: true,
      method: 'GET',
      characterId: 'roa-cat',
      fileName: 'preview.png',
      mimeType: 'image/png',
    });

    expect(parseRoaAssetRequest({ url: 'roa-asset://roa-bunny/idle.webp', method: 'HEAD' })).toEqual({
      ok: true,
      method: 'HEAD',
      characterId: 'roa-bunny',
      fileName: 'idle.webp',
      mimeType: 'image/webp',
    });
  });

  it.each([
    ['manifest file request', 'roa-asset://roa-cat/manifest.json', 'GET', 403],
    ['unsupported extension .svg', 'roa-asset://roa-cat/preview.svg', 'GET', 403],
    ['unsupported extension .js', 'roa-asset://roa-cat/hack.js', 'GET', 403],
    ['path traversal ..', 'roa-asset://roa-cat/../secret.png', 'GET', 403],
    ['encoded traversal %2e%2e', 'roa-asset://roa-cat/%2e%2e/secret.png', 'GET', 403],
    ['encoded forward slash %2f', 'roa-asset://roa-cat/sub%2fidle.png', 'GET', 403],
    ['encoded backslash %5c', 'roa-asset://roa-cat/sub%5cidle.png', 'GET', 403],
    ['literal backslash', 'roa-asset://roa-cat/sub\\idle.png', 'GET', 403],
    ['null byte literal', 'roa-asset://roa-cat/idle.png\0.txt', 'GET', 403],
    ['null byte encoded', 'roa-asset://roa-cat/idle.png%00.txt', 'GET', 403],
    ['multiple path segments', 'roa-asset://roa-cat/a/idle.png', 'GET', 403],
    ['query string', 'roa-asset://roa-cat/idle.png?v=1', 'GET', 400],
    ['fragment', 'roa-asset://roa-cat/idle.png#top', 'GET', 400],
    ['empty filename', 'roa-asset://roa-cat/', 'GET', 400],
    ['missing slash', 'roa-asset://roa-cat', 'GET', 400],
    ['credentials in authority', 'roa-asset://user:pass@roa-cat/idle.png', 'GET', 400],
    ['port in authority', 'roa-asset://roa-cat:8080/idle.png', 'GET', 400],
    ['invalid character id', 'roa-asset://bad_id/idle.png', 'GET', 400],
    ['wrong scheme', 'file:///etc/passwd', 'GET', 400],
    ['wrong HTTP method POST', 'roa-asset://roa-cat/idle.png', 'POST', 405],
    ['wrong HTTP method DELETE', 'roa-asset://roa-cat/idle.png', 'DELETE', 405],
  ])('rejects %s', (_label, url, method, expectedStatus) => {
    const res = parseRoaAssetRequest({ url, method });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(expectedStatus);
    }
  });
});

describe('createRoaAssetHandler (Registry, MIME, Containment & Errors)', () => {
  function setupRegistry(): { root: string; registry: CharacterRegistry } {
    const root = makeTempRoot();

    // Synthetic roa-cat (PNG)
    const catDir = path.join(root, 'roa-cat');
    fs.mkdirSync(catDir, { recursive: true });
    fs.writeFileSync(path.join(catDir, 'preview.png'), TINY_PNG);
    fs.writeFileSync(path.join(catDir, 'idle.png'), TINY_PNG);
    fs.writeFileSync(path.join(catDir, 'unlisted.png'), TINY_PNG);
    fs.writeFileSync(
      path.join(catDir, 'manifest.json'),
      JSON.stringify({
        id: 'roa-cat',
        name: 'Roa Cat',
        version: '1.0.0',
        description: 'Synthetic cat fixture',
        preview: 'preview.png',
        animations: {
          idle: { file: 'idle.png', frames: 1, frameRate: 4, loop: true },
          missing: { file: 'missing.png', frames: 1, frameRate: 4, loop: true },
        },
        moods: ['idle'],
      })
    );

    // Synthetic roa-bunny (WebP fixture bytes)
    const bunnyDir = path.join(root, 'roa-bunny');
    fs.mkdirSync(bunnyDir, { recursive: true });
    const webpFixture = fs.readFileSync(
      path.join(__dirname, '../fixtures/character-assets/synthetic-webp-fixture/preview.webp')
    );
    fs.writeFileSync(path.join(bunnyDir, 'preview.webp'), webpFixture);
    fs.writeFileSync(
      path.join(bunnyDir, 'manifest.json'),
      JSON.stringify({
        id: 'roa-bunny',
        name: 'Roa Bunny',
        version: '2.0.0',
        schemaVersion: 2,
        author: 'Synthetic Fixture',
        license: 'Test-Only',
        description: 'Synthetic bunny fixture',
        preview: 'preview.webp',
        sprite: {
          frameWidth: 64,
          frameHeight: 64,
          pixelRatio: 2,
          layout: 'horizontal',
          anchor: { x: 0.5, y: 0.92 },
          defaultFacing: 'right',
        },
        supportedMoods: ['idle'],
        animations: {
          idle: { file: 'preview.webp', frames: 1, frameRate: 4, loop: true },
        },
      })
    );

    return { root, registry: new CharacterRegistry(createMockStore(), root) };
  }

  it('serves allowlisted PNG and WebP assets with exact MIME and cache headers', async () => {
    const { registry } = setupRegistry();
    const handler = createRoaAssetHandler(registry);

    const catRes = await handler(new Request('roa-asset://roa-cat/preview.png'));
    expect(catRes.status).toBe(200);
    expect(catRes.headers.get('Content-Type')).toBe('image/png');
    expect(catRes.headers.get('Cache-Control')).toBe('private, max-age=3600');
    expect(catRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect((await catRes.arrayBuffer()).byteLength).toBe(TINY_PNG.byteLength);

    const bunnyRes = await handler(new Request('roa-asset://roa-bunny/preview.webp'));
    expect(bunnyRes.status).toBe(200);
    expect(bunnyRes.headers.get('Content-Type')).toBe('image/webp');
    expect((await bunnyRes.arrayBuffer()).byteLength).toBeGreaterThan(0);

    const headRes = await handler(new Request('roa-asset://roa-cat/preview.png', { method: 'HEAD' }));
    expect(headRes.status).toBe(200);
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);
  });

  it('returns 404 for unknown character or missing file without leaking paths', async () => {
    const { root, registry } = setupRegistry();
    const handler = createRoaAssetHandler(registry);

    const unknown = await handler(new Request('roa-asset://unknown-pet/preview.png'));
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).not.toContain(root);

    const missing = await handler(new Request('roa-asset://roa-cat/missing.png'));
    expect(missing.status).toBe(404);
    expect(await missing.text()).not.toContain(root);
  });

  it('returns 403 for unlisted files and manifest.json', async () => {
    const { registry } = setupRegistry();
    const handler = createRoaAssetHandler(registry);

    const unlisted = await handler(new Request('roa-asset://roa-cat/unlisted.png'));
    expect(unlisted.status).toBe(403);

    const manifest = await handler(new Request('roa-asset://roa-cat/manifest.json'));
    expect(manifest.status).toBe(403);
  });

  it('rejects symlinks pointing outside the character directory', async () => {
    const root = makeTempRoot();
    const outsideFile = path.join(root, 'outside-secret.png');
    fs.writeFileSync(outsideFile, TINY_PNG);

    const charDir = path.join(root, 'link-pet');
    fs.mkdirSync(charDir, { recursive: true });
    const linkPath = path.join(charDir, 'preview.png');

    try {
      fs.symlinkSync(outsideFile, linkPath, 'file');
    } catch {
      // Windows without Developer Mode / symlink privilege: verify containment mock instead
      const reg = new CharacterRegistry(createMockStore(), root);
      const res = reg.resolveAllowedAssetPath('link-pet', 'preview.png');
      expect(res.ok).toBe(false);
      return;
    }

    fs.writeFileSync(
      path.join(charDir, 'manifest.json'),
      JSON.stringify({
        id: 'link-pet',
        name: 'Link Pet',
        version: '1.0.0',
        description: 'Symlink escape attempt',
        preview: 'preview.png',
        animations: { idle: { file: 'preview.png', frames: 1, frameRate: 4, loop: true } },
        moods: ['idle'],
      })
    );

    const reg = new CharacterRegistry(createMockStore(), root);
    const handler = createRoaAssetHandler(reg);
    const res = await handler(new Request('roa-asset://link-pet/preview.png'));
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(outsideFile);
  });

  it('handles unexpected file read errors safely without leaking filesystem paths', async () => {
    const handler = createRoaAssetHandler({
      resolveAllowedAssetPath: () => ({
        ok: true,
        fullPath: path.join(os.tmpdir(), 'definitely-does-not-exist-roa-secret.png'),
      }),
    });

    const res = await handler(new Request('roa-asset://roa-cat/preview.png'));
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).not.toContain('definitely-does-not-exist');
  });
});

describe('Electron Scheme & Handler Registration Guards', () => {
  it('registers roa-asset scheme once before ready with minimal privileges (no bypassCSP or corsEnabled)', () => {
    mockIsReady.mockReturnValue(false);
    registerRoaAssetScheme();
    registerRoaAssetScheme(); // idempotent

    expect(mockRegisterSchemesAsPrivileged).toHaveBeenCalledTimes(1);
    expect(mockRegisterSchemesAsPrivileged).toHaveBeenCalledWith([
      {
        scheme: ROA_ASSET_SCHEME,
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
        },
      },
    ]);
    expect(ROA_ASSET_PRIVILEGES).not.toHaveProperty('bypassCSP');
    expect(ROA_ASSET_PRIVILEGES).not.toHaveProperty('corsEnabled');
  });

  it('refuses to install handler before ready and prevents duplicate registration on the same session', () => {
    const { registry } = (() => {
      const root = makeTempRoot();
      return { registry: new CharacterRegistry(createMockStore(), root) };
    })();

    mockIsReady.mockReturnValue(false);
    expect(() => installRoaAssetProtocolHandler(registry)).toThrow(/before app is ready/);

    mockIsReady.mockReturnValue(true);
    const fakeSession = { protocol: { handle: mockHandle } } as unknown as Electron.Session;
    installRoaAssetProtocolHandler(registry, fakeSession);
    installRoaAssetProtocolHandler(registry, fakeSession);

    expect(mockHandle).toHaveBeenCalledTimes(1);
    expect(mockHandle).toHaveBeenCalledWith(ROA_ASSET_SCHEME, expect.any(Function));
  });
});
