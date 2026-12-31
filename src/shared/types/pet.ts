import { z } from 'zod';

// ============================================================
// CANONICAL CONSTANTS (M21.1 / M21.2a)
// ============================================================

/**
 * Eight canonical emotional moods.
 * Note: 'walking' is intentionally excluded — it is a PetBehavior / animation key,
 * not an emotional mood.
 */
export const PET_MOODS = [
  'idle',
  'happy',
  'sad',
  'sleeping',
  'thinking',
  'excited',
  'reminding',
  'celebrating',
] as const;

export const PetMoodSchema = z.enum(PET_MOODS);
export type PetMood = z.infer<typeof PetMoodSchema>;

/**
 * Four autonomous/interactive pet behavior states.
 */
export const PET_BEHAVIORS = ['idle', 'walking', 'sleeping', 'interacting'] as const;
export const PetBehaviorSchema = z.enum(PET_BEHAVIORS);
export type PetBehavior = z.infer<typeof PetBehaviorSchema>;

/**
 * Nine canonical animation keys (includes 'walking' behavior animation).
 */
export const PET_ANIMATIONS = [
  'idle',
  'walking',
  'sleeping',
  'happy',
  'sad',
  'thinking',
  'excited',
  'reminding',
  'celebrating',
] as const;

export const PetAnimationSchema = z.enum(PET_ANIMATIONS);
export type PetAnimation = z.infer<typeof PetAnimationSchema>;

export const PLAYBACK_DIRECTIONS = ['forward', 'reverse', 'pingpong'] as const;
export const PlaybackDirectionSchema = z.enum(PLAYBACK_DIRECTIONS);
export type PlaybackDirection = z.infer<typeof PlaybackDirectionSchema>;

export const FACING_DIRECTIONS = ['right', 'left'] as const;
export const FacingDirectionSchema = z.enum(FACING_DIRECTIONS);
export type FacingDirection = z.infer<typeof FacingDirectionSchema>;

export const SPRITE_LAYOUTS = ['horizontal'] as const;
export const SpriteLayoutSchema = z.enum(SPRITE_LAYOUTS);
export type SpriteLayout = z.infer<typeof SpriteLayoutSchema>;

export const ALLOWED_ASSET_EXTENSIONS = ['webp', 'png'] as const;

/** Technical bounds locked by M21.1 §4.3 / §6.1 */
export const CHARACTER_ASSET_LIMITS = {
  minFrameDimension: 64,
  maxFrameDimension: 512,
  maxStripWidth: 4096,
  maxStripHeight: 1024,
  minFrames: 1,
  maxFrames: 32,
  minFrameRate: 1,
  maxFrameRate: 30,
  minFrameDurationMs: 30,
  maxFrameDurationMs: 5000,
  minRepeatCount: 1,
  maxRepeatCount: 5,
  minDefaultDurationMs: 500,
  maxDefaultDurationMs: 60000,
  maxPersonalityTraits: 8,
  defaultMasterFrameSize: 320,
  defaultPixelRatio: 2,
  defaultAnchor: { x: 0.5, y: 0.92 } as const,
} as const;

/** Patterns locked by M21.1 §6.1 */
export const CHARACTER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
export const ASSET_FILENAME_PATTERN = /^[a-z0-9][a-z0-9_-]*\.(webp|png)$/;
export const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;
export const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;
export const PERSONALITY_KEY_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

/**
 * Regex detecting explicit unresolved attribution/license placeholder strings.
 * Release validation MUST reject values matching this pattern.
 */
export const PLACEHOLDER_ATTRIBUTION_PATTERN =
  /^\s*(?:tbd|todo|unresolved|pending|placeholder|unknown|n\/a|none|\?+)\b/i;

export function isPlaceholderAttribution(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  return PLACEHOLDER_ATTRIBUTION_PATTERN.test(trimmed);
}

// ============================================================
// SHARED PRIMITIVE SCHEMAS
// ============================================================

export const PetPositionSchema = z.object({
  x: z.number(),
  y: z.number(),
});
export type PetPosition = z.infer<typeof PetPositionSchema>;

export const CharacterIdSchema = z
  .string()
  .regex(
    CHARACTER_ID_PATTERN,
    'Character ID must be 3-64 lowercase alphanumeric/hyphen characters starting and ending with a letter or digit'
  );

