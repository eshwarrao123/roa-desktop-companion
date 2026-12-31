import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

// ============================================================
// CONSTANTS (Mirrors src/shared/types/pet.ts & M21.1 §6 / §7)
// ============================================================

export const PET_MOODS = [
  'idle',
  'happy',
  'sad',
  'sleeping',
  'thinking',
  'excited',
  'reminding',
  'celebrating',
];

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
];

export const LIMITS = {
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
  releaseMinStripBytes: 2048,
  releaseMinPreviewBytes: 2048,
  releaseWarnPackBytes: 3 * 1024 * 1024,
  releaseMaxPackBytes: 10 * 1024 * 1024,
};

const CHARACTER_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const ASSET_FILENAME_RE = /^[a-z0-9][a-z0-9_-]*\.(webp|png)$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;
const ANIM_KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const PLACEHOLDER_RE =
  /^\s*(?:tbd|todo|unresolved|pending|placeholder|unknown|n\/a|none|\?+)\b/i;

export function isPlaceholderAttribution(value) {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  return trimmed.length === 0 || PLACEHOLDER_RE.test(trimmed);
}

// ============================================================
// STRICT v2 ZOD SCHEMA (Parity with src/shared/types/pet.ts)
// ============================================================

const AnchorSchema = z
  .object({
    x: z.number().finite().min(0).max(1),
    y: z.number().finite().min(0).max(1),
  })
  .strict();

const FrameSizeSchema = z
  .object({
    width: z.number().int().min(LIMITS.minFrameDimension).max(LIMITS.maxFrameDimension),
    height: z.number().int().min(LIMITS.minFrameDimension).max(LIMITS.maxFrameDimension),
  })
  .strict();

const RangeTupleSchema = z
  .tuple([z.number().finite().positive(), z.number().finite().positive()])
  .refine(([min, max]) => max >= min, 'Range maximum must be >= minimum');

const SpriteConfigSchema = z
  .object({
    frameWidth: z.number().int().min(LIMITS.minFrameDimension).max(LIMITS.maxFrameDimension),
    frameHeight: z.number().int().min(LIMITS.minFrameDimension).max(LIMITS.maxFrameDimension),
    pixelRatio: z.number().finite().positive().max(4),
    layout: z.literal('horizontal'),
    anchor: AnchorSchema,
    defaultFacing: z.enum(['right', 'left']),
  })
  .strict();

const AnimationDefV2Schema = z
  .object({
    file: z.string().regex(ASSET_FILENAME_RE, 'Unsafe or unsupported asset filename'),
    frames: z.number().int().min(LIMITS.minFrames).max(LIMITS.maxFrames),
    frameRate: z.number().finite().min(LIMITS.minFrameRate).max(LIMITS.maxFrameRate),
    frameDurationsMs: z
      .array(z.number().finite().min(LIMITS.minFrameDurationMs).max(LIMITS.maxFrameDurationMs))
      .min(1)
      .optional(),
    loop: z.boolean(),
    playbackDirection: z.enum(['forward', 'reverse', 'pingpong']).optional(),
    repeatCount: z.number().int().min(LIMITS.minRepeatCount).max(LIMITS.maxRepeatCount).optional(),
    holdLastFrame: z.boolean().optional(),
    frameSize: FrameSizeSchema.optional(),
    anchor: AnchorSchema.optional(),
    nextState: z.string().regex(KEY_RE).optional(),
    defaultDurationMs: z
      .number()
      .int()
      .min(LIMITS.minDefaultDurationMs)
      .max(LIMITS.maxDefaultDurationMs)
      .optional(),
    reducedMotionFrame: z.number().int().nonnegative().optional(),
  })
  .strict();

