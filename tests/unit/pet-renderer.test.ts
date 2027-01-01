import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  STAGE_SIZE_CSS,
  MAX_RENDERER_DPR,
  clampDpr,
  computeBackingStoreSize,
  computeDrawRect,
  drawNeutralMidnightFallback,
  drawSpriteFrame,
  formatCompanionAriaLabel,
  resolveAnimationKey,
  resolveRendererCharacter,
  buildSafePreviewUrl,
  type RendererCharacterManifest,
} from '../../src/renderer/src/pet/petRendererHelpers';
import { PetRenderer } from '../../src/renderer/src/pet/PetRenderer';
import { PET_MOODS, type NormalizedCharacterManifest } from '@shared/types/pet';

function makeNormalized(id: string, overrides: Partial<NormalizedCharacterManifest> = {}): NormalizedCharacterManifest {
  return {
    originSchemaVersion: 2,
    id,
    name: `Character ${id}`,
    description: 'Synthetic test character',
    version: '2.0.0',
    preview: 'preview.webp',
    attribution: {
      author: 'Test Author',
      license: 'Test-Only',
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
      idle: {
        file: 'idle.webp',
        frames: 4,
        frameRate: 4,
        loop: true,
        playbackDirection: 'forward',
        reducedMotionFrame: 0,
      },
      walking: {
        file: 'walking.webp',
        frames: 8,
        frameRate: 8,
        loop: true,
        playbackDirection: 'forward',
        reducedMotionFrame: 0,
      },
      celebrating: {
        file: 'celebrating.webp',
        frames: 4,
        frameRate: 10,
        loop: false,
        holdLastFrame: true,
        reducedMotionFrame: 3,
      },
    },
    fallbacks: {},
    ...overrides,
  };
}

function makeRendererChar(
  id: string,
  packStatus: 'ok' | 'degraded' | 'invalid' = 'ok',
  previewAvailable = true
): RendererCharacterManifest {
  const normalized = makeNormalized(id);
  return {
    id,
    name: normalized.name,
    version: normalized.version,
    author: 'Test Author',
    description: normalized.description,
    preview: normalized.preview,
    animations: {
      idle: { file: 'idle.webp', frames: 4, frameRate: 4, loop: true },
    },
    moods: [...PET_MOODS],
    packStatus,
    previewAvailable,
    normalized,
  };
}

function makeMockCtx() {
  return {
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    drawImage: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    roundRect: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    setTransform: vi.fn(),
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
  } as unknown as CanvasRenderingContext2D;
}