export const AssetFilenameSchema = z
  .string()
  .regex(
    ASSET_FILENAME_PATTERN,
    'Asset filename must be lowercase [a-z0-9_-] ending in .webp or .png with no paths or separators'
  );

export const SemverSchema = z
  .string()
  .regex(SEMVER_PATTERN, 'Version must follow SemVer format (e.g. 2.0.0)');

export const HexColorSchema = z
  .string()
  .regex(HEX_COLOR_PATTERN, 'Color must be a 6-digit hex string (e.g. #7AA888)');

export const AnchorSchema = z
  .object({
    x: z.number().finite().min(0).max(1),
    y: z.number().finite().min(0).max(1),
  })
  .strict();
export type Anchor = z.infer<typeof AnchorSchema>;

export const FrameSizeSchema = z
  .object({
    width: z
      .number()
      .int()
      .min(CHARACTER_ASSET_LIMITS.minFrameDimension)
      .max(CHARACTER_ASSET_LIMITS.maxFrameDimension),
    height: z
      .number()
      .int()
      .min(CHARACTER_ASSET_LIMITS.minFrameDimension)
      .max(CHARACTER_ASSET_LIMITS.maxFrameDimension),
  })
  .strict();
export type FrameSize = z.infer<typeof FrameSizeSchema>;

const positiveRangeTuple = z
  .tuple([z.number().finite().positive(), z.number().finite().positive()])
  .refine(([min, max]) => max >= min, {
    message: 'Range maximum must be greater than or equal to minimum',
  });

// ============================================================
// LEGACY v1 SCHEMAS (Backward-compatible exports for existing callers)
// ============================================================

export const AnimationDefinitionSchema = z.object({
  file: z.string(),
  frames: z.number().int().positive(),
  frameRate: z.number().int().positive(),
  loop: z.boolean(),
  frameSize: z
    .object({
      width: z.number().positive(),
      height: z.number().positive(),
    })
    .optional(),
});
export type AnimationDefinition = z.infer<typeof AnimationDefinitionSchema>;

export const CharacterPersonalitySchema = z.object({
  playful: z.number().min(0).max(1),
  calm: z.number().min(0).max(1),
  energetic: z.number().min(0).max(1).optional(),
  curious: z.number().min(0).max(1).optional(),
  sarcastic: z.number().min(0).max(1).optional(),
});
export type CharacterPersonality = z.infer<typeof CharacterPersonalitySchema>;

/**
 * Legacy v1 manifest schema.
 * Preserved as `CharacterManifestSchema` for existing v1 callers until M21.2b
 * migrates CharacterRegistry onto `parseCharacterManifest` / `normalizeCharacterManifest`.
 */
export const CharacterManifestSchema = z.object({
  $schema: z.string().optional(),
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string(),
  author: z.string(),
  description: z.string(),
  preview: z.string(),
  personality: CharacterPersonalitySchema.optional(),
  animations: z.record(AnimationDefinitionSchema),
  moods: z.array(z.string()),
  behaviors: z
    .object({
      idleIntervalMs: z.tuple([z.number(), z.number()]).optional(),
      walkProbability: z.number().min(0).max(1).optional(),
      walkDistancePx: z.tuple([z.number(), z.number()]).optional(),
      speechIntervalMs: z.tuple([z.number(), z.number()]).optional(),
    })
    .optional(),
});
export type CharacterManifest = z.infer<typeof CharacterManifestSchema>;

/**
 * Explicit legacy v1 parser schema: accepts omitted `schemaVersion` or literal `1`.
 * Strips unknown properties (including any untrusted `source` field).
 */
export const CharacterManifestV1Schema = CharacterManifestSchema.extend({
  schemaVersion: z.literal(1).optional(),
  author: z.string().optional(),
  license: z.string().optional(),
  personality: z.record(z.string(), z.number().min(0).max(1)).optional(),
}).strip();
export type CharacterManifestV1 = z.infer<typeof CharacterManifestV1Schema>;

// ============================================================
// STRICT PERSISTED MANIFEST v2 SCHEMA (M21.1 §6)
// ============================================================