function findFallbackCycle(fallbacks) {
  for (const startKey of Object.keys(fallbacks)) {
    const chain = [startKey];
    const indexMap = new Map([[startKey, 0]]);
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

export const CharacterManifestV2Schema = z
  .object({
    $schema: z.string().min(1).optional(),
    schemaVersion: z.literal(2),
    id: z.string().regex(CHARACTER_ID_RE, 'Invalid lowercase kebab-case character id'),
    name: z.string().trim().min(1).max(48),
    description: z.string().trim().min(1).max(280),
    author: z.string().trim().min(1).max(80),
    license: z.string().trim().min(1).max(160),
    version: z.string().regex(SEMVER_RE, 'Version must be SemVer (MAJOR.MINOR.PATCH)'),
    preview: z.string().regex(ASSET_FILENAME_RE, 'Unsafe or unsupported preview filename'),
    sprite: SpriteConfigSchema,
    accentColor: z.string().regex(HEX_COLOR_RE).optional(),
    personality: z
      .record(z.string().regex(KEY_RE), z.number().finite().min(0).max(1))
      .refine(
        (obj) => Object.keys(obj).length <= LIMITS.maxPersonalityTraits,
        `At most ${LIMITS.maxPersonalityTraits} personality traits allowed`
      )
      .optional(),
    supportedMoods: z.array(z.enum(PET_MOODS)).min(1),
    animations: z.record(z.string().regex(ANIM_KEY_RE), AnimationDefV2Schema),
    behaviors: z
      .object({
        idleIntervalMs: RangeTupleSchema.optional(),
        walkProbability: z.number().finite().min(0).max(1).optional(),
        walkDistancePx: RangeTupleSchema.optional(),
        walkSpeedPxPerSec: z.number().finite().positive().max(500).optional(),
        ambientNapProbability: z.number().finite().min(0).max(1).optional(),
        ambientThinkingProbability: z.number().finite().min(0).max(1).optional(),
        speechIntervalMs: RangeTupleSchema.optional(),
        reducedMotionDefault: z.boolean().optional(),
      })
      .strict()
      .optional(),
    fallbacks: z.record(z.string().regex(ANIM_KEY_RE), z.string().regex(ANIM_KEY_RE)).optional(),
  })
  .strict()
  .superRefine((manifest, ctx) => {
    const { animations, sprite, supportedMoods, fallbacks } = manifest;

    if (!Object.prototype.hasOwnProperty.call(animations, 'idle')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['animations', 'idle'],
        message: "Manifest must define an 'idle' animation",
      });
    }

    if (!supportedMoods.includes('idle')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['supportedMoods'],
        message: "supportedMoods must include 'idle'",
      });
    }

    const seen = new Set();
    supportedMoods.forEach((mood, idx) => {
      if (seen.has(mood)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['supportedMoods', idx],
          message: `Duplicate mood '${mood}' in supportedMoods`,
        });
      }
      seen.add(mood);
    });

    for (const [key, anim] of Object.entries(animations)) {
      if (anim.frameDurationsMs && anim.frameDurationsMs.length !== anim.frames) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['animations', key, 'frameDurationsMs'],
          message: `frameDurationsMs length (${anim.frameDurationsMs.length}) must equal frames (${anim.frames})`,
        });
      }
      if (anim.reducedMotionFrame !== undefined && anim.reducedMotionFrame >= anim.frames) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['animations', key, 'reducedMotionFrame'],
          message: `reducedMotionFrame (${anim.reducedMotionFrame}) must be < frames (${anim.frames})`,
        });
      }
      const w = anim.frameSize?.width ?? sprite.frameWidth;
      const h = anim.frameSize?.height ?? sprite.frameHeight;
      if (w * anim.frames > LIMITS.maxStripWidth) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['animations', key, 'frames'],
          message: `Horizontal strip width (${w * anim.frames}px) exceeds GPU safety limit (${LIMITS.maxStripWidth}px)`,
        });
      }
      if (h > LIMITS.maxStripHeight) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['animations', key, 'frameSize', 'height'],
          message: `Strip height (${h}px) exceeds limit (${LIMITS.maxStripHeight}px)`,
        });
      }
      if (anim.nextState !== undefined && !Object.prototype.hasOwnProperty.call(animations, anim.nextState)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['animations', key, 'nextState'],
          message: `nextState '${anim.nextState}' does not reference a defined animation`,
        });
      }
    }

    if (fallbacks) {
      for (const [src, target] of Object.entries(fallbacks)) {
        if (!Object.prototype.hasOwnProperty.call(animations, target)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['fallbacks', src],
            message: `Fallback target '${target}' does not reference a defined animation`,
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

    for (const mood of supportedMoods) {
      if (Object.prototype.hasOwnProperty.call(animations, mood)) continue;
      const target = fallbacks?.[mood];
      if (!target || !Object.prototype.hasOwnProperty.call(animations, target)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['supportedMoods'],
          message: `Supported mood '${mood}' has neither a direct animation nor a valid fallback`,
        });
      }
    }
  });

