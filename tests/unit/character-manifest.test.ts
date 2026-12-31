import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PET_MOODS,
  PET_ANIMATIONS,
  PetMoodSchema,
  PetAnimationSchema,
  CharacterManifestSchema,
  CharacterManifestV1Schema,
  CharacterManifestV2Schema,
  CharacterPersonalitySchema,
  parseCharacterManifest,
  normalizeCharacterManifest,
  resolveAnimationDef,
  isPlaceholderAttribution,
  type CharacterManifestV2,
} from '../../src/shared/types/pet';

function makeValidV2Manifest(overrides: Partial<CharacterManifestV2> = {}): CharacterManifestV2 {
  return {
    schemaVersion: 2,
    id: 'test-companion',
    name: 'Test Companion',
    description: 'A synthetic v2 manifest for unit tests.',
    author: 'Test Author',
    license: 'CC-BY-4.0',
    version: '2.0.0',
    preview: 'preview.webp',
    sprite: {
      frameWidth: 320,
      frameHeight: 320,
      pixelRatio: 2,
      layout: 'horizontal',
      anchor: { x: 0.5, y: 0.92 },
      defaultFacing: 'right',
    },
    personality: {
      calm: 0.8,
      curious: 0.6,
    },
    supportedMoods: ['idle', 'happy', 'sad', 'excited'],
    animations: {
      idle: {
        file: 'idle.webp',
        frames: 8,
        frameRate: 4,
        frameDurationsMs: [550, 500, 550, 500, 550, 75, 110, 75],
        loop: true,
        playbackDirection: 'forward',
        reducedMotionFrame: 0,
      },
      happy: {
        file: 'happy.webp',
        frames: 6,
        frameRate: 8,
        loop: true,
      },
      sad: {
        file: 'sad.webp',
        frames: 6,
        frameRate: 5,
        loop: true,
      },
    },
    fallbacks: {
      excited: 'happy',
    },
    ...overrides,
  };
}

describe('Canonical Mood & Animation Contracts', () => {
  it('defines exactly 8 emotional moods excluding walking', () => {
    expect(PET_MOODS).toEqual([
      'idle',
      'happy',
      'sad',
      'sleeping',
      'thinking',
      'excited',
      'reminding',
      'celebrating',
    ]);
    expect(PET_MOODS).toHaveLength(8);
    expect(PET_MOODS as readonly string[]).not.toContain('walking');
    expect(() => PetMoodSchema.parse('walking')).toThrow();
    expect(PetMoodSchema.parse('sad')).toBe('sad');
    expect(PetMoodSchema.parse('excited')).toBe('excited');
  });

  it('defines exactly 9 canonical animation keys including walking', () => {
    expect(PET_ANIMATIONS).toEqual([
      'idle',
      'walking',
      'sleeping',
      'happy',
      'sad',
      'thinking',
      'excited',
      'reminding',
      'celebrating',
    ]);
    expect(PET_ANIMATIONS).toHaveLength(9);
    expect(PET_ANIMATIONS).toContain('walking');
    expect(PetAnimationSchema.parse('walking')).toBe('walking');
    expect(PetAnimationSchema.parse('sad')).toBe('sad');
    expect(PetAnimationSchema.parse('excited')).toBe('excited');
  });
});

describe('Legacy Character Manifest v1 Validation', () => {
  it('validates roa-cat bundled manifest correctly', () => {
    const manifestPath = join(__dirname, '../../assets/characters/roa-cat/manifest.json');
    const rawData = JSON.parse(readFileSync(manifestPath, 'utf-8'));
    const manifest = CharacterManifestSchema.parse(rawData);

    expect(manifest.id).toBe('roa-cat');
    expect(manifest.name).toBe('Roa Cat');
    expect(manifest.animations.idle).toBeDefined();
    expect(manifest.animations.walking).toBeDefined();
    expect(manifest.animations.sleeping).toBeDefined();
    expect(manifest.animations.happy).toBeDefined();
    expect(manifest.animations.thinking).toBeDefined();
    expect(manifest.animations.reminding).toBeDefined();
    expect(manifest.animations.celebrating).toBeDefined();
    expect(manifest.personality?.playful).toBe(0.7);
  });

  it('validates roa-bunny bundled manifest correctly', () => {
    const manifestPath = join(__dirname, '../../assets/characters/roa-bunny/manifest.json');
    const rawData = JSON.parse(readFileSync(manifestPath, 'utf-8'));
    const manifest = CharacterManifestSchema.parse(rawData);

    expect(manifest.id).toBe('roa-bunny');
    expect(manifest.name).toBe('Roa Bunny');
    expect(manifest.animations.walking.frames).toBe(4);
    expect(manifest.animations.walking.frameRate).toBe(6);
    expect(manifest.personality?.energetic).toBe(0.8);
  });

  it('validates personality schema values between 0 and 1', () => {
    const valid = { playful: 0.8, calm: 0.2, sarcastic: 0.1 };
    expect(CharacterPersonalitySchema.parse(valid)).toEqual(valid);

    const invalid = { playful: 1.5 };
    expect(() => CharacterPersonalitySchema.parse(invalid)).toThrow();

    const negative = { calm: -0.1 };
    expect(() => CharacterPersonalitySchema.parse(negative)).toThrow();
  });

  it('rejects manifest with missing required fields', () => {
    expect(() =>
      CharacterManifestSchema.parse({
        id: 'incomplete-pet',
        name: 'Incomplete',
      })
    ).toThrow();
  });

  it('rejects manifest with invalid animation frame rate', () => {
    expect(() =>
      CharacterManifestSchema.parse({
        id: 'bad-anim',
        name: 'Bad Anim',
        version: '1.0.0',
        author: 'Test',
        description: 'Test',
        preview: 'preview.png',
        animations: {
          idle: { file: 'idle.png', frames: 0, frameRate: -5, loop: true },
        },
        moods: ['idle'],
      })
    ).toThrow();
  });
});