export const SpriteConfigSchema = z
  .object({
    frameWidth: z
      .number()
      .int()
      .min(CHARACTER_ASSET_LIMITS.minFrameDimension)
      .max(CHARACTER_ASSET_LIMITS.maxFrameDimension),
    frameHeight: z
      .number()
      .int()
      .min(CHARACTER_ASSET_LIMITS.minFrameDimension)
      .max(CHARACTER_ASSET_LIMITS.maxFrameDimension),
    pixelRatio: z.number().finite().positive().max(4),
    layout: SpriteLayoutSchema,
    anchor: AnchorSchema,
    defaultFacing: FacingDirectionSchema,
  })
  .strict();
export type SpriteConfig = z.infer<typeof SpriteConfigSchema>;

export const AnimationDefinitionV2Schema = z
  .object({
    file: AssetFilenameSchema,
    frames: z
      .number()
      .int()
      .min(CHARACTER_ASSET_LIMITS.minFrames)
      .max(CHARACTER_ASSET_LIMITS.maxFrames),
    frameRate: z
      .number()
      .finite()
      .min(CHARACTER_ASSET_LIMITS.minFrameRate)
      .max(CHARACTER_ASSET_LIMITS.maxFrameRate),
    frameDurationsMs: z
      .array(
        z
          .number()
          .finite()
          .min(CHARACTER_ASSET_LIMITS.minFrameDurationMs)
          .max(CHARACTER_ASSET_LIMITS.maxFrameDurationMs)
      )
      .min(1)
      .optional(),
    loop: z.boolean(),
    playbackDirection: PlaybackDirectionSchema.optional(),
    repeatCount: z
      .number()
      .int()
      .min(CHARACTER_ASSET_LIMITS.minRepeatCount)
      .max(CHARACTER_ASSET_LIMITS.maxRepeatCount)
      .optional(),
    holdLastFrame: z.boolean().optional(),
    frameSize: FrameSizeSchema.optional(),
    anchor: AnchorSchema.optional(),
    nextState: z.string().regex(PERSONALITY_KEY_PATTERN).optional(),
    defaultDurationMs: z
      .number()
      .int()
      .min(CHARACTER_ASSET_LIMITS.minDefaultDurationMs)
      .max(CHARACTER_ASSET_LIMITS.maxDefaultDurationMs)
      .optional(),
    reducedMotionFrame: z.number().int().nonnegative().optional(),
  })
  .strict();
export type AnimationDefinitionV2 = z.infer<typeof AnimationDefinitionV2Schema>;

export const CharacterPersonalityV2Schema = z
  .record(
    z.string().regex(PERSONALITY_KEY_PATTERN, 'Personality trait keys must be lowercase [a-z0-9_]'),
    z.number().finite().min(0).max(1)
  )
  .refine(
    (traits) => Object.keys(traits).length <= CHARACTER_ASSET_LIMITS.maxPersonalityTraits,
    `Personality must contain at most ${CHARACTER_ASSET_LIMITS.maxPersonalityTraits} traits`
  );
export type CharacterPersonalityV2 = z.infer<typeof CharacterPersonalityV2Schema>;

export const BehaviorParamsV2Schema = z
  .object({
    idleIntervalMs: positiveRangeTuple.optional(),
    walkProbability: z.number().finite().min(0).max(1).optional(),
    walkDistancePx: positiveRangeTuple.optional(),
    walkSpeedPxPerSec: z.number().finite().positive().max(500).optional(),
    ambientNapProbability: z.number().finite().min(0).max(1).optional(),
    ambientThinkingProbability: z.number().finite().min(0).max(1).optional(),
    speechIntervalMs: positiveRangeTuple.optional(),
    reducedMotionDefault: z.boolean().optional(),
  })
  .strict();
export type BehaviorParamsV2 = z.infer<typeof BehaviorParamsV2Schema>;

const AnimationKeySchema = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/);

/**
 * Finds cycles in a fallback mapping (`state -> fallbackState`).
 * Returns the cycle path if found, otherwise null.
 */
export function findFallbackCycle(fallbacks: Record<string, string>): string[] | null {
  for (const startKey of Object.keys(fallbacks)) {
    const chain: string[] = [startKey];
    const indexMap = new Map<string, number>([[startKey, 0]]);
    let current = startKey;

    while (Object.prototype.hasOwnProperty.call(fallbacks, current)) {
      const next = fallbacks[current];
      const seenAt = indexMap.get(next);
      if (seenAt !== undefined) {
        return [...chain.slice(seenAt), next];
      }
      indexMap.set(next, chain.length);
      chain.push(next);
      current = next;
    }
  }
  return null;
}

