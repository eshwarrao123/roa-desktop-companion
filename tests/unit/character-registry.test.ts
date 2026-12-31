import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/mock/path',
  },
}));

import { CharacterRegistry } from '../../src/main/services/character-registry';
import { SettingsStore } from '../../src/main/services/settings-store';
import type Database from 'better-sqlite3';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function createMockSettingsStore(): {
  store: SettingsStore;
  tableData: Map<string, { key: string; value_json: string; updated_at: number }>;
} {
  const tableData = new Map<string, { key: string; value_json: string; updated_at: number }>();
  const mockDb = {
    prepare: (sql: string) => {
      if (sql.includes('SELECT key, value_json FROM settings')) {
        return { all: () => Array.from(tableData.values()) };
      }
      if (sql.includes('INSERT INTO settings')) {
        return {
          run: (key: string, value_json: string, updated_at: number) => {
            tableData.set(key, { key, value_json, updated_at });
            return { changes: 1 };
          },
        };
      }
      if (sql.includes('SELECT value_json FROM settings WHERE key = ?')) {
        return { get: (key: string) => tableData.get(key) };
      }
      return {
        run: () => ({ changes: 1 }),
        get: () => undefined,
        all: () => [],
      };
    },
  } as unknown as Database.Database;

  return { store: new SettingsStore(mockDb), tableData };
}

const tempDirs: string[] = [];
function makeTempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roa-reg-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('CharacterRegistry (Bundled Compatibility)', () => {
  let store: SettingsStore;
  let registry: CharacterRegistry;

  beforeEach(() => {
    ({ store } = createMockSettingsStore());
    registry = new CharacterRegistry(store);
  });

  it('loads bundled characters (roa-cat and roa-bunny) and tracks degraded health accurately', () => {
    const list = registry.list();
    expect(list.length).toBeGreaterThanOrEqual(2);

    const ids = list.map((c) => c.id);
    expect(ids).toContain('roa-cat');
    expect(ids).toContain('roa-bunny');

    // Bundled assets are incomplete today -> must NOT be falsely marked 'ok'
    expect(registry.getRecord('roa-cat')?.status).toBe('degraded');
    expect(registry.getRecord('roa-cat')?.missingFiles).toContain('walk.png');
    expect(registry.getRecord('roa-bunny')?.status).toBe('degraded');
    expect(registry.getRecord('roa-bunny')?.missingFiles).toContain('preview.png');
    expect(registry.getRecord('roa-cat')?.source).toBe('builtin');
    expect(registry.getRecord('roa-bunny')?.source).toBe('builtin');
  });

  it('retrieves character by ID', () => {
    expect(registry.get('roa-cat')?.name).toBe('Roa Cat');
    expect(registry.get('roa-bunny')?.name).toBe('Roa Bunny');
    expect(registry.get('unknown-character')).toBeNull();
  });

  it('returns default active character if not set', () => {
    expect(registry.getActive().id).toBe('roa-cat');
  });

  it('sets active character, persists to settings, and notifies listeners', () => {
    let notifiedChar: string | null = null;
    const unsubscribe = registry.onCharacterChanged((char) => {
      notifiedChar = char.id;
    });

    const switched = registry.setActive('roa-bunny');
    expect(switched.id).toBe('roa-bunny');
    expect(registry.getActive().id).toBe('roa-bunny');
    expect(store.get('pet.activeCharacterId')).toBe('roa-bunny');
    expect(notifiedChar).toBe('roa-bunny');
    unsubscribe();
  });

  it('throws error when setting non-existent character ID', () => {
    expect(() => registry.setActive('non-existent-id')).toThrow(
      'Character with ID "non-existent-id" not found.'
    );
  });
});

