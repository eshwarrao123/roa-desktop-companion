import { describe, it, expect, vi } from 'vitest';
import {
  AssetLoader,
  AssetLoaderError,
  MAX_DECODED_BITMAPS,
  buildValidatedAssetUrl,
  type AssetErrorReport,
  type IdleScheduler,
  type ImageBitmapLike,
} from '../../src/renderer/src/pet/engine/AssetLoader';
import type { NormalizedCharacterManifest } from '../../src/shared/types/pet';

interface TrackedBitmap extends ImageBitmapLike {
  readonly id: number;
  readonly label: string;
  closeCalls: number;
}

class BitmapTracker {
  public readonly bitmaps: TrackedBitmap[] = [];
  private nextId = 1;

  public create(width: number, height: number, label = 'bitmap'): TrackedBitmap {
    const bmp: TrackedBitmap = {
      id: this.nextId++,
      label,
      width,
      height,
      closeCalls: 0,
      close() {
        this.closeCalls += 1;
      },
    };
    this.bitmaps.push(bmp);
    return bmp;
  }

  public get openCount(): number {
    return this.bitmaps.filter((b) => b.closeCalls === 0).length;
  }

  public get totalCreated(): number {
    return this.bitmaps.length;
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class ManualIdleScheduler implements IdleScheduler {
  private nextId = 1;
  private tasks = new Map<number, () => void>();
  public cancelledIds: number[] = [];

  public schedule(cb: () => void): number {
    const id = this.nextId++;
    this.tasks.set(id, cb);
    return id;
  }

  public cancel(handle: unknown): void {
    const id = handle as number;
    this.cancelledIds.push(id);
    this.tasks.delete(id);
  }

  public get pendingCount(): number {
    return this.tasks.size;
  }

  public flushAll(): void {
    const entries = Array.from(this.tasks.entries());
    this.tasks.clear();
    for (const [, cb] of entries) {
      cb();
    }
  }
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

function makeManifest(
  id: string,
  overrides: Partial<NormalizedCharacterManifest> = {}
): NormalizedCharacterManifest {
  return {
    originSchemaVersion: 2,
    id,
    name: id === 'roa-cat' ? 'Roa Cat' : id === 'roa-bunny' ? 'Roa Bunny' : id,
    description: 'Test companion manifest',
    version: '2.0.0',
    preview: 'preview.webp',
    attribution: {
      author: 'Test Author',
      license: 'Test-Only',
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
    supportedMoods: ['idle', 'happy', 'sad', 'sleeping', 'thinking', 'excited', 'reminding', 'celebrating'],
    animations: {
      idle: { file: 'idle.webp', frames: 2, frameRate: 4, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      walking: { file: 'walking.webp', frames: 2, frameRate: 8, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      sleeping: { file: 'sleeping.webp', frames: 2, frameRate: 2, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      happy: { file: 'happy.webp', frames: 2, frameRate: 8, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      sad: { file: 'sad.webp', frames: 2, frameRate: 5, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      thinking: { file: 'thinking.webp', frames: 2, frameRate: 5, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      excited: { file: 'excited.webp', frames: 2, frameRate: 10, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      reminding: { file: 'reminding.webp', frames: 2, frameRate: 6, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      celebrating: { file: 'celebrating.webp', frames: 2, frameRate: 10, loop: false, playbackDirection: 'forward', reducedMotionFrame: 1 },
    },
    fallbacks: {
      celebrating: 'excited',
      excited: 'happy',
      sad: 'idle',
    },
    ...overrides,
  };
}

function makeResponse(
  status: number,
  contentType: string | null,
  body = new Uint8Array([1, 2, 3])
): Response {
  const headers = new Headers();
  if (contentType !== null) {
    headers.set('content-type', contentType);
  }
  return new Response(status >= 200 && status < 300 ? body : 'error', { status, headers });
}

describe('buildValidatedAssetUrl', () => {
  it('constructs valid roa-asset URLs for webp and png', () => {
    expect(buildValidatedAssetUrl('roa-cat', 'idle.webp')).toEqual({
      url: 'roa-asset://roa-cat/idle.webp',
      expectedMime: 'image/webp',
    });
    expect(buildValidatedAssetUrl('roa-bunny', 'happy_alt-2.png')).toEqual({
      url: 'roa-asset://roa-bunny/happy_alt-2.png',
      expectedMime: 'image/png',
    });
  });

  it.each([
    ['uppercase characterId', 'Roa-Cat', 'idle.webp'],
    ['short characterId', 'ab', 'idle.webp'],
    ['traversal characterId', '../evil', 'idle.webp'],
    ['absolute path filename', 'roa-cat', '/etc/passwd.png'],
    ['windows absolute path', 'roa-cat', 'C:\\idle.png'],
    ['arbitrary url as filename', 'roa-cat', 'https://evil.test/idle.png'],
    ['parent traversal filename', 'roa-cat', '../secret.png'],
    ['nested filename', 'roa-cat', 'sub/idle.webp'],
    ['query string', 'roa-cat', 'idle.webp?v=1'],
    ['fragment', 'roa-cat', 'idle.webp#x'],
    ['unsupported extension', 'roa-cat', 'idle.svg'],
    ['json file', 'roa-cat', 'manifest.json'],
  ])('rejects %s', (_label, charId, fileName) => {
    expect(() => buildValidatedAssetUrl(charId, fileName)).toThrow(AssetLoaderError);
  });
});

describe('AssetLoader — Fetch, Decode & Validation', () => {
  it('loads valid WebP and PNG sprite strips with full asset metadata', async () => {
    const tracker = new BitmapTracker();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('.webp')) return makeResponse(200, 'image/webp');
      return makeResponse(200, 'image/png; charset=binary');
    });

    const loader = new AssetLoader<TrackedBitmap>({
      fetch: fetchMock,
      createImageBitmap: async () => tracker.create(128, 64),
    });

    const cat = makeManifest('roa-cat');
    const webpLease = await loader.load(cat, 'idle');
    expect(webpLease.asset.url).toBe('roa-asset://roa-cat/idle.webp');
    expect(webpLease.asset.resolvedState).toBe('idle');
    expect(webpLease.asset.usedFallback).toBe(false);
    expect(webpLease.asset.frameWidth).toBe(64);
    expect(webpLease.asset.frameHeight).toBe(64);
    expect(webpLease.asset.frames).toBe(2);
    expect(webpLease.asset.expectedWidth).toBe(128);
    expect(webpLease.asset.expectedHeight).toBe(64);
    expect(webpLease.asset.pixelRatio).toBe(2);

    const pngCat = makeManifest('roa-cat', {
      animations: {
        idle: { file: 'idle.png', frames: 2, frameRate: 4, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      },
      fallbacks: {},
    });
    const pngLease = await loader.load(pngCat, 'idle');
    expect(pngLease.asset.url).toBe('roa-asset://roa-cat/idle.png');
    expect(pngLease.asset.fileName).toBe('idle.png');

    webpLease.release();
    pngLease.release();
    loader.dispose();
    expect(tracker.openCount).toBe(0);
  });

  it('rejects MIME mismatch, HTTP errors, fetch rejections, and decode failures', async () => {
    const errors: AssetErrorReport[] = [];
    const tracker = new BitmapTracker();
    const cat = makeManifest('roa-cat', {
      animations: {
        idle: { file: 'idle.webp', frames: 2, frameRate: 4, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      },
      fallbacks: {},
    });

    // MIME mismatch
    const mimeLoader = new AssetLoader<TrackedBitmap>({
      fetch: async () => makeResponse(200, 'image/png'),
      createImageBitmap: async () => tracker.create(128, 64),
      onError: (e) => errors.push(e),
    });
    await expect(mimeLoader.load(cat, 'idle')).rejects.toMatchObject({ code: 'ALL_CANDIDATES_FAILED' });
    expect(errors.at(-1)?.code).toBe('MIME_MISMATCH');
    expect(tracker.totalCreated).toBe(0);

    // HTTP failure
    const httpLoader = new AssetLoader<TrackedBitmap>({
      fetch: async () => makeResponse(404, 'text/plain'),
      createImageBitmap: async () => tracker.create(128, 64),
      onError: (e) => errors.push(e),
    });
    await expect(httpLoader.load(cat, 'idle')).rejects.toMatchObject({ code: 'ALL_CANDIDATES_FAILED' });
    expect(errors.at(-1)?.code).toBe('HTTP_ERROR');

    // Fetch rejection
    const netLoader = new AssetLoader<TrackedBitmap>({
      fetch: async () => {
        throw new TypeError('Network down');
      },
      createImageBitmap: async () => tracker.create(128, 64),
      onError: (e) => errors.push(e),
    });
    await expect(netLoader.load(cat, 'idle')).rejects.toMatchObject({ code: 'ALL_CANDIDATES_FAILED' });
    expect(errors.at(-1)?.code).toBe('FETCH_ERROR');

    // Decode failure
    const decodeLoader = new AssetLoader<TrackedBitmap>({
      fetch: async () => makeResponse(200, 'image/webp'),
      createImageBitmap: async () => {
        throw new Error('Corrupt WebP');
      },
      onError: (e) => errors.push(e),
    });
    await expect(decodeLoader.load(cat, 'idle')).rejects.toMatchObject({ code: 'ALL_CANDIDATES_FAILED' });
    expect(errors.at(-1)?.code).toBe('DECODE_ERROR');
  });

  it.each([
    ['zero width', 0, 64],
    ['zero height', 128, 0],
    ['wrong width', 64, 64],
    ['wrong height', 128, 128],
  ])('rejects and closes bitmap with %s', async (_label, width, height) => {
    const tracker = new BitmapTracker();
    const errors: AssetErrorReport[] = [];
    const cat = makeManifest('roa-cat', {
      animations: {
        idle: { file: 'idle.webp', frames: 2, frameRate: 4, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      },
      fallbacks: {},
    });

    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async () => makeResponse(200, 'image/webp'),
      createImageBitmap: async () => tracker.create(width, height),
      onError: (e) => errors.push(e),
    });

    await expect(loader.load(cat, 'idle')).rejects.toMatchObject({ code: 'ALL_CANDIDATES_FAILED' });
    expect(errors[0]?.code).toBe('DIMENSION_MISMATCH');
    expect(tracker.totalCreated).toBe(1);
    expect(tracker.bitmaps[0]?.closeCalls).toBe(1);
    expect(loader.getStats().decodedCount).toBe(0);
    expect(loader.getStats().closedBitmaps).toBe(1);
  });

  it('respects AnimationDefV2.frameSize override during validation', async () => {
    const tracker = new BitmapTracker();
    const cat = makeManifest('roa-cat', {
      animations: {
        idle: {
          file: 'idle.webp',
          frames: 3,
          frameRate: 4,
          loop: true,
          playbackDirection: 'forward',
          reducedMotionFrame: 0,
          frameSize: { width: 96, height: 80 },
        },
      },
      fallbacks: {},
    });

    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async () => makeResponse(200, 'image/webp'),
      createImageBitmap: async () => tracker.create(288, 80),
    });

    const lease = await loader.load(cat, 'idle');
    expect(lease.asset.frameWidth).toBe(96);
    expect(lease.asset.frameHeight).toBe(80);
    expect(lease.asset.expectedWidth).toBe(288);
    expect(lease.asset.expectedHeight).toBe(80);
    lease.release();
    loader.dispose();
  });
});

describe('AssetLoader — Caching, Leases, LRU & 3-Bitmap Hard Cap', () => {
  it('reuses cached bitmaps and deduplicates concurrent requests', async () => {
    const tracker = new BitmapTracker();
    const deferredDecode = createDeferred<TrackedBitmap>();
    const fetchMock = vi.fn(async () => makeResponse(200, 'image/webp'));

    const loader = new AssetLoader<TrackedBitmap>({
      fetch: fetchMock,
      createImageBitmap: () => deferredDecode.promise,
    });

    const cat = makeManifest('roa-cat');
    const p1 = loader.load(cat, 'idle');
    const p2 = loader.load(cat, 'idle');

    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(loader.getStats().inFlightCount).toBe(1);

    deferredDecode.resolve(tracker.create(128, 64, 'idle'));
    const [lease1, lease2] = await Promise.all([p1, p2]);

    expect(lease1.asset.bitmap).toBe(lease2.asset.bitmap);
    expect(loader.getStats().leaseCounts['roa-cat::idle.webp']).toBe(2);

    const lease3 = await loader.load(cat, 'idle');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lease3.asset.bitmap).toBe(lease1.asset.bitmap);
    expect(loader.getStats().hits).toBeGreaterThanOrEqual(2);
    expect(loader.getStats().misses).toBe(1);

    lease1.release();
    lease1.release(); // idempotent
    expect(loader.getStats().leaseCounts['roa-cat::idle.webp']).toBe(2);
    lease2.release();
    lease3.release();
    expect(loader.getStats().leaseCounts['roa-cat::idle.webp']).toBe(0);
    loader.dispose();
    expect(tracker.openCount).toBe(0);
  });

  it('enforces strict 3-bitmap hard cap and LRU eviction while protecting leased bitmaps', async () => {
    const tracker = new BitmapTracker();
    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async () => makeResponse(200, 'image/webp'),
      createImageBitmap: async () => tracker.create(128, 64),
    });

    const cat = makeManifest('roa-cat');
    const idle = await loader.load(cat, 'idle');
    const walking = await loader.load(cat, 'walking');
    const sleeping = await loader.load(cat, 'sleeping');

    expect(loader.getStats().decodedCount).toBe(MAX_DECODED_BITMAPS);
    expect(tracker.openCount).toBe(3);

    // Release walking and sleeping; keep idle actively leased
    walking.release();
    sleeping.release();

    // Access walking to refresh its LRU position -> sleeping is now oldest unleased
    const walkingRefresh = await loader.load(cat, 'walking');
    walkingRefresh.release();

    // Loading a 4th state must evict sleeping (oldest unleased) and keep idle & walking open
    const happy = await loader.load(cat, 'happy');
    expect(loader.getStats().decodedCount).toBe(3);
    expect(tracker.openCount).toBe(3);
    expect(sleeping.asset.bitmap.closeCalls).toBe(1);
    expect(idle.asset.bitmap.closeCalls).toBe(0);
    expect(walking.asset.bitmap.closeCalls).toBe(0);
    expect(happy.asset.bitmap.closeCalls).toBe(0);

    idle.release();
    happy.release();
    loader.dispose();
    expect(tracker.openCount).toBe(0);
  });

  it('rejects 4th load with CAPACITY_EXCEEDED without decoding or closing when all 3 slots are leased', async () => {
    const tracker = new BitmapTracker();
    const decodeMock = vi.fn(async () => tracker.create(128, 64));
    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async () => makeResponse(200, 'image/webp'),
      createImageBitmap: decodeMock,
    });

    const cat = makeManifest('roa-cat');
    const l1 = await loader.load(cat, 'idle');
    const l2 = await loader.load(cat, 'walking');
    const l3 = await loader.load(cat, 'sleeping');

    expect(decodeMock).toHaveBeenCalledTimes(3);

    await expect(loader.load(cat, 'happy')).rejects.toMatchObject({ code: 'CAPACITY_EXCEEDED' });

    // Crucial invariant: 4th bitmap was NEVER decoded and NO leased bitmap was closed
    expect(decodeMock).toHaveBeenCalledTimes(3);
    expect(tracker.openCount).toBe(3);
    expect(l1.asset.bitmap.closeCalls).toBe(0);
    expect(l2.asset.bitmap.closeCalls).toBe(0);
    expect(l3.asset.bitmap.closeCalls).toBe(0);

    // Releasing one slot allows loading the 4th state
    l2.release();
    const l4 = await loader.load(cat, 'happy');
    expect(decodeMock).toHaveBeenCalledTimes(4);
    expect(l2.asset.bitmap.closeCalls).toBe(1);
    expect(loader.getStats().decodedCount).toBe(3);

    l1.release();
    l3.release();
    l4.release();
    loader.dispose();
    expect(tracker.openCount).toBe(0);
  });

  it('returns an immutable diagnostics snapshot from getStats()', async () => {
    const tracker = new BitmapTracker();
    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async () => makeResponse(200, 'image/webp'),
      createImageBitmap: async () => tracker.create(128, 64),
    });
    const cat = makeManifest('roa-cat');
    const lease = await loader.load(cat, 'idle');
    const stats = loader.getStats();

    expect(Object.isFrozen(stats.cachedKeys)).toBe(true);
    expect(Object.isFrozen(stats.leaseCounts)).toBe(true);
    expect(stats.maxDecodedCount).toBe(3);
    expect(stats.decodedCount).toBe(1);

    lease.release();
    loader.dispose();
  });
});

describe('AssetLoader — Lazy Preloading', () => {
  it('preloads only walking and reminding while idle when spare capacity exists', async () => {
    const tracker = new BitmapTracker();
    const scheduler = new ManualIdleScheduler();
    const fetchedUrls: string[] = [];

    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async (url) => {
        fetchedUrls.push(String(url));
        return makeResponse(200, 'image/webp');
      },
      createImageBitmap: async () => tracker.create(128, 64),
      idleScheduler: scheduler,
    });

    const cat = makeManifest('roa-cat');
    const idle = await loader.load(cat, 'idle');
    expect(fetchedUrls).toEqual(['roa-asset://roa-cat/idle.webp']);

    loader.schedulePreload(cat, undefined, { activeState: 'idle' });
    expect(scheduler.pendingCount).toBe(1);
    scheduler.flushAll();
    await flushMicrotasks(20);

    expect(fetchedUrls).toEqual([
      'roa-asset://roa-cat/idle.webp',
      'roa-asset://roa-cat/walking.webp',
      'roa-asset://roa-cat/reminding.webp',
    ]);
    expect(loader.getStats().decodedCount).toBe(3);
    // Preloaded entries have 0 leases and are eligible for eviction
    expect(loader.getStats().leaseCounts['roa-cat::walking.webp']).toBe(0);
    expect(loader.getStats().leaseCounts['roa-cat::reminding.webp']).toBe(0);

    idle.release();
    loader.dispose();
    expect(tracker.openCount).toBe(0);
  });