/**
 * Strict persisted Character Manifest v2 schema.
 * Rejects unknown properties (including untrusted `source` fields) and enforces
 * all cross-field invariants specified in M21.1 §6.1 and §7.2.
 *
 * Note: Attribution placeholder rejection (`TBD`/`UNRESOLVED`/etc.) is enforced
 * in release validation mode so non-shippable spec examples/fixtures remain
 * parseable during development.
 */
export const CharacterManifestV2Schema = z
  .object({
    $schema: z.string().min(1).optional(),
    schemaVersion: z.literal(2),
    id: CharacterIdSchema,
    name: z.string().trim().min(1).max(48),
    description: z.string().trim().min(1).max(280),
    author: z.string().trim().min(1).max(80),
    license: z.string().trim().min(1).max(160),
    version: SemverSchema,
    preview: AssetFilenameSchema,
    sprite: SpriteConfigSchema,
    accentColor: HexColorSchema.optional(),
    personality: CharacterPersonalityV2Schema.optional(),
    supportedMoods: z.array(PetMoodSchema).min(1),
    animations: z.record(AnimationKeySchema, AnimationDefinitionV2Schema),
    behaviors: BehaviorParamsV2Schema.optional(),
    fallbacks: z.record(AnimationKeySchema, AnimationKeySchema).optional(),
  })
  .strict()
  .superRefine((manifest, ctx) => {
    const { animations, sprite, supportedMoods, fallbacks } = manifest;

    // 1. 'idle' animation is always required.
    if (!Object.prototype.hasOwnProperty.call(animations, 'idle')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['animations', 'idle'],
        message: "Manifest must define an 'idle' animation",
      });
    }

    // 2. supportedMoods must include 'idle' and contain no duplicates.
    if (!supportedMoods.includes('idle')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['supportedMoods'],
        message: "supportedMoods must include 'idle'",
      });
    }
    const seenMoods = new Set<string>();
    supportedMoods.forEach((mood, idx) => {
      if (seenMoods.has(mood)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['supportedMoods', idx],
          message: `Duplicate mood '${mood}' in supportedMoods`,
        });
      }
      seenMoods.add(mood);
    });

    // 3. Per-animation cross-field constraints.
    for (const [key, anim] of Object.entries(animations)) {
      if (anim.frameDurationsMs && anim.frameDurationsMs.length !== anim.frames) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['animations', key, 'frameDurationsMs'],
          message: `frameDurationsMs length (${anim.frameDurationsMs.length}) must equal frames (${anim.frames})`,
        });
      }

      if (
        anim.reducedMotionFrame !== undefined &&
        anim.reducedMotionFrame >= anim.frames
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['animations', key, 'reducedMotionFrame'],
          message: `reducedMotionFrame (${anim.reducedMotionFrame}) must be < frames (${anim.frames})`,
        });
      }

      const effectiveWidth = anim.frameSize?.width ?? sprite.frameWidth;
      const effectiveHeight = anim.frameSize?.height ?? sprite.frameHeight;
      const stripWidth = effectiveWidth * anim.frames;

      if (stripWidth > CHARACTER_ASSET_LIMITS.maxStripWidth) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['animations', key, 'frames'],
          message: `Horizontal strip width (${stripWidth}px) exceeds GPU safety limit (${CHARACTER_ASSET_LIMITS.maxStripWidth}px)`,
        });
      }

      if (effectiveHeight > CHARACTER_ASSET_LIMITS.maxStripHeight) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['animations', key, 'frameSize', 'height'],
          message: `Strip height (${effectiveHeight}px) exceeds limit (${CHARACTER_ASSET_LIMITS.maxStripHeight}px)`,
        });
      }

      if (
        anim.nextState !== undefined &&
        !Object.prototype.hasOwnProperty.call(animations, anim.nextState)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['animations', key, 'nextState'],
          message: `nextState '${anim.nextState}' does not reference a defined animation`,
        });
      }
    }

    // 4. Fallback targets must exist in animations or be another fallback key leading to one;
    //    specifically per spec, every direct target must be defined in animations.
    if (fallbacks) {
      for (const [sourceState, targetState] of Object.entries(fallbacks)) {
        if (!Object.prototype.hasOwnProperty.call(animations, targetState)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['fallbacks', sourceState],
            message: `Fallback target '${targetState}' does not reference a defined animation`,
          });
        }
      }

      const cycle = findFallbackCycle(fallbacks);
      if (cycle) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fallbacks'],
          message: `Cyclic fallback chain detected: ${cycle.join(' -> ')}`,
        });
      }
    }

    // 5. Every supportedMood must resolve to a defined animation directly or via fallbacks.
    for (const mood of supportedMoods) {
      const hasDirect = Object.prototype.hasOwnProperty.call(animations, mood);
      if (hasDirect) continue;

      const fallbackTarget = fallbacks?.[mood];
      if (!fallbackTarget || !Object.prototype.hasOwnProperty.call(animations, fallbackTarget)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['supportedMoods'],
          message: `Supported mood '${mood}' has neither a direct animation definition nor a valid fallback target`,
        });
      }
    }
  });
