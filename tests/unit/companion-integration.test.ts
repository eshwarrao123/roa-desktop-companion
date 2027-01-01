import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type Database from 'better-sqlite3';

let capturedTrayTemplate: Array<Record<string, unknown>> = [];

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/mock/path',
    quit: vi.fn(),
  },
  Tray: class {
    setToolTip() {}
    setContextMenu() {}
    on() {}
    destroy() {}
  },
  Menu: {
    buildFromTemplate: (template: Array<Record<string, unknown>>) => {
      capturedTrayTemplate = template;
      return { template };
    },
  },
  nativeImage: {
    createFromPath: () => ({}),
    createFromBuffer: () => ({}),
  },
}));

import { SpriteAnimator } from '../../src/renderer/src/pet/SpriteAnimator';
import { CharacterPreview } from '../../src/renderer/src/dashboard/components/ui/CharacterPreview';
import { CharacterCard } from '../../src/renderer/src/dashboard/components/CharacterCard';
import {
  CompanionSettings,
  COMPANION_MOOD_OPTIONS,
} from '../../src/renderer/src/dashboard/components/settings/CompanionSettings';
import { TrayManager, TRAY_MOOD_OPTIONS } from '../../src/main/tray';
import { CharacterRegistry } from '../../src/main/services/character-registry';
import { SettingsStore } from '../../src/main/services/settings-store';
import type { WindowManager } from '../../src/main/window-manager';
import { PET_MOODS, type NormalizedCharacterManifest } from '@shared/types/pet';
import type { RendererCharacterManifest } from '../../src/renderer/src/pet/petRendererHelpers';