  it('skips preload when cache is already at capacity and never evicts active/cached bitmaps', async () => {
    const tracker = new BitmapTracker();
    const scheduler = new ManualIdleScheduler();
    const fetchMock = vi.fn(async () => makeResponse(200, 'image/webp'));

    const loader = new AssetLoader<TrackedBitmap>({
      fetch: fetchMock,
      createImageBitmap: async () => tracker.create(128, 64),
      idleScheduler: scheduler,
    });

    const cat = makeManifest('roa-cat');
    const l1 = await loader.load(cat, 'idle');
    const l2 = await loader.load(cat, 'happy');
    const l3 = await loader.load(cat, 'sad');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    loader.schedulePreload(cat, ['walking', 'reminding']);
    scheduler.flushAll();
    await flushMicrotasks(15);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(loader.getStats().preloadsSkipped).toBe(1);
    expect(loader.getStats().evictions).toBe(0);
    expect(l1.asset.bitmap.closeCalls).toBe(0);
    expect(l2.asset.bitmap.closeCalls).toBe(0);
    expect(l3.asset.bitmap.closeCalls).toBe(0);

    l1.release();
    l2.release();
    l3.release();
    loader.dispose();
    expect(tracker.openCount).toBe(0);
  });

  it('never preloads inactive characters and supports cancelling pending preload', async () => {
    const tracker = new BitmapTracker();
    const scheduler = new ManualIdleScheduler();
    const fetchMock = vi.fn(async () => makeResponse(200, 'image/webp'));

    const loader = new AssetLoader<TrackedBitmap>({
      fetch: fetchMock,
      createImageBitmap: async () => tracker.create(128, 64),
      idleScheduler: scheduler,
    });

    const cat = makeManifest('roa-cat');
    const bunny = makeManifest('roa-bunny');

    const idle = await loader.load(cat, 'idle');
    // Inactive character preload rejected immediately
    loader.schedulePreload(bunny, ['walking']);
    expect(scheduler.pendingCount).toBe(0);
    expect(loader.getStats().preloadsSkipped).toBe(1);

    // Cancelled preload does not fetch
    const handle = loader.schedulePreload(cat, ['walking']);
    expect(scheduler.pendingCount).toBe(1);
    handle.cancel();
    scheduler.flushAll();
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    idle.release();
    loader.dispose();
  });
});