export type CharacterManifestV2 = z.infer<typeof CharacterManifestV2Schema>;

// ============================================================
// NORMALIZED RUNTIME REPRESENTATION (In-memory only; never written to disk)
// ============================================================

/**
 * Trusted registry metadata attached by CharacterRegistry based on scan origin.
 * Never accepted from an untrusted manifest.json.
 */
export type CharacterSource = 'builtin' | 'imported';

export interface NormalizedAttribution {
  author: string | null;
  license: string | null;
  authorResolved: boolean;
  licenseResolved: boolean;
}

export interface NormalizedAnimationDef {
  file: string;
  frames: number;
  frameRate: number;
  frameDurationsMs?: number[];
  loop: boolean;
  playbackDirection: PlaybackDirection;
  repeatCount?: number;
  holdLastFrame?: boolean;
  frameSize?: FrameSize;
  anchor?: Anchor;
  nextState?: string;
  defaultDurationMs?: number;
  reducedMotionFrame: number;
}

export interface NormalizedCharacterManifest {
  originSchemaVersion: 1 | 2;
  id: string;
  name: string;
  description: string;
  version: string;
  preview: string;
  attribution: NormalizedAttribution;
  sprite: SpriteConfig;
  spriteDimensionsVerified: boolean;
  accentColor?: string;
  personality?: Record<string, number>;
  supportedMoods: PetMood[];
  animations: Record<string, NormalizedAnimationDef>;
  behaviors?: BehaviorParamsV2;
  fallbacks: Record<string, string>;
}

export type ParsedManifestResult =
  | { schemaVersion: 1; manifest: CharacterManifestV1 }
  | { schemaVersion: 2; manifest: CharacterManifestV2 };

const KNOWN_MOOD_SET: ReadonlySet<string> = new Set(PET_MOODS);

/**
 * Dispatches parsing between legacy v1 (omitted or `1`) and strict v2 (`2`).
 * Rejects any other `schemaVersion` value with an explicit diagnostic error.
 */
export function parseCharacterManifest(raw: unknown): ParsedManifestResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Character manifest must be a JSON object');
  }

  const record = raw as Record<string, unknown>;
  const versionField = record.schemaVersion;

  if (versionField === 2) {
    return {
      schemaVersion: 2,
      manifest: CharacterManifestV2Schema.parse(raw),
    };
  }

  if (versionField === undefined || versionField === 1) {
    return {
      schemaVersion: 1,
      manifest: CharacterManifestV1Schema.parse(raw),
    };
  }

  throw new Error(
    `Unsupported character manifest schemaVersion: ${JSON.stringify(versionField)}. Supported versions are 1 (or omitted for legacy) and 2.`
  );
}

/**
 * Pure, in-memory normalization converting legacy v1 or strict v2 input into
 * the unified runtime `NormalizedCharacterManifest` shape.
 *
 * Guarantees:
 * - Never mutates `raw`.
 * - Never writes to the filesystem.
 * - Never invents missing `author` or `license` metadata.
 * - Never copies an untrusted `source` property from input JSON.
 */
