import {
  normalizeCharacterManifest,
  type Anchor,
  type CharacterManifest,
  type NormalizedCharacterManifest,
  type PetAnimation,
  type PetBehavior,
  type PetMood,
} from '@shared/types/pet';
import { buildValidatedAssetUrl } from './engine/AssetLoader';

/** Provisional logical Canvas 2D stage dimensions (M21.1 §4.3). */
export const STAGE_SIZE_CSS = 160;

/** Maximum clamped devicePixelRatio for backing-store scaling (M21.1 §8.2). */
export const MAX_RENDERER_DPR = 3;

export type CharacterPackStatus = 'ok' | 'degraded' | 'invalid';

/**
 * Renderer-side view of the backward-compatible manifest returned by CharacterRegistry IPC.
 * Contains no filesystem paths or internal registry structures.
 */
export interface RendererCharacterManifest extends CharacterManifest {
  packStatus?: CharacterPackStatus;
  previewAvailable?: boolean;
  normalized?: NormalizedCharacterManifest;
}

export interface ResolvedRendererCharacter {
  readonly manifest: NormalizedCharacterManifest | null;
  readonly packStatus: CharacterPackStatus;
  readonly previewAvailable: boolean;
  readonly isHealthy: boolean;
}

export interface DrawRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
  readonly anchorX: number;
  readonly anchorOffsetX: number;
}

/**
 * Clamps devicePixelRatio safely to [1, MAX_RENDERER_DPR].
 */
export function clampDpr(rawDpr: number | undefined): number {
  if (typeof rawDpr !== 'number' || !Number.isFinite(rawDpr) || rawDpr <= 0) {
    return 1;
  }
  return Math.min(Math.max(rawDpr, 1), MAX_RENDERER_DPR);
}

/**
 * Computes physical Canvas backing-store dimensions from logical stage size and DPR.
 */
export function computeBackingStoreSize(
  stageSizeCss: number,
  rawDpr: number | undefined
): { width: number; height: number; dpr: number } {
  const dpr = clampDpr(rawDpr);
  const px = Math.round(stageSizeCss * dpr);
  return { width: px, height: px, dpr };
}

/**
 * Maps existing mood + behavior signals to one of the 9 canonical animation keys.
 * `walking` remains a behavior/animation key, never a PetMood.
 */
export function resolveAnimationKey(mood: PetMood, behavior: PetBehavior): PetAnimation {
  return behavior === 'walking' ? 'walking' : mood;
}

/**
 * Strips renderer-only metadata extensions before calling the strict M21.2a normalizer.
 */
function stripRendererExtensions(raw: RendererCharacterManifest): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...(raw as unknown as Record<string, unknown>) };
  delete copy.packStatus;
  delete copy.previewAvailable;
  delete copy.normalized;
  return copy;
}

/**
 * Resolves a renderer-facing CharacterManifest into a NormalizedCharacterManifest
 * plus trusted pack-health status for safe fallback gating.
 */
export function resolveRendererCharacter(
  character: CharacterManifest | null | undefined
): ResolvedRendererCharacter {
  if (!character || typeof character !== 'object') {
    return {
      manifest: null,
      packStatus: 'invalid',
      previewAvailable: false,
      isHealthy: false,
    };
  }

  const extended = character as RendererCharacterManifest;
  const packStatus: CharacterPackStatus = extended.packStatus ?? 'ok';
  const previewAvailable =
    extended.previewAvailable !== undefined ? extended.previewAvailable : packStatus === 'ok';

  let manifest: NormalizedCharacterManifest | null = null;
  if (extended.normalized && typeof extended.normalized === 'object') {
    manifest = extended.normalized;
  } else {
    try {
      manifest = normalizeCharacterManifest(stripRendererExtensions(extended));
    } catch {
      return {
        manifest: null,
        packStatus: 'invalid',
        previewAvailable: false,
        isHealthy: false,
      };
    }
  }

  const isHealthy = packStatus === 'ok' && manifest !== null;
  return { manifest, packStatus, previewAvailable, isHealthy };
}

/**
 * Builds a validated `roa-asset://<id>/<preview>` URL for a healthy character pack.
 * Returns `null` when the pack is degraded/invalid, preview is missing, or URL validation fails.
 */
export function buildSafePreviewUrl(
  character: CharacterManifest | null | undefined
): string | null {
  const resolved = resolveRendererCharacter(character);
  if (!resolved.isHealthy || !resolved.previewAvailable || !resolved.manifest) {
    return null;
  }

  try {
    return buildValidatedAssetUrl(resolved.manifest.id, resolved.manifest.preview).url;
  } catch {
    return null;
  }
}

/**
 * Computes integer source-frame rectangle and aspect-ratio-preserving destination
 * placement anchored to the manifest's normalized anchor (`{ x: 0.50, y: 0.92 }` baseline).
 */