describe('CharacterRegistry (Hardened v1/v2 Loading & Diagnostics)', () => {
  it('loads valid legacy v1 manifest, normalizes in memory, and does not rewrite disk or invent attribution', () => {
    const root = makeTempRoot();
    const charDir = path.join(root, 'legacy-pet');
    fs.mkdirSync(charDir, { recursive: true });
    fs.writeFileSync(path.join(charDir, 'preview.png'), TINY_PNG);
    fs.writeFileSync(path.join(charDir, 'idle.png'), TINY_PNG);
    const rawJson = JSON.stringify({
      id: 'legacy-pet',
      name: 'Legacy Pet',
      version: '1.0.0',
      description: 'Legacy v1 pack without license.',
      preview: 'preview.png',
      source: 'imported', // untrusted manifest field — must be ignored!
      animations: {
        idle: { file: 'idle.png', frames: 2, frameRate: 4, loop: true },
      },
      moods: ['idle'],
    });
    const manifestPath = path.join(charDir, 'manifest.json');
    fs.writeFileSync(manifestPath, rawJson);

    const { store } = createMockSettingsStore();
    const reg = new CharacterRegistry(store, root);

    const rec = reg.getRecord('legacy-pet');
    expect(rec?.status).toBe('ok');
    expect(rec?.source).toBe('builtin'); // trusted registry metadata, NOT 'imported'
    expect(rec?.manifest?.originSchemaVersion).toBe(1);
    expect(rec?.manifest?.attribution.author).toBeNull();
    expect(rec?.manifest?.attribution.license).toBeNull();
    expect(rec?.manifest?.attribution.licenseResolved).toBe(false);
    expect(fs.readFileSync(manifestPath, 'utf-8')).toBe(rawJson); // never rewritten
  });

  it('loads valid strict v2 manifest cleanly', () => {
    const root = makeTempRoot();
    const charDir = path.join(root, 'valid-v2');
    fs.mkdirSync(charDir, { recursive: true });
    fs.writeFileSync(path.join(charDir, 'preview.webp'), TINY_PNG);
    fs.writeFileSync(path.join(charDir, 'idle.webp'), TINY_PNG);
    fs.writeFileSync(
      path.join(charDir, 'manifest.json'),
      JSON.stringify({
        schemaVersion: 2,
        id: 'valid-v2',
        name: 'Valid V2',
        description: 'Strict v2 pack.',
        author: 'Creator Name',
        license: 'CC-BY-4.0',
        version: '2.0.0',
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
          idle: { file: 'idle.webp', frames: 2, frameRate: 4, loop: true },
        },
      })
    );

    const { store } = createMockSettingsStore();
    const reg = new CharacterRegistry(store, root);
    const rec = reg.getRecord('valid-v2');
    expect(rec?.status).toBe('ok');
    expect(rec?.source).toBe('builtin');
    expect(rec?.manifest?.originSchemaVersion).toBe(2);
    expect(rec?.allowlistedFiles.has('preview.webp')).toBe(true);
    expect(rec?.allowlistedFiles.has('idle.webp')).toBe(true);
    expect(rec?.allowlistedFiles.has('manifest.json')).toBe(false);
  });

  it('skips malformed JSON, unsupported schemaVersion, invalid v2 manifest, and id mismatch safely', () => {
    const root = makeTempRoot();

    // 1. Malformed JSON
    fs.mkdirSync(path.join(root, 'bad-json'), { recursive: true });
    fs.writeFileSync(path.join(root, 'bad-json', 'manifest.json'), '{not valid json');

    // 2. Unsupported schemaVersion
    fs.mkdirSync(path.join(root, 'future-v9'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'future-v9', 'manifest.json'),
      JSON.stringify({ schemaVersion: 9, id: 'future-v9' })
    );

    // 3. Invalid v2 manifest (missing required fields + untrusted source)
    fs.mkdirSync(path.join(root, 'bad-v2'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'bad-v2', 'manifest.json'),
      JSON.stringify({ schemaVersion: 2, id: 'bad-v2', source: 'imported' })
    );

    // 4. ID mismatch
    fs.mkdirSync(path.join(root, 'dir-one'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'dir-one', 'manifest.json'),
      JSON.stringify({
        id: 'dir-two',
        name: 'Mismatch',
        version: '1.0.0',
        description: 'Wrong id',
        preview: 'preview.png',
        animations: { idle: { file: 'idle.png', frames: 1, frameRate: 4, loop: true } },
        moods: ['idle'],
      })
    );

    // 5. Healthy built-in fallback
    const okDir = path.join(root, 'roa-cat');
    fs.mkdirSync(okDir, { recursive: true });
    fs.writeFileSync(path.join(okDir, 'preview.png'), TINY_PNG);
    fs.writeFileSync(path.join(okDir, 'idle.png'), TINY_PNG);
    fs.writeFileSync(
      path.join(okDir, 'manifest.json'),
      JSON.stringify({
        id: 'roa-cat',
        name: 'Roa Cat',
        version: '1.0.0',
        description: 'Healthy fallback.',
        preview: 'preview.png',
        animations: { idle: { file: 'idle.png', frames: 1, frameRate: 4, loop: true } },
        moods: ['idle'],
      })
    );

    const { store } = createMockSettingsStore();
    store.set('pet.activeCharacterId', 'bad-v2');

    const reg = new CharacterRegistry(store, root);
    expect(reg.getRecord('bad-json')?.status).toBe('invalid');
    expect(reg.getRecord('future-v9')?.status).toBe('invalid');
    expect(reg.getRecord('bad-v2')?.status).toBe('invalid');
    expect(reg.getRecord('dir-one')?.status).toBe('invalid');
    expect(reg.getRecord('roa-cat')?.status).toBe('ok');

    // Invalid packs must not appear in selectable list
    expect(reg.list().map((c) => c.id)).toEqual(['roa-cat']);
    // Corrupt active ID falls back safely to healthy built-in roa-cat
    expect(reg.getActive().id).toBe('roa-cat');
    expect(() => reg.setActive('bad-v2')).toThrow();
  });

  it('tracks missing asset files as degraded', () => {
    const root = makeTempRoot();
    const charDir = path.join(root, 'partial-pack');
    fs.mkdirSync(charDir, { recursive: true });
    fs.writeFileSync(path.join(charDir, 'preview.png'), TINY_PNG);
    fs.writeFileSync(
      path.join(charDir, 'manifest.json'),
      JSON.stringify({
        id: 'partial-pack',
        name: 'Partial Pack',
        version: '1.0.0',
        description: 'Missing idle.png',
        preview: 'preview.png',
        animations: { idle: { file: 'idle.png', frames: 1, frameRate: 4, loop: true } },
        moods: ['idle'],
      })
    );

    const { store } = createMockSettingsStore();
    const reg = new CharacterRegistry(store, root);
    const rec = reg.getRecord('partial-pack');
    expect(rec?.status).toBe('degraded');
    expect(rec?.missingFiles).toEqual(['idle.png']);
  });
});
