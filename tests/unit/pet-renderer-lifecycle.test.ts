import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Minimal deterministic React hook runtime for testing PetRenderer's real effects & listeners
// in Vitest's node environment without adding jsdom or new dependencies.
interface HookSlot {
  value?: unknown;
  deps?: unknown[];
  cleanup?: (() => void) | void;
}

const hookRuntime = {
  slots: [] as HookSlot[],
  cursor: 0,
  pendingEffects: [] as Array<{ slot: HookSlot; effect: () => (() => void) | void; deps?: unknown[] }>,
  stateRenderCount: 0,
  reset() {
    this.slots = [];
    this.cursor = 0;
    this.pendingEffects = [];
    this.stateRenderCount = 0;
  },
  depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    return prev.some((v, i) => !Object.is(v, next[i]));
  },
};

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useRef: (initial: unknown) => {
      const idx = hookRuntime.cursor++;
      if (!hookRuntime.slots[idx]) {
        hookRuntime.slots[idx] = { value: { current: initial } };
      }
      return hookRuntime.slots[idx].value;
    },
    useState: (initial: unknown) => {
      const idx = hookRuntime.cursor++;
      if (!hookRuntime.slots[idx]) {
        hookRuntime.slots[idx] = {
          value: typeof initial === 'function' ? (initial as () => unknown)() : initial,
        };
      }
      const slot = hookRuntime.slots[idx];
      const setState = (updater: unknown) => {
        const next =
          typeof updater === 'function' ? (updater as (p: unknown) => unknown)(slot.value) : updater;
        if (!Object.is(slot.value, next)) {
          slot.value = next;
          hookRuntime.stateRenderCount += 1;
        }
      };
      return [slot.value, setState];
    },
    useEffect: (effect: () => (() => void) | void, deps?: unknown[]) => {
      const idx = hookRuntime.cursor++;
      const slot = hookRuntime.slots[idx] ?? (hookRuntime.slots[idx] = {});
      if (hookRuntime.depsChanged(slot.deps, deps)) {
        hookRuntime.pendingEffects.push({ slot, effect, deps });
      }
    },
  };
});

import React from 'react';
import { PetRenderer, type PetRendererProps, type PetRendererStatus } from '../../src/renderer/src/pet/PetRenderer';
import {
  AssetLoader,
  type ImageBitmapLike,
} from '../../src/renderer/src/pet/engine/AssetLoader';
import {
  AnimationPlayer,
  type AnimationScheduler,
} from '../../src/renderer/src/pet/engine/AnimationPlayer';
import { PET_MOODS, type NormalizedCharacterManifest } from '@shared/types/pet';
import type { RendererCharacterManifest } from '../../src/renderer/src/pet/petRendererHelpers';

interface TrackedBitmap extends ImageBitmapLike {
  label: string;
  closeCalls: number;
}

class FakeScheduler implements AnimationScheduler {
  public nowMs = 0;
  private nextId = 1;
  private timeouts = new Map<number, { fireAt: number; cb: () => void }>();
  private rafs = new Map<number, (ts: number) => void>();

  now() {
    return this.nowMs;
  }
  setTimeout(cb: () => void, delayMs: number) {
    const id = this.nextId++;
    this.timeouts.set(id, { fireAt: this.nowMs + Math.max(0, delayMs), cb });
    return id;
  }
  clearTimeout(handle: unknown) {
    this.timeouts.delete(handle as number);
  }
  requestAnimationFrame(cb: (ts: number) => void) {
    const id = this.nextId++;
    this.rafs.set(id, cb);
    return id;
  }
  cancelAnimationFrame(handle: unknown) {
    this.rafs.delete(handle as number);
  }
  get pendingTimeouts() {
    return this.timeouts.size;
  }
  get pendingRafs() {
    return this.rafs.size;
  }
  advanceBy(ms: number) {
    const target = this.nowMs + ms;
    let guard = 0;
    while (guard++ < 100) {
      let next: { id: number; fireAt: number; cb: () => void } | null = null;
      for (const [id, t] of this.timeouts.entries()) {
        if (t.fireAt <= target && (!next || t.fireAt < next.fireAt)) {
          next = { id, ...t };
        }
      }
      if (!next) break;
      this.timeouts.delete(next.id);
      this.nowMs = next.fireAt;
      next.cb();
      const rafList = Array.from(this.rafs.values());
      this.rafs.clear();
      for (const cb of rafList) cb(this.nowMs);
    }
    this.nowMs = target;
  }
}