// ============================================================
// PURE-NODE BINARY IMAGE INSPECTION (PNG full decode + WebP chunks)
// ============================================================

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xff];
  }
  return (c ^ 0xffffffff) >>> 0;
}

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/**
 * Fully validates PNG container, chunk CRCs, dimensions, alpha channel,
 * and zlib-inflated scanline byte length.
 */
function inspectPng(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    return { ok: false, error: 'Invalid PNG signature' };
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = 0;
  let sawIhdr = false;
  let sawIend = false;
  let hasTrns = false;
  const idatChunks = [];

  while (offset < buf.length) {
    if (offset + 12 > buf.length) {
      return { ok: false, error: 'Truncated PNG chunk header' };
    }
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    const crcEnd = dataEnd + 4;

    if (crcEnd > buf.length) {
      return { ok: false, error: `Truncated PNG chunk '${type}'` };
    }

    const expectedCrc = buf.readUInt32BE(dataEnd);
    const actualCrc = crc32(buf.subarray(offset + 4, dataEnd));
    if (expectedCrc !== actualCrc) {
      return { ok: false, error: `CRC mismatch in PNG chunk '${type}'` };
    }

    const payload = buf.subarray(dataStart, dataEnd);
    if (!sawIhdr) {
      if (type !== 'IHDR' || len !== 13) {
        return { ok: false, error: 'PNG must begin with valid 13-byte IHDR chunk' };
      }
      width = payload.readUInt32BE(0);
      height = payload.readUInt32BE(4);
      bitDepth = payload[8];
      colorType = payload[9];
      const compression = payload[10];
      const filter = payload[11];
      interlace = payload[12];
      if (width === 0 || height === 0) {
        return { ok: false, error: `Invalid zero PNG dimensions (${width}x${height})` };
      }
      if (compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1)) {
        return { ok: false, error: 'Unsupported PNG compression/filter/interlace parameters' };
      }
      sawIhdr = true;
    } else if (type === 'IDAT') {
      idatChunks.push(payload);
    } else if (type === 'tRNS') {
      hasTrns = true;
    } else if (type === 'IEND') {
      sawIend = true;
      offset = crcEnd;
      break;
    }

    offset = crcEnd;
  }

  if (!sawIhdr || !sawIend || idatChunks.length === 0) {
    return { ok: false, error: 'Incomplete PNG (missing IHDR, IDAT, or IEND)' };
  }

  // Verify zlib stream integrity and scanline byte length for non-interlaced PNGs
  let inflated;
  try {
    inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  } catch (err) {
    return { ok: false, error: `Corrupt PNG IDAT zlib stream: ${err.message}` };
  }

  const channelsByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsByType[colorType];
  if (!channels) {
    return { ok: false, error: `Unsupported PNG color type: ${colorType}` };
  }

  if (interlace === 0) {
    const bitsPerPixel = channels * bitDepth;
    const expectedBytes = height * (1 + Math.ceil((width * bitsPerPixel) / 8));
    if (inflated.length !== expectedBytes) {
      return {
        ok: false,
        error: `PNG decoded pixel length mismatch (got ${inflated.length}, expected ${expectedBytes})`,
      };
    }
  }

  const hasAlpha = colorType === 4 || colorType === 6 || (colorType === 3 && hasTrns);

  return {
    ok: true,
    format: 'png',
    width,
    height,
    hasAlpha,
    verificationLevel: 'full-zlib-crc-header',
  };
}

function readUInt24LE(buf, offset) {
  return buf[offset] | (buf[offset + 1] << 8) | (buf[offset + 2] << 16);
}

/**
 * Validates WebP RIFF container, chunk bounds/padding, dimensions, and declared
 * alpha flag across VP8X / VP8L / VP8 / ALPH chunks.
 *
 * Explicit limitation: pure-Node inspection cannot fully decode the VP8/VP8L
 * pixel bitstream without a native/WASM decoder or Chromium `createImageBitmap`.
 */