function makeChar(
  id: string,
  name: string,
  packStatus: 'ok' | 'degraded' | 'invalid' = 'ok',
  previewAvailable = true
): RendererCharacterManifest {
  const normalized: NormalizedCharacterManifest = {
    originSchemaVersion: 2,
    id,
    name,
    description: `${name} test companion`,
    version: '2.0.0',
    preview: 'preview.webp',
    attribution: {
      author: 'Creator',
      license: 'CC-BY-4.0',
      authorResolved: true,
      licenseResolved: true,
    },
    sprite: {
      frameWidth: 320,
      frameHeight: 320,
      pixelRatio: 2,
      layout: 'horizontal',
      anchor: { x: 0.5, y: 0.92 },
      defaultFacing: 'right',
    },
    spriteDimensionsVerified: true,
    supportedMoods: [...PET_MOODS],
    animations: {
      idle: { file: 'idle.webp', frames: 4, frameRate: 4, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
    },
    fallbacks: {},
  };
  return {
    id,
    name,
    version: '2.0.0',
    author: 'Creator',
    description: normalized.description,
    preview: 'preview.webp',
    animations: {
      idle: { file: 'idle.webp', frames: 4, frameRate: 4, loop: true },
    },
    moods: [...PET_MOODS],
    packStatus,
    previewAvailable,
    normalized,
  };
}

function createMockSettingsStore() {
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

describe('SpriteAnimator — Manifest-Driven Integration & Extensibility', () => {
  it('maps moods, walking behavior, reminder, timer, sad, and excited states without Cat/Bunny SVGs', () => {
    const fox = makeChar('roa-fox', 'Roa Fox', 'ok', true);

    const idleHtml = renderToStaticMarkup(
      React.createElement(SpriteAnimator, {
        character: fox,
        mood: 'idle',
        behavior: 'idle',
      })
    );
    expect(idleHtml).toContain('<canvas');
    expect(idleHtml).toContain('data-animation-key="idle"');
    expect(idleHtml).not.toContain('catFur');
    expect(idleHtml).not.toContain('bunnyFur');

    const walkHtml = renderToStaticMarkup(
      React.createElement(SpriteAnimator, {
        character: fox,
        mood: 'idle',
        behavior: 'walking',
        walkDirection: -1,
      })
    );
    expect(walkHtml).toContain('data-animation-key="walking"');
    expect(walkHtml).toContain('data-flip-x="true"');

    const remindHtml = renderToStaticMarkup(
      React.createElement(SpriteAnimator, {
        character: fox,
        mood: 'reminding',
        behavior: 'interacting',
        reminderTitle: 'Stretch break',
      })
    );
    expect(remindHtml).toContain('aria-label="Roa Fox — reminding: Stretch break"');

    for (const mood of ['sad', 'excited', 'celebrating'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(SpriteAnimator, { character: fox, mood, behavior: 'idle' })
      );
      expect(html).toContain(`data-animation-key="${mood}"`);
    }
  });
});

describe('CharacterPreview & CharacterCard', () => {
  it('renders lazy-loaded roa-asset:// preview image for healthy pack including synthetic 3rd character', () => {
    const nova = makeChar('roa-nova', 'Roa Nova', 'ok', true);
    const previewHtml = renderToStaticMarkup(
      React.createElement(CharacterPreview, { character: nova, size: 120 })
    );
    expect(previewHtml).toContain('<img');
    expect(previewHtml).toContain('src="roa-asset://roa-nova/preview.webp"');
    expect(previewHtml).toContain('alt="Roa Nova companion preview"');
    expect(previewHtml).toContain('loading="lazy"');

    const cardHtml = renderToStaticMarkup(
      React.createElement(CharacterCard, {
        character: nova,
        isActive: false,
        onSelect: vi.fn(),
      })
    );
    expect(cardHtml).toContain('src="roa-asset://roa-nova/preview.webp"');
    expect(cardHtml).not.toContain('🐱');
    expect(cardHtml).not.toContain('🐰');
  });

  it('renders neutral Midnight fallback for degraded, missing-preview, or invalid packs (never placeholder art)', () => {
    const degraded = makeChar('roa-cat', 'Roa Cat', 'degraded', true);
    const missingPreview = makeChar('roa-fox', 'Roa Fox', 'ok', false);
    const invalid = makeChar('roa-bad', 'Bad Pack', 'invalid', false);

    for (const char of [degraded, missingPreview, invalid, null]) {
      const html = renderToStaticMarkup(
        React.createElement(CharacterPreview, { character: char, size: 120 })
      );
      expect(html).not.toContain('<img');
      expect(html).toContain('data-preview-fallback="true"');
      expect(html).toContain('role="img"');
    }
  });

  it('rejects unsafe preview filenames and falls back safely', () => {
    const unsafe = makeChar('roa-fox', 'Roa Fox', 'ok', true);
    unsafe.preview = '../evil.png';
    unsafe.normalized = { ...unsafe.normalized!, preview: '../evil.png' };

    const html = renderToStaticMarkup(
      React.createElement(CharacterPreview, { character: unsafe, size: 120 })
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('data-preview-fallback="true"');
  });
});

describe('CompanionSettings & System Tray Moods', () => {
  beforeEach(() => {
    capturedTrayTemplate = [];
  });

  it('exposes all 8 emotional moods (including sad and excited, excluding walking) in CompanionSettings', () => {
    const values = COMPANION_MOOD_OPTIONS.map((m) => m.value);
    expect(values).toHaveLength(8);
    expect(new Set(values)).toEqual(new Set(PET_MOODS));
    expect(values as string[]).not.toContain('walking');

    const cat = makeChar('roa-cat', 'Roa Cat', 'degraded', true);
    const html = renderToStaticMarkup(
      React.createElement(CompanionSettings, {
        character: cat,
        characters: [cat],
        mood: 'sad',
        petVisible: true,
        alwaysOnTop: true,
        clickThrough: false,
        onSelectCharacter: vi.fn(),
        onMoodChange: vi.fn(),
        onTogglePetVisible: vi.fn(),
        onToggleAlwaysOnTop: vi.fn(),
        onToggleClickThrough: vi.fn(),
        onResetPosition: vi.fn(),
      })
    );

    expect(html).toContain('Sad');
    expect(html).toContain('Excited');
    expect(html).toContain('data-preview-fallback="true"');
    expect(html).not.toContain('>Walking<');
  });

  it('exposes all 8 emotional moods in TrayManager and persists sad/excited selection to settings & pet IPC', () => {
    const store = createMockSettingsStore();
    const send = vi.fn();
    const mockWinManager = {
      getPetWindow: () => ({ isDestroyed: () => false, webContents: { send } }),
      showDashboard: vi.fn(),
      showPet: vi.fn(),
      hidePet: vi.fn(),
      setPetClickThrough: vi.fn(),
    } as unknown as WindowManager;

    const tray = new TrayManager(mockWinManager, store);
    tray.init();

    const moodValues = TRAY_MOOD_OPTIONS.map((o) => o.value);
    expect(moodValues).toHaveLength(8);
    expect(new Set(moodValues)).toEqual(new Set(PET_MOODS));
    expect(moodValues as string[]).not.toContain('walking');

    const moodMenu = capturedTrayTemplate.find((item) => item.label === 'Pet Mood') as {
      submenu: Array<{ label: string; click: () => void; checked: boolean }>;
    };
    expect(moodMenu.submenu).toHaveLength(8);

    const sadItem = moodMenu.submenu.find((i) => i.label === 'Sad')!;
    sadItem.click();
    expect(store.get('pet.currentMood')).toBe('sad');
    expect(send).toHaveBeenCalledWith('roa:pet:moodChanged', 'sad');

    const excitedItem = moodMenu.submenu.find((i) => i.label === 'Excited')!;
    excitedItem.click();
    expect(store.get('pet.currentMood')).toBe('excited');
    expect(send).toHaveBeenCalledWith('roa:pet:moodChanged', 'excited');

    tray.shutdown();
  });

  it('exposes safe pack-health metadata from CharacterRegistry without leaking filesystem paths', () => {
    const store = createMockSettingsStore();
    const registry = new CharacterRegistry(store);
    const active = registry.getActive() as RendererCharacterManifest;

    expect(active.packStatus).toBe('degraded');
    expect(typeof active.previewAvailable).toBe('boolean');
    expect('baseDir' in active).toBe(false);
    expect('allowlistedFiles' in active).toBe(false);
    expect('diagnostics' in active).toBe(false);
    expect(JSON.stringify(active)).not.toContain('assets\\characters');
    expect(JSON.stringify(active)).not.toContain('assets/characters');
  });
});