function createMediaQueryRegistry() {
  const listeners = new Map<string, Set<(e: MediaQueryListEvent) => void>>();
  let reducedMotion = false;
  const matchMedia = vi.fn((query: string) => {
    let set = listeners.get(query);
    if (!set) {
      set = new Set();
      listeners.set(query, set);
    }
    return {
      get matches() {
        return query.includes('prefers-reduced-motion') ? reducedMotion : true;
      },
      media: query,
      addEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => set!.add(cb),
      removeEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => set!.delete(cb),
    } as unknown as MediaQueryList;
  });

  return {
    matchMedia,
    setReducedMotion(val: boolean) {
      reducedMotion = val;
      const set = listeners.get('(prefers-reduced-motion: reduce)');
      if (set) {
        for (const cb of set) cb({ matches: val } as MediaQueryListEvent);
      }
    },
    triggerDprQuery(query: string) {
      const set = listeners.get(query);
      if (set) {
        for (const cb of Array.from(set)) cb({ matches: true } as MediaQueryListEvent);
      }
    },
    totalListenerCount() {
      let total = 0;
      for (const s of listeners.values()) total += s.size;
      return total;
    },
  };
}

function makeChar(id: string, packStatus: 'ok' | 'degraded' = 'ok'): RendererCharacterManifest {
  const normalized: NormalizedCharacterManifest = {
    originSchemaVersion: 2,
    id,
    name: id,
    description: 'test',
    version: '2.0.0',
    preview: 'preview.webp',
    attribution: {
      author: 'Author',
      license: 'CC-BY-4.0',
      authorResolved: true,
      licenseResolved: true,
    },
    sprite: {
      frameWidth: 64,
      frameHeight: 64,
      pixelRatio: 2,
      layout: 'horizontal',
      anchor: { x: 0.5, y: 0.92 },
      defaultFacing: 'right',
    },
    spriteDimensionsVerified: true,
    supportedMoods: [...PET_MOODS],
    animations: {
      idle: { file: 'idle.webp', frames: 4, frameRate: 4, loop: true, playbackDirection: 'forward', reducedMotionFrame: 2 },
      walking: { file: 'walking.webp', frames: 4, frameRate: 8, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      celebrating: { file: 'celebrating.webp', frames: 3, frameRate: 10, loop: false, holdLastFrame: true, playbackDirection: 'forward', reducedMotionFrame: 2 },
    },
    fallbacks: {},
  };

  return {
    id,
    name: id,
    version: '2.0.0',
    author: 'Author',
    description: 'test',
    preview: 'preview.webp',
    animations: {
      idle: { file: 'idle.webp', frames: 4, frameRate: 4, loop: true },
    },
    moods: [...PET_MOODS],
    packStatus,
    previewAvailable: packStatus === 'ok',
    normalized,
  };
}

function makeMockCanvas() {
  const ctx = {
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
  };
  return {
    width: 160,
    height: 160,
    ctx,
    getContext: vi.fn(() => ctx),
  };
}

async function flushAsync() {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('PetRenderer — Full Lifecycle Integration', () => {
  let mqRegistry: ReturnType<typeof createMediaQueryRegistry>;
  let docListeners: Map<string, Set<() => void>>;
  let docHidden: boolean;
  let originalWindow: unknown;
  let originalDocument: unknown;

  beforeEach(() => {
    hookRuntime.reset();
    mqRegistry = createMediaQueryRegistry();
    docListeners = new Map();
    docHidden = false;
    originalWindow = (globalThis as { window?: unknown }).window;
    originalDocument = (globalThis as { document?: unknown }).document;

    (globalThis as { window: unknown }).window = {
      devicePixelRatio: 1,
      matchMedia: mqRegistry.matchMedia,
    };
    (globalThis as { document: unknown }).document = {
      get hidden() {
        return docHidden;
      },
      addEventListener: (type: string, cb: () => void) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(cb);
      },
      removeEventListener: (type: string, cb: () => void) => {
        docListeners.get(type)?.delete(cb);
      },
    };
  });

  afterEach(() => {
    // Cleanup any remaining mounted effects
    for (const slot of hookRuntime.slots) {
      if (typeof slot.cleanup === 'function') {
        slot.cleanup();
        slot.cleanup = undefined;
      }
    }
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window: unknown }).window = originalWindow;
    }
    if (originalDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document: unknown }).document = originalDocument;
    }
  });

  function render(props: PetRendererProps, canvas?: ReturnType<typeof makeMockCanvas>) {
    hookRuntime.cursor = 0;
    const el = (PetRenderer as (p: PetRendererProps) => React.ReactElement)(props);
    if (canvas) {
      const refSlot = hookRuntime.slots[0].value as { current: unknown };
      refSlot.current = canvas;
    }
    const effects = hookRuntime.pendingEffects.splice(0);
    for (const pending of effects) {
      if (typeof pending.slot.cleanup === 'function') {
        pending.slot.cleanup();
      }
      pending.slot.deps = pending.deps;
      pending.slot.cleanup = pending.effect();
    }
    return el;
  }

  function unmount() {
    for (let i = hookRuntime.slots.length - 1; i >= 0; i -= 1) {
      const slot = hookRuntime.slots[i];
      if (typeof slot.cleanup === 'function') {
        slot.cleanup();
        slot.cleanup = undefined;
      }
    }
  }

  it('draws frames to Canvas without React state updates, responds to flipX/DPR/reduced-motion/visibility, and cleans up', async () => {
    const bitmaps: TrackedBitmap[] = [];
    const scheduler = new FakeScheduler();
    const fetchMock = vi.fn(async () => {
      const headers = new Headers({ 'content-type': 'image/webp' });
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers });
    });

    let loaderInstance: AssetLoader<TrackedBitmap> | null = null;
    let playerInstance: AnimationPlayer | null = null;
    const statuses: PetRendererStatus[] = [];

    const canvas = makeMockCanvas();
    const nova = makeChar('roa-nova', 'ok');

    const props: PetRendererProps<TrackedBitmap> = {
      character: nova,
      animationKey: 'idle',
      flipX: false,
      onStatusChange: (s) => statuses.push(s),
      createAssetLoader: () => {
        loaderInstance = new AssetLoader<TrackedBitmap>({
          idleScheduler: {
            schedule: () => 1,
            cancel: () => undefined,
          },
          fetch: fetchMock,
          createImageBitmap: async () => {
            const bmp: TrackedBitmap = {
              label: `bmp-${bitmaps.length + 1}`,
              width: 256,
              height: 64,
              closeCalls: 0,
              close() {
                this.closeCalls += 1;
              },
            };
            bitmaps.push(bmp);
            return bmp;
          },
        });
        return loaderInstance;
      },
      createAnimationPlayer: (callbacks, reducedMotion) => {
        playerInstance = new AnimationPlayer({ scheduler, callbacks, reducedMotion });
        return playerInstance;
      },
    };

    render(props as PetRendererProps, canvas);
    await flushAsync();

    expect(statuses).toContain('ready');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(canvas.ctx.drawImage).toHaveBeenCalledWith(bitmaps[0], 0, 0, 64, 64, 0, 0, 160, 160);

    // Advance 3 frames (750ms at 4 FPS) -> ZERO React setState calls per frame!
    const stateRendersBefore = hookRuntime.stateRenderCount;
    scheduler.advanceBy(750);
    expect(hookRuntime.stateRenderCount).toBe(stateRendersBefore);
    expect(canvas.ctx.drawImage).toHaveBeenLastCalledWith(
      bitmaps[0],
      192,
      0,
      64,
      64,
      0,
      0,
      160,
      160
    );

    // flipX redraws without reloading asset
    render({ ...props, flipX: true } as PetRendererProps, canvas);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(canvas.ctx.scale).toHaveBeenCalledWith(-1, 1);

    // DPR changes from 1 -> 2 -> backing store reconfigured to 320x320 and redrawn
    (globalThis as { window: { devicePixelRatio: number } }).window.devicePixelRatio = 2;
    mqRegistry.triggerDprQuery('(resolution: 1dppx)');
    expect(canvas.width).toBe(320);
    expect(canvas.height).toBe(320);

    // Reduced motion enabled dynamically -> locks onto reducedMotionFrame (2) and stops timers
    mqRegistry.setReducedMotion(true);
    expect(playerInstance!.getStatus().reducedMotion).toBe(true);
    expect(scheduler.pendingTimeouts).toBe(0);
    expect(canvas.ctx.drawImage).toHaveBeenLastCalledWith(
      bitmaps[0],
      128,
      0,
      64,
      64,
      -80,
      0,
      160,
      160
    );

    // Document hidden pauses player; visible resumes cleanly
    mqRegistry.setReducedMotion(false);
    expect(scheduler.pendingTimeouts).toBe(1);
    docHidden = true;
    for (const cb of docListeners.get('visibilitychange') ?? []) cb();
    expect(playerInstance!.getStatus().status).toBe('paused');
    expect(scheduler.pendingTimeouts).toBe(0);
    docHidden = false;
    for (const cb of docListeners.get('visibilitychange') ?? []) cb();
    expect(playerInstance!.getStatus().status).toBe('playing');
    expect(scheduler.pendingTimeouts).toBe(1);

    // Unmount cleans up all listeners, timers, leases, and bitmaps
    unmount();
    expect(mqRegistry.totalListenerCount()).toBe(0);
    expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    expect(scheduler.pendingTimeouts).toBe(0);
    expect(scheduler.pendingRafs).toBe(0);
    expect(loaderInstance!.getStats().disposed).toBe(true);
    expect(bitmaps.every((b) => b.closeCalls === 1)).toBe(true);
  });

  it('shows neutral fallback immediately for degraded packs without fetching placeholder art', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 404 }));
    const statuses: PetRendererStatus[] = [];
    const canvas = makeMockCanvas();

    render(
      {
        character: makeChar('roa-cat', 'degraded'),
        animationKey: 'idle',
        onStatusChange: (s) => statuses.push(s),
        createAssetLoader: () => new AssetLoader({ fetch: fetchMock }),
      },
      canvas
    );
    await flushAsync();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(statuses.at(-1)).toBe('fallback');
    expect(canvas.ctx.roundRect).toHaveBeenCalled();
    unmount();
  });

  it('handles loading failure and rapid character switching cleanly without leaking bitmaps', async () => {
    const bitmaps: TrackedBitmap[] = [];
    const scheduler = new FakeScheduler();
    let shouldFail = false;

    const canvas = makeMockCanvas();
    const statuses: PetRendererStatus[] = [];
    let loaderInstance: AssetLoader<TrackedBitmap> | null = null;
    const noopIdleScheduler = {
      schedule: () => 1,
      cancel: () => undefined,
    };

    const baseProps: Pick<
      PetRendererProps<TrackedBitmap>,
      'createAssetLoader' | 'createAnimationPlayer' | 'onStatusChange'
    > = {
      onStatusChange: (s) => statuses.push(s),
      createAssetLoader: () => {
        loaderInstance = new AssetLoader<TrackedBitmap>({
          idleScheduler: noopIdleScheduler,
          fetch: async () => {
            if (shouldFail) return new Response('missing', { status: 404 });
            return new Response(new Uint8Array([1]), {
              status: 200,
              headers: new Headers({ 'content-type': 'image/webp' }),
            });
          },
          createImageBitmap: async () => {
            const b: TrackedBitmap = {
              label: `bmp-${bitmaps.length + 1}`,
              width: 256,
              height: 64,
              closeCalls: 0,
              close() {
                this.closeCalls += 1;
              },
            };
            bitmaps.push(b);
            return b;
          },
        });
        return loaderInstance;
      },
      createAnimationPlayer: (callbacks, reducedMotion) =>
        new AnimationPlayer({ scheduler, callbacks, reducedMotion }),
    };

    render({ ...baseProps, character: makeChar('roa-alpha'), animationKey: 'idle' } as PetRendererProps, canvas);
    await flushAsync();
    expect(bitmaps).toHaveLength(1);

    // Switch character -> old lease released and closed
    render({ ...baseProps, character: makeChar('roa-beta'), animationKey: 'walking' } as PetRendererProps, canvas);
    await flushAsync();
    expect(bitmaps[0].closeCalls).toBe(1);
    expect(bitmaps[1].closeCalls).toBe(0);
    expect(loaderInstance!.getStats().decodedCount).toBeLessThanOrEqual(3);

    // Missing asset triggers generic fallback cleanly
    shouldFail = true;
    render({ ...baseProps, character: makeChar('roa-gamma'), animationKey: 'idle' } as PetRendererProps, canvas);
    await flushAsync();
    expect(statuses.at(-1)).toBe('fallback');
    expect(bitmaps[1].closeCalls).toBe(1);

    unmount();
    expect(bitmaps.every((b) => b.closeCalls === 1)).toBe(true);
  });
});