describe('AssetLoader — Cancellation, Switching & Disposal', () => {
  it('aborts fetch and closes bitmap if decode resolves after abort', async () => {
    const tracker = new BitmapTracker();
    const errors: AssetErrorReport[] = [];
    const deferredDecode = createDeferred<TrackedBitmap>();
    let capturedSignal: AbortSignal | undefined;

    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async (_url, init) => {
        capturedSignal = init?.signal ?? undefined;
        return makeResponse(200, 'image/webp');
      },
      createImageBitmap: () => deferredDecode.promise,
      onError: (e) => errors.push(e),
    });

    const cat = makeManifest('roa-cat');
    const controller = new AbortController();
    const loadPromise = loader.load(cat, 'idle', { signal: controller.signal });

    await flushMicrotasks();
    controller.abort();
    expect(capturedSignal?.aborted).toBe(true);

    // Late decode resolves after abort -> must close immediately and never enter cache
    deferredDecode.resolve(tracker.create(128, 64, 'late-idle'));
    await expect(loadPromise).rejects.toMatchObject({ code: 'ABORTED' });
    await flushMicrotasks();

    expect(tracker.totalCreated).toBe(1);
    expect(tracker.bitmaps[0]?.closeCalls).toBe(1);
    expect(loader.getStats().decodedCount).toBe(0);
    // Abort must NOT be reported as a missing asset error
    expect(errors).toHaveLength(0);
  });

  it('aborts only the aborted caller when two callers share an in-flight request', async () => {
    const tracker = new BitmapTracker();
    const deferredDecode = createDeferred<TrackedBitmap>();

    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async () => makeResponse(200, 'image/webp'),
      createImageBitmap: () => deferredDecode.promise,
    });

    const cat = makeManifest('roa-cat');
    const c1 = new AbortController();
    const p1 = loader.load(cat, 'idle', { signal: c1.signal });
    const p2 = loader.load(cat, 'idle');

    await flushMicrotasks();
    c1.abort();
    await expect(p1).rejects.toMatchObject({ code: 'ABORTED' });

    deferredDecode.resolve(tracker.create(128, 64, 'shared'));
    const l2 = await p2;
    expect(l2.asset.bitmap.closeCalls).toBe(0);
    l2.release();
    loader.dispose();
    expect(tracker.openCount).toBe(0);
  });

  it('handles Cat -> Bunny -> Cat rapid switching and closes stale results without cache pollution', async () => {
    const tracker = new BitmapTracker();
    const pendingDecodes = new Map<string, Deferred<TrackedBitmap>>();

    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async (url) => makeResponse(200, 'image/webp'),
      createImageBitmap: async () => {
        const key = `decode-${pendingDecodes.size + 1}`;
        const d = createDeferred<TrackedBitmap>();
        pendingDecodes.set(key, d);
        return d.promise;
      },
    });

    const cat = makeManifest('roa-cat');
    const bunny = makeManifest('roa-bunny');

    const catGen1 = loader.load(cat, 'idle');
    await flushMicrotasks();

    loader.switchCharacter('roa-bunny');
    const bunnyGen2 = loader.load(bunny, 'idle');
    await flushMicrotasks();

    loader.switchCharacter('roa-cat');
    const catGen3 = loader.load(cat, 'idle');
    await flushMicrotasks();

    // Resolve old decodes AFTER switching back to Cat
    pendingDecodes.get('decode-1')!.resolve(tracker.create(128, 64, 'cat-gen1-stale'));
    pendingDecodes.get('decode-2')!.resolve(tracker.create(128, 64, 'bunny-gen2-stale'));
    pendingDecodes.get('decode-3')!.resolve(tracker.create(128, 64, 'cat-gen3-fresh'));

    await expect(catGen1).rejects.toMatchObject({ code: 'ABORTED' });
    await expect(bunnyGen2).rejects.toMatchObject({ code: 'ABORTED' });
    const freshLease = await catGen3;

    expect(freshLease.asset.bitmap.label).toBe('cat-gen3-fresh');
    expect(tracker.bitmaps.find((b) => b.label === 'cat-gen1-stale')?.closeCalls).toBe(1);
    expect(tracker.bitmaps.find((b) => b.label === 'bunny-gen2-stale')?.closeCalls).toBe(1);
    expect(tracker.bitmaps.find((b) => b.label === 'cat-gen3-fresh')?.closeCalls).toBe(0);
    expect(loader.getStats().decodedCount).toBe(1);
    expect(loader.getStats().activeCharacterId).toBe('roa-cat');

    freshLease.release();
    loader.dispose();
    expect(tracker.openCount).toBe(0);
  });

  it('closes obsolete leased bitmaps immediately once released after switching and supports idempotent dispose()', async () => {
    const tracker = new BitmapTracker();
    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async () => makeResponse(200, 'image/webp'),
      createImageBitmap: async () => tracker.create(128, 64),
    });

    const cat = makeManifest('roa-cat');
    const catIdle = await loader.load(cat, 'idle');
    const catWalk = await loader.load(cat, 'walking');
    catWalk.release();

    // Switch to bunny: unleased catWalk closes immediately, leased catIdle stays open
    loader.switchCharacter('roa-bunny');
    expect(catWalk.asset.bitmap.closeCalls).toBe(1);
    expect(catIdle.asset.bitmap.closeCalls).toBe(0);

    // Releasing obsolete catIdle closes it immediately
    catIdle.release();
    expect(catIdle.asset.bitmap.closeCalls).toBe(1);

    // Active lease during dispose() stays open until released
    const bunny = makeManifest('roa-bunny');
    const bunnyIdle = await loader.load(bunny, 'idle');
    const bunnyWalk = await loader.load(bunny, 'walking');
    bunnyWalk.release();

    loader.dispose();
    loader.dispose(); // idempotent
    expect(bunnyWalk.asset.bitmap.closeCalls).toBe(1);
    expect(bunnyIdle.asset.bitmap.closeCalls).toBe(0);
    await expect(loader.load(bunny, 'idle')).rejects.toMatchObject({ code: 'DISPOSED' });

    bunnyIdle.release();
    expect(bunnyIdle.asset.bitmap.closeCalls).toBe(1);
    expect(tracker.openCount).toBe(0);
  });
});