export function normalizeCharacterManifest(raw: unknown): NormalizedCharacterManifest {
  const parsed = parseCharacterManifest(raw);

  if (parsed.schemaVersion === 2) {
    const m = parsed.manifest;
    const animations: Record<string, NormalizedAnimationDef> = {};
    for (const [key, anim] of Object.entries(m.animations)) {
      animations[key] = {
        file: anim.file,
        frames: anim.frames,
        frameRate: anim.frameRate,
        ...(anim.frameDurationsMs ? { frameDurationsMs: [...anim.frameDurationsMs] } : {}),
        loop: anim.loop,
        playbackDirection: anim.playbackDirection ?? 'forward',
        ...(anim.repeatCount !== undefined ? { repeatCount: anim.repeatCount } : {}),
        ...(anim.holdLastFrame !== undefined ? { holdLastFrame: anim.holdLastFrame } : {}),
        ...(anim.frameSize ? { frameSize: { ...anim.frameSize } } : {}),
        ...(anim.anchor ? { anchor: { ...anim.anchor } } : {}),
        ...(anim.nextState !== undefined ? { nextState: anim.nextState } : {}),
        ...(anim.defaultDurationMs !== undefined
          ? { defaultDurationMs: anim.defaultDurationMs }
          : {}),
        reducedMotionFrame: anim.reducedMotionFrame ?? 0,
      };
    }

    return {
      originSchemaVersion: 2,
      id: m.id,
      name: m.name,
      description: m.description,
      version: m.version,
      preview: m.preview,
      attribution: {
        author: m.author,
        license: m.license,
        authorResolved: !isPlaceholderAttribution(m.author),
        licenseResolved: !isPlaceholderAttribution(m.license),
      },
      sprite: {
        ...m.sprite,
        anchor: { ...m.sprite.anchor },
      },
      spriteDimensionsVerified: true,
      ...(m.accentColor !== undefined ? { accentColor: m.accentColor } : {}),
      ...(m.personality ? { personality: { ...m.personality } } : {}),
      supportedMoods: [...m.supportedMoods],
      animations,
      ...(m.behaviors
        ? {
            behaviors: {
              ...m.behaviors,
              ...(m.behaviors.idleIntervalMs
                ? { idleIntervalMs: [...m.behaviors.idleIntervalMs] as [number, number] }
                : {}),
              ...(m.behaviors.walkDistancePx
                ? { walkDistancePx: [...m.behaviors.walkDistancePx] as [number, number] }
                : {}),
              ...(m.behaviors.speechIntervalMs
                ? { speechIntervalMs: [...m.behaviors.speechIntervalMs] as [number, number] }
                : {}),
            },
          }
        : {}),
      fallbacks: m.fallbacks ? { ...m.fallbacks } : {},
    };
  }

  // Legacy v1 -> Normalized v2 runtime shape (without fabricating attribution)
  const v1 = parsed.manifest;
  const animations: Record<string, NormalizedAnimationDef> = {};
  let inferredWidth: number | undefined;
  let inferredHeight: number | undefined;

  for (const [key, anim] of Object.entries(v1.animations)) {
    const frameSize = anim.frameSize
      ? { width: anim.frameSize.width, height: anim.frameSize.height }
      : undefined;
    if (frameSize && inferredWidth === undefined && inferredHeight === undefined) {
      inferredWidth = frameSize.width;
      inferredHeight = frameSize.height;
    }

    animations[key] = {
      file: anim.file,
      frames: anim.frames,
      frameRate: anim.frameRate,
      loop: anim.loop,
      playbackDirection: 'forward',
      ...(frameSize ? { frameSize } : {}),
      reducedMotionFrame: 0,
    };
  }

  const supportedMoods: PetMood[] = [];
  for (const mood of v1.moods) {
    if (KNOWN_MOOD_SET.has(mood) && !supportedMoods.includes(mood as PetMood)) {
      supportedMoods.push(mood as PetMood);
    }
  }
  if (!supportedMoods.includes('idle')) {
    supportedMoods.unshift('idle');
  }

  const rawAuthor = typeof v1.author === 'string' && v1.author.trim().length > 0 ? v1.author.trim() : null;
  const rawLicense =
    typeof v1.license === 'string' && v1.license.trim().length > 0 ? v1.license.trim() : null;

  return {
    originSchemaVersion: 1,
    id: v1.id,
    name: v1.name,
    description: v1.description,
    version: v1.version,
    preview: v1.preview,
    attribution: {
      author: rawAuthor,
      license: rawLicense,
      authorResolved: !isPlaceholderAttribution(rawAuthor),
      licenseResolved: !isPlaceholderAttribution(rawLicense),
    },
    sprite: {
      frameWidth: inferredWidth ?? CHARACTER_ASSET_LIMITS.defaultMasterFrameSize,
      frameHeight: inferredHeight ?? CHARACTER_ASSET_LIMITS.defaultMasterFrameSize,
      pixelRatio: CHARACTER_ASSET_LIMITS.defaultPixelRatio,
      layout: 'horizontal',
      anchor: { ...CHARACTER_ASSET_LIMITS.defaultAnchor },
      defaultFacing: 'right',
    },
    spriteDimensionsVerified: inferredWidth !== undefined && inferredHeight !== undefined,
    ...(v1.personality ? { personality: { ...v1.personality } } : {}),
    supportedMoods,
    animations,
    ...(v1.behaviors
      ? {
          behaviors: {
            ...(v1.behaviors.idleIntervalMs
              ? { idleIntervalMs: [...v1.behaviors.idleIntervalMs] as [number, number] }
              : {}),
            ...(v1.behaviors.walkProbability !== undefined
              ? { walkProbability: v1.behaviors.walkProbability }
              : {}),
            ...(v1.behaviors.walkDistancePx
              ? { walkDistancePx: [...v1.behaviors.walkDistancePx] as [number, number] }
              : {}),
            ...(v1.behaviors.speechIntervalMs
              ? { speechIntervalMs: [...v1.behaviors.speechIntervalMs] as [number, number] }
              : {}),
          },
        }
      : {}),
    fallbacks: {},
  };
}