export function computeDrawRect(params: {
  frameWidth: number;
  frameHeight: number;
  stageSizeCss: number;
  anchor: Anchor;
  frameIndex: number;
}): DrawRect {
  const sw = Math.max(1, Math.round(params.frameWidth));
  const sh = Math.max(1, Math.round(params.frameHeight));
  const sx = Math.max(0, Math.round(params.frameIndex)) * sw;
  const sy = 0;

  const scale = Math.min(params.stageSizeCss / sw, params.stageSizeCss / sh);
  const dw = sw * scale;
  const dh = sh * scale;

  const anchorX = params.stageSizeCss * params.anchor.x;
  const anchorY = params.stageSizeCss * params.anchor.y;
  const anchorOffsetX = dw * params.anchor.x;
  const anchorOffsetY = dh * params.anchor.y;

  const dx = anchorX - anchorOffsetX;
  const dy = anchorY - anchorOffsetY;

  return { sx, sy, sw, sh, dx, dy, dw, dh, anchorX, anchorOffsetX };
}

/**
 * Draws a single frame from a decoded sprite strip onto `ctx` with exact integer
 * source coordinates, manifest anchor alignment, and anchor-centered horizontal flip.
 */
export function drawSpriteFrame(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  params: {
    frameWidth: number;
    frameHeight: number;
    stageSizeCss: number;
    anchor: Anchor;
    frameIndex: number;
    flipX: boolean;
  }
): DrawRect {
  const rect = computeDrawRect(params);

  ctx.clearRect(0, 0, params.stageSizeCss, params.stageSizeCss);
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) {
    ctx.imageSmoothingQuality = 'high';
  }

  ctx.save();
  if (params.flipX) {
    ctx.translate(rect.anchorX, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(
      source,
      rect.sx,
      rect.sy,
      rect.sw,
      rect.sh,
      -rect.anchorOffsetX,
      rect.dy,
      rect.dw,
      rect.dh
    );
  } else {
    ctx.drawImage(
      source,
      rect.sx,
      rect.sy,
      rect.sw,
      rect.sh,
      rect.dx,
      rect.dy,
      rect.dw,
      rect.dh
    );
  }
  ctx.restore();

  return rect;
}

/**
 * Draws the single generic, character-neutral Midnight Companion fallback silhouette.
 * Deliberately free of Cat/Bunny identity, emojis, broken-image icons, or neon effects.
 */
export function drawNeutralMidnightFallback(
  ctx: CanvasRenderingContext2D,
  stageSizeCss: number = STAGE_SIZE_CSS
): void {
  const cx = stageSizeCss * 0.5;
  const groundY = stageSizeCss * 0.92;
  const bodyW = stageSizeCss * 0.48;
  const bodyH = stageSizeCss * 0.52;
  const bodyX = cx - bodyW / 2;
  const bodyY = groundY - bodyH - stageSizeCss * 0.04;
  const radius = bodyW * 0.44;

  ctx.clearRect(0, 0, stageSizeCss, stageSizeCss);
  ctx.save();

  // Soft ground shadow
  ctx.beginPath();
  ctx.ellipse(cx, groundY, bodyW * 0.42, stageSizeCss * 0.032, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(8, 10, 9, 0.35)';
  ctx.fill();

  // Neutral rounded companion silhouette (Midnight surface + hairline border)
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(bodyX, bodyY, bodyW, bodyH, radius);
  } else {
    ctx.arc(cx, bodyY + bodyH / 2, bodyW / 2, 0, Math.PI * 2);
  }
  ctx.fillStyle = '#0F1210';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#303631';
  ctx.stroke();

  // Calm inner sage presence ring (signals companion active without pretending to be final art)
  ctx.beginPath();
  ctx.arc(cx, bodyY + bodyH * 0.46, bodyW * 0.16, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#91C4A0';
  ctx.stroke();

  // Minimal centered neutral core dot
  ctx.beginPath();
  ctx.arc(cx, bodyY + bodyH * 0.46, bodyW * 0.045, 0, Math.PI * 2);
  ctx.fillStyle = '#91C4A0';
  ctx.fill();

  ctx.restore();
}

/**
 * Formats accessible label text for the companion canvas.
 */
export function formatCompanionAriaLabel(
  characterName: string | undefined | null,
  animationKey: PetAnimation,
  reminderTitle?: string | null
): string {
  const name = characterName && characterName.trim().length > 0 ? characterName.trim() : 'Companion';
  const trimmedReminder = reminderTitle?.trim();
  if (trimmedReminder && animationKey === 'reminding') {
    return `${name} — ${animationKey}: ${trimmedReminder}`;
  }
  return `${name} — ${animationKey}`;
}