describe('AssetLoader — Fallback Resolution & Error Deduplication', () => {
  it('follows explicit fallback chain and idle fallback when runtime assets fail', async () => {
    const tracker = new BitmapTracker();
    const errors: AssetErrorReport[] = [];

    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async (url) => {
        const s = String(url);
        if (s.endsWith('celebrating.webp') || s.endsWith('excited.webp')) {
          return makeResponse(404, 'text/plain');
        }
        return makeResponse(200, 'image/webp');
      },
      createImageBitmap: async () => tracker.create(128, 64),
      onError: (e) => errors.push(e),
    });

    const cat = makeManifest('roa-cat');
    const lease = await loader.load(cat, 'celebrating');

    expect(lease.asset.requestedState).toBe('celebrating');
    expect(lease.asset.resolvedState).toBe('happy');
    expect(lease.asset.usedFallback).toBe(true);
    expect(lease.asset.fallbackChain).toEqual(['celebrating', 'excited', 'happy']);
    expect(errors.map((e) => e.failedState)).toEqual(['celebrating', 'excited']);

    // Second identical request deduplicates reported errors
    const lease2 = await loader.load(cat, 'celebrating');
    expect(lease2.asset.resolvedState).toBe('happy');
    expect(errors).toHaveLength(2);

    lease.release();
    lease2.release();
    loader.dispose();
    expect(tracker.openCount).toBe(0);
  });

  it('uses manifest missing-state fallback via resolveAnimationDef and falls back to idle on failure', async () => {
    const tracker = new BitmapTracker();
    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async (url) => {
        if (String(url).endsWith('happy.webp')) {
          return makeResponse(500, 'text/plain');
        }
        return makeResponse(200, 'image/webp');
      },
      createImageBitmap: async () => tracker.create(128, 64),
    });

    const cat = makeManifest('roa-cat', {
      animations: {
        idle: { file: 'idle.webp', frames: 2, frameRate: 4, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
        happy: { file: 'happy.webp', frames: 2, frameRate: 8, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      },
      fallbacks: {
        excited: 'happy',
      },
    });

    const lease = await loader.load(cat, 'excited');
    expect(lease.asset.resolvedState).toBe('idle');
    expect(lease.asset.usedFallback).toBe(true);
    expect(lease.asset.fallbackChain).toEqual(['excited', 'happy', 'idle']);
    expect(lease.asset.resolutionReason).toBe('idle-fallback');

    lease.release();
    loader.dispose();
  });

  it('throws ALL_CANDIDATES_FAILED if idle fallback also fails and prevents infinite loops', async () => {
    const tracker = new BitmapTracker();
    const loader = new AssetLoader<TrackedBitmap>({
      fetch: async () => makeResponse(404, 'text/plain'),
      createImageBitmap: async () => tracker.create(128, 64),
    });

    const cyclic = makeManifest('roa-cat', {
      animations: {
        idle: { file: 'idle.webp', frames: 2, frameRate: 4, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
        happy: { file: 'happy.webp', frames: 2, frameRate: 8, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
        sad: { file: 'sad.webp', frames: 2, frameRate: 5, loop: true, playbackDirection: 'forward', reducedMotionFrame: 0 },
      },
      fallbacks: {
        happy: 'sad',
        sad: 'happy',
      },
    });

    await expect(loader.load(cyclic, 'happy')).rejects.toMatchObject({
      code: 'ALL_CANDIDATES_FAILED',
    });
    expect(tracker.totalCreated).toBe(0);
    loader.dispose();
  });
});