function inspectWebp(buf) {
  if (buf.length < 12) {
    return { ok: false, error: 'File too small to be a valid WebP image' };
  }
  const riff = buf.subarray(0, 4).toString('ascii');
  const riffSize = buf.readUInt32LE(4);
  const webp = buf.subarray(8, 12).toString('ascii');
  if (riff !== 'RIFF' || webp !== 'WEBP') {
    return { ok: false, error: 'Invalid WebP RIFF/WEBP signature' };
  }
  if (riffSize + 8 !== buf.length) {
    return {
      ok: false,
      error: `Truncated or mismatched WebP RIFF size (header=${riffSize + 8}, actual=${buf.length})`,
    };
  }

  let offset = 12;
  let width = 0;
  let height = 0;
  let hasAlphaFlag = false;
  let hasAlphChunk = false;
  let sawVp8x = false;
  let sawImageChunk = false;
  let chunkFormat = null;
  let vp8lAlphaBit = null;

  while (offset < buf.length) {
    if (offset + 8 > buf.length) {
      return { ok: false, error: 'Truncated WebP chunk header' };
    }
    const fourcc = buf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkSize;
    const paddedEnd = dataEnd + (chunkSize % 2);

    if (dataEnd > buf.length || paddedEnd > buf.length) {
      return { ok: false, error: `Truncated WebP chunk '${fourcc}'` };
    }
    const payload = buf.subarray(dataStart, dataEnd);

    if (fourcc === 'VP8X') {
      if (chunkSize !== 10) {
        return { ok: false, error: `Invalid VP8X chunk size (${chunkSize}, expected 10)` };
      }
      const flags = payload[0];
      hasAlphaFlag = (flags & 0x10) !== 0;
      width = 1 + readUInt24LE(payload, 4);
      height = 1 + readUInt24LE(payload, 7);
      sawVp8x = true;
    } else if (fourcc === 'VP8L') {
      if (chunkSize < 5 || payload[0] !== 0x2f) {
        return { ok: false, error: 'Invalid VP8L lossless bitstream header' };
      }
      const bits = payload.readUInt32LE(1);
      const w = 1 + (bits & 0x3fff);
      const h = 1 + ((bits >>> 14) & 0x3fff);
      const alpha = ((bits >>> 28) & 1) === 1;
      const version = (bits >>> 29) & 0x7;
      if (version !== 0) {
        return { ok: false, error: `Unsupported VP8L version (${version})` };
      }
      if (sawVp8x && (w !== width || h !== height)) {
        return {
          ok: false,
          error: `WebP VP8L dimensions (${w}x${h}) conflict with VP8X canvas (${width}x${height})`,
        };
      }
      width = w;
      height = h;
      vp8lAlphaBit = alpha;
      sawImageChunk = true;
      chunkFormat = 'VP8L';
    } else if (fourcc === 'VP8 ') {
      if (chunkSize < 10) {
        return { ok: false, error: 'Truncated VP8 lossy frame header' };
      }
      // Verify keyframe indicator (LSB of byte 0 == 0) and start code 0x9d 0x01 0x2a
      if ((payload[0] & 1) !== 0) {
        return { ok: false, error: 'VP8 frame is not a valid keyframe' };
      }
      if (payload[3] !== 0x9d || payload[4] !== 0x01 || payload[5] !== 0x2a) {
        return { ok: false, error: 'Invalid VP8 keyframe start code' };
      }
      const w = payload.readUInt16LE(6) & 0x3fff;
      const h = payload.readUInt16LE(8) & 0x3fff;
      if (sawVp8x && (w !== width || h !== height)) {
        return {
          ok: false,
          error: `WebP VP8 dimensions (${w}x${h}) conflict with VP8X canvas (${width}x${height})`,
        };
      }
      width = w;
      height = h;
      sawImageChunk = true;
      chunkFormat = 'VP8';
    } else if (fourcc === 'ALPH') {
      if (chunkSize < 1) {
        return { ok: false, error: 'Empty WebP ALPH chunk' };
      }
      hasAlphChunk = true;
    }

    offset = paddedEnd;
  }

  if (!sawImageChunk || width === 0 || height === 0) {
    return { ok: false, error: 'WebP file missing valid VP8/VP8L image chunk or zero dimensions' };
  }

  // Require real chunk-level alpha declaration:
  // - For VP8L: alpha bit in VP8L header (and VP8X flag must agree if present)
  // - For VP8 : both VP8X alpha flag and ALPH chunk
  const hasAlpha =
    chunkFormat === 'VP8L'
      ? vp8lAlphaBit === true && (!sawVp8x || hasAlphaFlag)
      : chunkFormat === 'VP8'
        ? sawVp8x && hasAlphaFlag && hasAlphChunk
        : false;

  return {
    ok: true,
    format: 'webp',
    width,
    height,
    hasAlpha,
    chunkFormat,
    verificationLevel: 'container-chunk-header-only',
    limitation:
      'Pure-Node WebP inspection verifies RIFF size, chunk bounds, header dimensions, and declared alpha flag/ALPH chunk, but does not fully decode VP8/VP8L pixel bitstreams (verify pixel decode via Chromium/Electron createImageBitmap).',
  };
}