describe('Strict Character Manifest v2 Schema', () => {
  it('accepts a valid v2 manifest', () => {
    const valid = makeValidV2Manifest();
    const parsed = CharacterManifestV2Schema.parse(valid);
    expect(parsed.schemaVersion).toBe(2);
    expect(parsed.id).toBe('test-companion');
    expect(parsed.animations.idle.frameDurationsMs).toHaveLength(8);
  });

  it('rejects invalid character IDs', () => {
    expect(() =>
      CharacterManifestV2Schema.parse(makeValidV2Manifest({ id: 'Bad_ID!' }))
    ).toThrow();
    expect(() =>
      CharacterManifestV2Schema.parse(makeValidV2Manifest({ id: '-leading' }))
    ).toThrow();
    expect(() =>
      CharacterManifestV2Schema.parse(makeValidV2Manifest({ id: 'ab' }))
    ).toThrow();
  });

  it('rejects unsupported schemaVersion values', () => {
    expect(() => parseCharacterManifest({ ...makeValidV2Manifest(), schemaVersion: 3 })).toThrow(
      /Unsupported character manifest schemaVersion/
    );
    expect(() => parseCharacterManifest({ ...makeValidV2Manifest(), schemaVersion: '2' })).toThrow(
      /Unsupported character manifest schemaVersion/
    );
  });

  it('rejects missing required v2 fields', () => {
    const missing = { ...makeValidV2Manifest() } as Record<string, unknown>;
    delete missing.license;
    delete missing.sprite;
    expect(() => CharacterManifestV2Schema.parse(missing)).toThrow();
  });

  it('rejects invalid frame dimensions and excessive strip width', () => {
    expect(() =>
      CharacterManifestV2Schema.parse(
        makeValidV2Manifest({
          sprite: {
            frameWidth: 32,
            frameHeight: 320,
            pixelRatio: 2,
            layout: 'horizontal',
            anchor: { x: 0.5, y: 0.92 },
            defaultFacing: 'right',
          },
        })
      )
    ).toThrow();

    expect(() =>
      CharacterManifestV2Schema.parse(
        makeValidV2Manifest({
          animations: {
            idle: { file: 'idle.webp', frames: 13, frameRate: 4, loop: true },
            happy: { file: 'happy.webp', frames: 6, frameRate: 8, loop: true },
            sad: { file: 'sad.webp', frames: 6, frameRate: 5, loop: true },
          },
        })
      )
    ).toThrow(/exceeds GPU safety limit/);
  });

  it('rejects invalid frameRate, frameDurationsMs length, and reducedMotionFrame', () => {
    expect(() =>
      CharacterManifestV2Schema.parse(
        makeValidV2Manifest({
          animations: {
            idle: { file: 'idle.webp', frames: 4, frameRate: 60, loop: true },
          },
          supportedMoods: ['idle'],
          fallbacks: undefined,
        })
      )
    ).toThrow();

    expect(() =>
      CharacterManifestV2Schema.parse(
        makeValidV2Manifest({
          animations: {
            idle: {
              file: 'idle.webp',
              frames: 4,
              frameRate: 4,
              frameDurationsMs: [250, 250],
              loop: true,
            },
          },
          supportedMoods: ['idle'],
          fallbacks: undefined,
        })
      )
    ).toThrow(/must equal frames/);

    expect(() =>
      CharacterManifestV2Schema.parse(
        makeValidV2Manifest({
          animations: {
            idle: {
              file: 'idle.webp',
              frames: 4,
              frameRate: 4,
              loop: true,
              reducedMotionFrame: 4,
            },
          },
          supportedMoods: ['idle'],
          fallbacks: undefined,
        })
      )
    ).toThrow(/reducedMotionFrame/);
  });

  it('rejects invalid personality values and >8 traits', () => {
    expect(() =>
      CharacterManifestV2Schema.parse(makeValidV2Manifest({ personality: { calm: 1.5 } }))
    ).toThrow();

    expect(() =>
      CharacterManifestV2Schema.parse(
        makeValidV2Manifest({
          personality: {
            a: 0.1,
            b: 0.2,
            c: 0.3,
            d: 0.4,
            e: 0.5,
            f: 0.6,
            g: 0.7,
            h: 0.8,
            i: 0.9,
          },
        })
      )
    ).toThrow(/at most 8 traits/);
  });

  it('rejects walking or unsupported values in supportedMoods and requires idle', () => {
    expect(() =>
      CharacterManifestV2Schema.parse(
        makeValidV2Manifest({ supportedMoods: ['idle', 'walking' as never] })
      )
    ).toThrow();

    expect(() =>
      CharacterManifestV2Schema.parse(makeValidV2Manifest({ supportedMoods: ['happy'] }))
    ).toThrow(/must include 'idle'/);

    expect(() =>
      CharacterManifestV2Schema.parse(
        makeValidV2Manifest({ supportedMoods: ['idle', 'angry' as never] })
      )
    ).toThrow();
  });

  it('rejects missing idle animation, bad extensions, unsafe filenames, and unknown properties', () => {
    expect(() =>
      CharacterManifestV2Schema.parse(
        makeValidV2Manifest({
          animations: { happy: { file: 'happy.webp', frames: 4, frameRate: 4, loop: true } },
          supportedMoods: ['idle', 'happy'],
          fallbacks: undefined,
        })
      )
    ).toThrow(/must define an 'idle' animation/);

    expect(() =>
      CharacterManifestV2Schema.parse(makeValidV2Manifest({ preview: 'preview.svg' }))
    ).toThrow();

    expect(() =>
      CharacterManifestV2Schema.parse(makeValidV2Manifest({ preview: '../secret.png' }))
    ).toThrow();

    expect(() =>
      CharacterManifestV2Schema.parse({ ...makeValidV2Manifest(), source: 'builtin' })
    ).toThrow();

    expect(() =>
      CharacterManifestV2Schema.parse({ ...makeValidV2Manifest(), extraField: true })
    ).toThrow();
  });

  it('rejects missing fallback target, cyclic fallbacks, and unresolvable supportedMoods', () => {
    expect(() =>
      CharacterManifestV2Schema.parse(
        makeValidV2Manifest({
          fallbacks: { excited: 'nonexistent' },
        })
      )
    ).toThrow(/does not reference a defined animation/);

    expect(() =>
      CharacterManifestV2Schema.parse(
        makeValidV2Manifest({
          animations: {
            idle: { file: 'idle.webp', frames: 4, frameRate: 4, loop: true },
            happy: { file: 'happy.webp', frames: 4, frameRate: 4, loop: true },
            sad: { file: 'sad.webp', frames: 4, frameRate: 4, loop: true },
          },
          fallbacks: { happy: 'sad', sad: 'happy' },
        })
      )
    ).toThrow(/Cyclic fallback chain/);

    expect(() =>
      CharacterManifestV2Schema.parse(
        makeValidV2Manifest({
          supportedMoods: ['idle', 'excited'],
          fallbacks: undefined,
        })
      )
    ).toThrow(/neither a direct animation definition nor a valid fallback target/);
  });

  it('detects placeholder attribution strings accurately', () => {
    expect(isPlaceholderAttribution('')).toBe(true);
    expect(isPlaceholderAttribution('TBD — confirm later')).toBe(true);
    expect(isPlaceholderAttribution('UNRESOLVED — rights pending')).toBe(true);
    expect(isPlaceholderAttribution('Pending')).toBe(true);
    expect(isPlaceholderAttribution('N/A')).toBe(true);
    expect(isPlaceholderAttribution('CC-BY-4.0')).toBe(false);
    expect(isPlaceholderAttribution('Jane Doe')).toBe(false);
  });
});