// ============================================================
// PURE ANIMATION RESOLUTION HELPER
// ============================================================

export interface AnimationResolutionResult<TAnim> {
  animationKey: string;
  definition: TAnim;
  usedFallback: boolean;
  fallbackChain: string[];
  reason: 'direct' | 'explicit-fallback' | 'idle-fallback';
}

export interface ResolvableManifest<TAnim> {
  animations: Record<string, TAnim>;
  fallbacks?: Record<string, string>;
}

/**
 * Pure helper resolving a requested animation state to an available definition.
 *
 * Resolution order:
 * 1. Direct match in `manifest.animations[requestedState]`.
 * 2. Explicit chain in `manifest.fallbacks` (cycle-safe; throws on cycle or missing target).
 * 3. Safe fallback to `'idle'` when no explicit fallback is registered for `requestedState`.
 */
export function resolveAnimationDef<TAnim>(
  manifest: ResolvableManifest<TAnim>,
  requestedState: string
): AnimationResolutionResult<TAnim> {
  const { animations, fallbacks } = manifest;

  if (Object.prototype.hasOwnProperty.call(animations, requestedState)) {
    return {
      animationKey: requestedState,
      definition: animations[requestedState],
      usedFallback: false,
      fallbackChain: [requestedState],
      reason: 'direct',
    };
  }

  // Follow explicit fallback chain if declared for requestedState
  if (fallbacks && Object.prototype.hasOwnProperty.call(fallbacks, requestedState)) {
    const chain: string[] = [requestedState];
    const visited = new Set<string>([requestedState]);
    let current = requestedState;

    while (Object.prototype.hasOwnProperty.call(fallbacks, current)) {
      const next = fallbacks[current];
      if (visited.has(next)) {
        throw new Error(
          `Cyclic animation fallback chain detected: ${[...chain, next].join(' -> ')}`
        );
      }
      visited.add(next);
      chain.push(next);

      if (Object.prototype.hasOwnProperty.call(animations, next)) {
        return {
          animationKey: next,
          definition: animations[next],
          usedFallback: true,
          fallbackChain: chain,
          reason: 'explicit-fallback',
        };
      }
      current = next;
    }

    throw new Error(
      `Invalid animation fallback chain for '${requestedState}': target '${chain[chain.length - 1]}' is not defined in animations`
    );
  }

  // Implicit fallback to 'idle' when no explicit rule exists
  if (Object.prototype.hasOwnProperty.call(animations, 'idle')) {
    return {
      animationKey: 'idle',
      definition: animations.idle,
      usedFallback: true,
      fallbackChain: [requestedState, 'idle'],
      reason: 'idle-fallback',
    };
  }

  throw new Error(
    `Cannot resolve animation '${requestedState}' and manifest does not define required 'idle' fallback`
  );
}

// ============================================================
// PET STATE
// ============================================================

export interface PetState {
  characterId: string;
  mood: PetMood;
  behavior: PetBehavior;
  position: PetPosition;
  alwaysOnTop: boolean;
  visible: boolean;
}