export function inspectImageBuffer(buf, declaredExt) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { ok: false, error: 'Empty or unreadable image buffer' };
  }

  const isPngSig = buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIG);
  const isWebpSig =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP';

  const detected = isPngSig ? 'png' : isWebpSig ? 'webp' : 'unknown';

  if (detected === 'unknown') {
    return { ok: false, error: 'Unrecognized binary image signature (expected PNG or WebP)' };
  }
  if (declaredExt && detected !== declaredExt) {
    return {
      ok: false,
      error: `Image format mismatch: extension is .${declaredExt} but binary content is ${detected.toUpperCase()}`,
    };
  }

  return detected === 'png' ? inspectPng(buf) : inspectWebp(buf);
}

// ============================================================
// PACK & DIRECTORY VALIDATION
// ============================================================

function assertSafeRelativeFile(charDir, fileName) {
  if (!ASSET_FILENAME_RE.test(fileName)) {
    return {
      ok: false,
      error: `Unsafe or unsupported asset filename '${fileName}' (must match ${ASSET_FILENAME_RE})`,
    };
  }
  const realRoot = fs.realpathSync(charDir);
  const fullPath = path.join(realRoot, fileName);

  let stat;
  try {
    stat = fs.lstatSync(fullPath);
  } catch {
    return { ok: false, error: `Missing referenced asset file '${fileName}'` };
  }

  if (stat.isSymbolicLink()) {
    return { ok: false, error: `Asset '${fileName}' must not be a symbolic link` };
  }
  if (!stat.isFile()) {
    return { ok: false, error: `Asset '${fileName}' is not a regular file` };
  }

  const resolved = fs.realpathSync(fullPath);
  if (path.dirname(resolved) !== realRoot) {
    return { ok: false, error: `Asset '${fileName}' escapes character directory` };
  }

  return { ok: true, fullPath, size: stat.size };
}