describe('v1 Parsing & In-Memory Normalization', () => {
  it('parses legacy v1 manifest without schemaVersion and explicit v1 schemaVersion', () => {
    const rawCat = JSON.parse(
      readFileSync(join(__dirname, '../../assets/characters/roa-cat/manifest.json'), 'utf-8')
    );
    const parsedOmitted = parseCharacterManifest(rawCat);
    expect(parsedOmitted.schemaVersion).toBe(1);

    const parsedExplicit = parseCharacterManifest({ ...rawCat, schemaVersion: 1 });
    expect(parsedExplicit.schemaVersion).toBe(1);
    expect(CharacterManifestV1Schema.parse({ ...rawCat, schemaVersion: 1 }).id).toBe('roa-cat');
  });

  it('dispatches v2 input strictly to the v2 parser', () => {
    const parsed = parseCharacterManifest(makeValidV2Manifest());
    expect(parsed.schemaVersion).toBe(2);
  });

  it('normalizes legacy v1 without mutating input, inventing license/author, or copying untrusted source', () => {
    const legacyInput = {
      id: 'legacy-pet',
      name: 'Legacy Pet',
      version: '1.0.0',
      description: 'Legacy pack with no license or author.',
      preview: 'preview.png',
      source: 'builtin',
      animations: {
        idle: { file: 'idle.png', frames: 4, frameRate: 4, loop: true },
      },
      moods: ['idle', 'happy'],
    };
    const snapshot = JSON.stringify(legacyInput);

    const normalized = normalizeCharacterManifest(legacyInput);

    expect(JSON.stringify(legacyInput)).toBe(snapshot);
    expect(normalized.originSchemaVersion).toBe(1);
    expect(normalized.attribution.author).toBeNull();
    expect(normalized.attribution.authorResolved).toBe(false);
    expect(normalized.attribution.license).toBeNull();
    expect(normalized.attribution.licenseResolved).toBe(false);
    expect(normalized.spriteDimensionsVerified).toBe(false);
    expect('source' in normalized).toBe(false);
    expect(normalized.supportedMoods).toEqual(['idle', 'happy']);
    expect(normalized.animations.idle.playbackDirection).toBe('forward');
    expect(normalized.animations.idle.reducedMotionFrame).toBe(0);
  });

  it('keeps JSON Schema mirror aligned with canonical enums and limits', () => {
    const schemaPath = join(__dirname, '../../schemas/character-manifest.v2.schema.json');
    const jsonSchema = JSON.parse(readFileSync(schemaPath, 'utf-8'));

    expect(jsonSchema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(jsonSchema.$defs.petMood.enum).toEqual([...PET_MOODS]);
    expect(jsonSchema.$defs.petAnimation.enum).toEqual([...PET_ANIMATIONS]);
    expect(jsonSchema.properties.schemaVersion.const).toBe(2);
    expect(jsonSchema.additionalProperties).toBe(false);
    expect(jsonSchema.$defs.spriteConfig.properties.frameWidth.minimum).toBe(64);
    expect(jsonSchema.$defs.spriteConfig.properties.frameWidth.maximum).toBe(512);
    expect(jsonSchema.$defs.animationDefinition.properties.frames.maximum).toBe(32);
    expect(jsonSchema.$defs.animationDefinition.properties.frameRate.maximum).toBe(30);
  });
});

describe('resolveAnimationDef Helper', () => {
  const baseAnimations = {
    idle: { file: 'idle.webp', frames: 8, frameRate: 4, loop: true },
    happy: { file: 'happy.webp', frames: 6, frameRate: 8, loop: true },
  };

  it('resolves existing requested animation directly', () => {
    const res = resolveAnimationDef({ animations: baseAnimations }, 'happy');
    expect(res.animationKey).toBe('happy');
    expect(res.usedFallback).toBe(false);
    expect(res.reason).toBe('direct');
    expect(res.fallbackChain).toEqual(['happy']);
  });

  it('resolves missing animation through explicit fallback chain', () => {
    const res = resolveAnimationDef(
      {
        animations: baseAnimations,
        fallbacks: { celebrating: 'excited', excited: 'happy' },
      },
      'celebrating'
    );
    expect(res.animationKey).toBe('happy');
    expect(res.usedFallback).toBe(true);
    expect(res.reason).toBe('explicit-fallback');
    expect(res.fallbackChain).toEqual(['celebrating', 'excited', 'happy']);
  });

  it('falls back to idle when no explicit fallback exists', () => {
    const res = resolveAnimationDef({ animations: baseAnimations }, 'sad');
    expect(res.animationKey).toBe('idle');
    expect(res.usedFallback).toBe(true);
    expect(res.reason).toBe('idle-fallback');
    expect(res.fallbackChain).toEqual(['sad', 'idle']);
  });

  it('throws on missing fallback target and cyclic fallback chain', () => {
    expect(() =>
      resolveAnimationDef(
        { animations: baseAnimations, fallbacks: { sad: 'missing' } },
        'sad'
      )
    ).toThrow(/not defined in animations/);

    expect(() =>
      resolveAnimationDef(
        { animations: baseAnimations, fallbacks: { sad: 'thinking', thinking: 'sad' } },
        'sad'
      )
    ).toThrow(/Cyclic animation fallback chain/);
  });

  it('throws if requested animation and idle fallback are both missing', () => {
    expect(() => resolveAnimationDef({ animations: { happy: baseAnimations.happy } }, 'sad')).toThrow(
      /does not define required 'idle' fallback/
    );
  });
});