describe('petRendererHelpers — DPR, Anchor, Draw Math & Flip', () => {
  it('clamps DPR safely and computes backing store dimensions for Windows scaling levels', () => {
    expect(MAX_RENDERER_DPR).toBe(3);
    expect(clampDpr(undefined)).toBe(1);
    expect(clampDpr(0)).toBe(1);
    expect(clampDpr(-2)).toBe(1);
    expect(clampDpr(NaN)).toBe(1);
    expect(clampDpr(1)).toBe(1);
    expect(clampDpr(1.25)).toBe(1.25);
    expect(clampDpr(1.5)).toBe(1.5);
    expect(clampDpr(2)).toBe(2);
    expect(clampDpr(4)).toBe(3);

    expect(computeBackingStoreSize(STAGE_SIZE_CSS, 1)).toEqual({ width: 160, height: 160, dpr: 1 });
    expect(computeBackingStoreSize(STAGE_SIZE_CSS, 1.25)).toEqual({ width: 200, height: 200, dpr: 1.25 });
    expect(computeBackingStoreSize(STAGE_SIZE_CSS, 1.5)).toEqual({ width: 240, height: 240, dpr: 1.5 });
    expect(computeBackingStoreSize(STAGE_SIZE_CSS, 2)).toEqual({ width: 320, height: 320, dpr: 2 });
    expect(computeBackingStoreSize(STAGE_SIZE_CSS, 4)).toEqual({ width: 480, height: 480, dpr: 3 });
  });

  it('computes exact integer source frame rectangles and preserves aspect ratio with anchor alignment', () => {
    const rect0 = computeDrawRect({
      frameWidth: 320,
      frameHeight: 320,
      stageSizeCss: 160,
      anchor: { x: 0.5, y: 0.92 },
      frameIndex: 2,
    });
    expect(rect0.sx).toBe(640);
    expect(rect0.sy).toBe(0);
    expect(rect0.sw).toBe(320);
    expect(rect0.sh).toBe(320);
    expect(rect0.dw).toBe(160);
    expect(rect0.dh).toBe(160);
    expect(rect0.dx).toBe(0);
    expect(rect0.dy).toBe(0);

    // Non-square frame (e.g. tall sprite 160x320) keeps aspect ratio and anchors feet at y=0.92*160
    const tall = computeDrawRect({
      frameWidth: 160,
      frameHeight: 320,
      stageSizeCss: 160,
      anchor: { x: 0.5, y: 0.92 },
      frameIndex: 1,
    });
    expect(tall.sx).toBe(160);
    expect(tall.dw).toBe(80);
    expect(tall.dh).toBe(160);
    expect(tall.dx).toBe(40);
    expect(tall.dy).toBeCloseTo(0);

    // Per-animation custom anchor override shifts destination consistently
    const customAnchor = computeDrawRect({
      frameWidth: 320,
      frameHeight: 160,
      stageSizeCss: 160,
      anchor: { x: 0.25, y: 0.8 },
      frameIndex: 0,
    });
    expect(customAnchor.dw).toBe(160);
    expect(customAnchor.dh).toBe(80);
    expect(customAnchor.anchorX).toBe(40);
    expect(customAnchor.anchorOffsetX).toBe(40);
    expect(customAnchor.dy).toBeCloseTo(160 * 0.8 - 80 * 0.8);
  });

  it('draws sprite frames unflipped and anchor-centered flipped horizontally', () => {
    const ctx = makeMockCtx();
    const fakeImg = {} as CanvasImageSource;

    drawSpriteFrame(ctx, fakeImg, {
      frameWidth: 320,
      frameHeight: 320,
      stageSizeCss: 160,
      anchor: { x: 0.5, y: 0.92 },
      frameIndex: 3,
      flipX: false,
    });

    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 160, 160);
    expect(ctx.scale).not.toHaveBeenCalled();
    expect(ctx.drawImage).toHaveBeenCalledWith(fakeImg, 960, 0, 320, 320, 0, 0, 160, 160);

    const flippedCtx = makeMockCtx();
    drawSpriteFrame(flippedCtx, fakeImg, {
      frameWidth: 320,
      frameHeight: 320,
      stageSizeCss: 160,
      anchor: { x: 0.5, y: 0.92 },
      frameIndex: 1,
      flipX: true,
    });

    expect(flippedCtx.translate).toHaveBeenCalledWith(80, 0);
    expect(flippedCtx.scale).toHaveBeenCalledWith(-1, 1);
    expect(flippedCtx.drawImage).toHaveBeenCalledWith(fakeImg, 320, 0, 320, 320, -80, 0, 160, 160);
  });

  it('draws neutral Midnight fallback silhouette without errors', () => {
    const ctx = makeMockCtx();
    drawNeutralMidnightFallback(ctx, 160);
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 160, 160);
    expect(ctx.roundRect).toHaveBeenCalled();
    expect(ctx.fill).toHaveBeenCalled();
    expect(ctx.stroke).toHaveBeenCalled();
  });

  it('maps all 8 emotional moods and walking behavior accurately', () => {
    for (const mood of PET_MOODS) {
      expect(resolveAnimationKey(mood, 'idle')).toBe(mood);
    }
    expect(resolveAnimationKey('idle', 'walking')).toBe('walking');
    expect(resolveAnimationKey('happy', 'walking')).toBe('walking');
    expect(PET_MOODS as readonly string[]).not.toContain('walking');
  });

  it('validates pack health and safe preview URLs strictly', () => {
    expect(buildSafePreviewUrl(makeRendererChar('roa-fox', 'ok', true))).toBe(
      'roa-asset://roa-fox/preview.webp'
    );
    expect(buildSafePreviewUrl(makeRendererChar('roa-cat', 'degraded', true))).toBeNull();
    expect(buildSafePreviewUrl(makeRendererChar('roa-fox', 'ok', false))).toBeNull();
    expect(buildSafePreviewUrl(makeRendererChar('roa-fox', 'invalid', true))).toBeNull();
    expect(buildSafePreviewUrl(null)).toBeNull();

    const traversalChar = {
      ...makeRendererChar('roa-fox', 'ok', true),
      preview: '../secret.png',
      normalized: makeNormalized('roa-fox', { preview: '../secret.png' }),
    };
    expect(buildSafePreviewUrl(traversalChar)).toBeNull();

    const degraded = resolveRendererCharacter(makeRendererChar('roa-cat', 'degraded', true));
    expect(degraded.isHealthy).toBe(false);
    expect(degraded.packStatus).toBe('degraded');
  });

  it('formats accessible canvas labels cleanly', () => {
    expect(formatCompanionAriaLabel('Roa Cat', 'idle')).toBe('Roa Cat — idle');
    expect(formatCompanionAriaLabel('Roa Cat', 'reminding', 'Drink water')).toBe(
      'Roa Cat — reminding: Drink water'
    );
    expect(formatCompanionAriaLabel('Roa Cat', 'sad', 'Ignored when not reminding')).toBe(
      'Roa Cat — sad'
    );
    expect(formatCompanionAriaLabel(null, 'excited')).toBe('Companion — excited');
  });
});

describe('PetRenderer SSR & Extensibility', () => {
  it('renders semantic canvas element for any arbitrary synthetic third character', () => {
    const nova = makeRendererChar('roa-nova', 'ok', true);
    nova.name = 'Roa Nova';
    const html = renderToStaticMarkup(
      React.createElement(PetRenderer, {
        character: nova,
        animationKey: 'excited',
        reminderTitle: null,
      })
    );

    expect(html).toContain('<canvas');
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Roa Nova — excited"');
    expect(html).toContain('width="160"');
    expect(html).toContain('height="160"');
    expect(html).toContain('data-animation-key="excited"');
  });
});