export function validateCharacterPack(charDir, mode) {
  const dirName = path.basename(charDir);
  const errors = [];
  const warnings = [];
  const limitations = new Set();
  const isRelease = mode === 'release';

  const manifestPath = path.join(charDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return {
      id: dirName,
      dirName,
      ok: false,
      errors: [`Missing manifest.json in '${dirName}'`],
      warnings,
      limitations: [],
      totalBytes: 0,
      filesChecked: 0,
    };
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch (err) {
    return {
      id: dirName,
      dirName,
      ok: false,
      errors: [`Invalid JSON in manifest.json: ${err.message}`],
      warnings,
      limitations: [],
      totalBytes: 0,
      filesChecked: 0,
    };
  }

  const parseResult = CharacterManifestV2Schema.safeParse(raw);
  if (!parseResult.success) {
    for (const issue of parseResult.error.issues) {
      const pathStr = issue.path.length > 0 ? issue.path.join('.') : '<root>';
      errors.push(`manifest.${pathStr}: ${issue.message}`);
    }
    return {
      id: typeof raw?.id === 'string' ? raw.id : dirName,
      dirName,
      ok: false,
      errors,
      warnings,
      limitations: [],
      totalBytes: 0,
      filesChecked: 0,
    };
  }

  const manifest = parseResult.data;

  // 1. Directory name must match manifest ID
  if (manifest.id !== dirName) {
    errors.push(`Manifest id '${manifest.id}' does not match directory name '${dirName}'`);
  }

  // 2. Release mode: require confirmed non-placeholder author & license
  if (isRelease) {
    if (isPlaceholderAttribution(manifest.author)) {
      errors.push(
        `manifest.author ('${manifest.author}') is an unresolved placeholder; confirm actual creator/copyright owner before release`
      );
    }
    if (isPlaceholderAttribution(manifest.license)) {
      errors.push(
        `manifest.license ('${manifest.license}') is an unresolved placeholder; confirm ownership/redistribution license before release`
      );
    }

    // 3. Release mode: require all 9 canonical animation states
    for (const requiredKey of PET_ANIMATIONS) {
      if (!Object.prototype.hasOwnProperty.call(manifest.animations, requiredKey)) {
        errors.push(`Missing required canonical animation state '${requiredKey}' for release pack`);
      }
    }
  }

  let totalBytes = 0;
  let filesChecked = 0;
  const checkedFiles = new Map();

  function inspectAsset(label, fileName, expectedWidth, expectedHeight, isPreview) {
    const fileCheck = assertSafeRelativeFile(charDir, fileName);
    if (!fileCheck.ok) {
      errors.push(`${label}: ${fileCheck.error}`);
      return;
    }

    if (!checkedFiles.has(fileName)) {
      checkedFiles.set(fileName, fileCheck.size);
      totalBytes += fileCheck.size;
      filesChecked += 1;
    }

    if (isRelease) {
      const minBytes = isPreview ? LIMITS.releaseMinPreviewBytes : LIMITS.releaseMinStripBytes;
      if (fileCheck.size < minBytes) {
        errors.push(
          `${label} ('${fileName}'): file size ${fileCheck.size}B is below release minimum (${minBytes}B — likely a stub/placeholder)`
        );
      }
    }

    let buf;
    try {
      buf = fs.readFileSync(fileCheck.fullPath);
    } catch (err) {
      errors.push(`${label} ('${fileName}'): failed to read file: ${err.message}`);
      return;
    }

    const declaredExt = path.extname(fileName).slice(1).toLowerCase();
    const img = inspectImageBuffer(buf, declaredExt);
    if (!img.ok) {
      errors.push(`${label} ('${fileName}'): ${img.error}`);
      return;
    }

    if (img.limitation) {
      limitations.add(img.limitation);
    }

    if (img.width !== expectedWidth || img.height !== expectedHeight) {
      errors.push(
        `${label} ('${fileName}'): dimension mismatch (actual ${img.width}x${img.height}, expected ${expectedWidth}x${expectedHeight})`
      );
    }

    if (img.width > LIMITS.maxStripWidth || img.height > LIMITS.maxStripHeight) {
      errors.push(
        `${label} ('${fileName}'): dimensions ${img.width}x${img.height} exceed GPU limit ${LIMITS.maxStripWidth}x${LIMITS.maxStripHeight}`
      );
    }

    if (!img.hasAlpha) {
      errors.push(
        `${label} ('${fileName}'): missing alpha transparency channel (RGBA straight alpha required)`
      );
    }
  }

  // Validate preview
  inspectAsset('preview', manifest.preview, manifest.sprite.frameWidth, manifest.sprite.frameHeight, true);

  // Validate every declared animation strip
  for (const [key, anim] of Object.entries(manifest.animations)) {
    const fw = anim.frameSize?.width ?? manifest.sprite.frameWidth;
    const fh = anim.frameSize?.height ?? manifest.sprite.frameHeight;
    inspectAsset(`animations.${key}`, anim.file, fw * anim.frames, fh, false);
  }

  // Release pack compressed size budget
  if (isRelease) {
    if (totalBytes > LIMITS.releaseMaxPackBytes) {
      errors.push(
        `Total pack asset size (${(totalBytes / 1024 / 1024).toFixed(2)} MiB) exceeds release maximum (10.00 MiB)`
      );
    } else if (totalBytes > LIMITS.releaseWarnPackBytes) {
      warnings.push(
        `Total pack asset size (${(totalBytes / 1024 / 1024).toFixed(2)} MiB) exceeds target estimate (3.00 MiB)`
      );
    }
  }

  return {
    id: manifest.id,
    dirName,
    ok: errors.length === 0,
    errors,
    warnings,
    limitations: Array.from(limitations),
    totalBytes,
    filesChecked,
  };
}

export function validateCharacterDirectory(rootDir, mode) {
  if (mode !== 'fixtures' && mode !== 'release') {
    throw new Error(`Invalid validation mode: '${mode}'. Expected 'fixtures' or 'release'.`);
  }

  if (!fs.existsSync(rootDir)) {
    return {
      mode,
      rootDir,
      ok: false,
      packs: [],
      errors: [`Character directory does not exist: ${rootDir}`],
    };
  }

  const entries = fs.readdirSync(rootDir, { withFileTypes: true }).filter((e) => e.isDirectory());
  if (entries.length === 0) {
    return {
      mode,
      rootDir,
      ok: false,
      packs: [],
      errors: [`No character pack directories found in ${rootDir}`],
    };
  }

  const packs = [];
  const globalErrors = [];
  const seenIds = new Map();

  for (const entry of entries) {
    const packResult = validateCharacterPack(path.join(rootDir, entry.name), mode);
    packs.push(packResult);

    if (seenIds.has(packResult.id)) {
      const prevDir = seenIds.get(packResult.id);
      const msg = `Duplicate character id '${packResult.id}' found in '${prevDir}' and '${entry.name}'`;
      packResult.errors.push(msg);
      packResult.ok = false;
      globalErrors.push(msg);
    } else {
      seenIds.set(packResult.id, entry.name);
    }
  }

  return {
    mode,
    rootDir,
    ok: globalErrors.length === 0 && packs.every((p) => p.ok),
    packs,
    errors: globalErrors,
  };
}

export function parseCliArgs(argv) {
  let mode = null;
  for (const arg of argv) {
    if (arg.startsWith('--mode=')) {
      if (mode !== null) {
        return { ok: false, error: 'Duplicate --mode argument provided.' };
      }
      mode = arg.slice('--mode='.length);
    } else {
      return { ok: false, error: `Unknown argument: '${arg}'. Expected only --mode=fixtures or --mode=release.` };
    }
  }

  if (mode === null) {
    return { ok: false, error: 'Missing required argument: --mode=fixtures or --mode=release.' };
  }
  if (mode !== 'fixtures' && mode !== 'release') {
    return { ok: false, error: `Unsupported mode '${mode}'. Expected 'fixtures' or 'release'.` };
  }
  return { ok: true, mode };
}

function runCli() {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`[validate-character-assets] ERROR: ${parsed.error}`);
    process.exit(1);
  }

  const { mode } = parsed;
  const cwd = process.cwd();
  const rootDir =
    mode === 'fixtures'
      ? path.join(cwd, 'tests', 'fixtures', 'character-assets')
      : path.join(cwd, 'assets', 'characters');

  console.log(`[validate-character-assets] Mode: ${mode}`);
  console.log(`[validate-character-assets] Scanning: ${rootDir}`);

  const result = validateCharacterDirectory(rootDir, mode);
  const allLimitations = new Set();

  if (result.errors.length > 0 && result.packs.length === 0) {
    for (const err of result.errors) {
      console.error(`  FAIL: ${err}`);
    }
    process.exit(1);
  }

  let passedCount = 0;
  let failedCount = 0;

  for (const pack of result.packs) {
    if (pack.ok) {
      passedCount += 1;
      console.log(
        `  PASS  ${pack.id} (${pack.filesChecked} unique files, ${(pack.totalBytes / 1024).toFixed(1)} KiB)`
      );
    } else {
      failedCount += 1;
      console.error(`  FAIL  ${pack.id} (${pack.errors.length} error(s))`);
      for (const err of pack.errors) {
        console.error(`        - ${err}`);
      }
    }
    for (const warn of pack.warnings) {
      console.warn(`        WARN: ${warn}`);
    }
    for (const lim of pack.limitations) {
      allLimitations.add(lim);
    }
  }

  if (allLimitations.size > 0) {
    console.log('\n[validate-character-assets] Image inspection notes:');
    for (const lim of allLimitations) {
      console.log(`  NOTE: ${lim}`);
    }
  }

  console.log(
    `\n[validate-character-assets] Summary (${mode}): ${passedCount} passed, ${failedCount} failed (total ${result.packs.length})`
  );

  if (!result.ok) {
    process.exit(1);
  }
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  runCli();
}
