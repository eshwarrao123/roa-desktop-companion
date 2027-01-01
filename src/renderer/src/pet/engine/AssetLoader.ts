import {
  ASSET_FILENAME_PATTERN,
  CHARACTER_ASSET_LIMITS,
  CHARACTER_ID_PATTERN,
  resolveAnimationDef,
  type Anchor,
  type FacingDirection,
  type NormalizedAnimationDef,
  type NormalizedCharacterManifest,
  type PetAnimation,
} from '@shared/types/pet';

/** Approved custom scheme serving registered character assets from the main process. */
export const ROA_ASSET_SCHEME = 'roa-asset';

/**
 * Hard total cap on simultaneously decoded (or actively decoding) ImageBitmap entries.
 * Includes active, idle, preloaded, and fallback bitmaps with zero pinned extras.
 */
export const MAX_DECODED_BITMAPS = 3;

/** Default opportunistic preload candidates while `idle` is active (never all 9 states). */
export const DEFAULT_IDLE_PRELOAD_STATES: readonly PetAnimation[] = ['walking', 'reminding'];

const MIME_BY_EXT: Readonly<Record<'.webp' | '.png', 'image/webp' | 'image/png'>> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
};

export type AssetLoaderErrorCode =
  | 'DISPOSED'
  | 'ABORTED'
  | 'INVALID_MANIFEST'
  | 'INVALID_URL'
  | 'HTTP_ERROR'
  | 'MIME_MISMATCH'
  | 'FETCH_ERROR'
  | 'DECODE_ERROR'
  | 'DIMENSION_MISMATCH'
  | 'CAPACITY_EXCEEDED'
  | 'ALL_CANDIDATES_FAILED';

export class AssetLoaderError extends Error {
  public readonly code: AssetLoaderErrorCode;
  public readonly characterId?: string;
  public readonly requestedState?: string;
  public readonly details?: string;

  constructor(
    code: AssetLoaderErrorCode,
    message: string,
    context?: {
      characterId?: string;
      requestedState?: string;
      details?: string;
      cause?: unknown;
    }
  ) {
    super(message, context?.cause !== undefined ? { cause: context.cause } : undefined);
    this.name = 'AssetLoaderError';
    this.code = code;
    this.characterId = context?.characterId;
    this.requestedState = context?.requestedState;
    this.details = context?.details;
  }
}

/**
 * Minimal structural interface matching browser `ImageBitmap`.
 * Allows deterministic unit tests using bitmap doubles that track `close()` calls.
 */
export interface ImageBitmapLike {
  readonly width: number;
  readonly height: number;
  close(): void;
}

export interface LoadedAnimationAsset<TBitmap extends ImageBitmapLike = ImageBitmap> {
  readonly characterId: string;
  readonly requestedState: string;
  readonly resolvedState: string;
  readonly usedFallback: boolean;
  readonly fallbackChain: readonly string[];
  readonly resolutionReason: 'direct' | 'explicit-fallback' | 'idle-fallback';
  readonly fileName: string;
  readonly url: string;
  readonly bitmap: TBitmap;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly frames: number;
  readonly pixelRatio: number;
  readonly anchor: Anchor;
  readonly defaultFacing: FacingDirection;
  readonly expectedWidth: number;
  readonly expectedHeight: number;
  readonly definition: NormalizedAnimationDef;
}

export interface AssetLease<TBitmap extends ImageBitmapLike = ImageBitmap> {
  readonly asset: LoadedAnimationAsset<TBitmap>;
  readonly isReleased: boolean;
  /** Idempotent release decrementing the underlying cache entry's active lease count. */
  release(): void;
}

export interface AssetErrorReport {
  readonly characterId: string;
  readonly requestedState: string;
  readonly failedState: string;
  readonly fileName: string;
  readonly code: AssetLoaderErrorCode;
  readonly message: string;
}

export interface AssetLoaderStats {
  readonly decodedCount: number;
  readonly decodingCount: number;
  readonly maxDecodedCount: number;
  readonly inFlightCount: number;
  readonly cachedKeys: readonly string[];
  readonly leaseCounts: Readonly<Record<string, number>>;
  readonly activeCharacterId: string | null;
  readonly generation: number;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly closedBitmaps: number;
  readonly preloadsSkipped: number;
  readonly disposed: boolean;
}

export interface PreloadHandle {
  cancel(): void;
}

export interface PreloadOptions {
  /** Currently active animation state; used only to pick safe default preload states. */
  activeState?: string;
}

export interface IdleScheduler {
  schedule(callback: () => void): unknown;
  cancel(handle: unknown): void;
}

export interface AssetLoaderDependencies<TBitmap extends ImageBitmapLike = ImageBitmap> {
  fetch?: typeof globalThis.fetch;
  createImageBitmap?: (blob: Blob) => Promise<TBitmap>;
  idleScheduler?: IdleScheduler;
  onError?: (report: AssetErrorReport) => void;
}

interface CacheEntry<TBitmap extends ImageBitmapLike> {
  readonly key: string;
  readonly characterId: string;
  readonly fileName: string;
  readonly bitmap: TBitmap;
  leaseCount: number;
  closed: boolean;
}

interface InFlightEntry<TBitmap extends ImageBitmapLike> {
  readonly key: string;
  readonly characterId: string;
  readonly generation: number;
  readonly controller: AbortController;
  readonly promise: Promise<CacheEntry<TBitmap>>;
  abortedBySwitch: boolean;
  activeWaiters: number;
}

interface ResolutionCandidate {
  readonly animationKey: string;
  readonly definition: NormalizedAnimationDef;
  readonly usedFallback: boolean;
  readonly fallbackChain: string[];
  readonly reason: 'direct' | 'explicit-fallback' | 'idle-fallback';
}

function makeCacheKey(characterId: string, fileName: string): string {
  return `${characterId}::${fileName}`;
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || (err instanceof AssetLoaderError && err.code === 'ABORTED'))
  );
}

/**
 * Strictly constructs and validates a `roa-asset://<characterId>/<filename>` URL
 * from manifest-derived character ID and asset filename fields.
 * Rejects arbitrary URLs, absolute paths, traversal, encoded separators, queries, and fragments.
 */
export function buildValidatedAssetUrl(
  characterId: string,
  fileName: string
): { url: string; expectedMime: 'image/webp' | 'image/png' } {
  if (typeof characterId !== 'string' || !CHARACTER_ID_PATTERN.test(characterId)) {
    throw new AssetLoaderError(
      'INVALID_URL',
      `Invalid characterId '${String(characterId)}' for roa-asset URL`,
      { characterId }
    );
  }

  if (typeof fileName !== 'string' || !ASSET_FILENAME_PATTERN.test(fileName)) {
    throw new AssetLoaderError(
      'INVALID_URL',
      `Invalid asset filename '${String(fileName)}' for roa-asset URL`,
      { characterId, details: fileName }
    );
  }

  const ext = fileName.slice(fileName.lastIndexOf('.')) as '.webp' | '.png';
  const expectedMime = MIME_BY_EXT[ext];
  if (!expectedMime) {
    throw new AssetLoaderError(
      'INVALID_URL',
      `Unsupported asset extension '${ext}'`,
      { characterId, details: fileName }
    );
  }

  const url = `${ROA_ASSET_SCHEME}://${characterId}/${fileName}`;

  if (
    url.includes('\\') ||
    url.includes('\0') ||
    url.includes('..') ||
    url.includes('?') ||
    url.includes('#') ||
    /%2f|%5c|%2e|%00/i.test(url)
  ) {
    throw new AssetLoaderError('INVALID_URL', `Unsafe characters in asset URL '${url}'`, {
      characterId,
      details: fileName,
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (err) {
    throw new AssetLoaderError('INVALID_URL', `Malformed roa-asset URL '${url}'`, {
      characterId,
      details: fileName,
      cause: err,
    });
  }

  if (
    parsed.protocol !== `${ROA_ASSET_SCHEME}:` ||
    parsed.hostname.toLowerCase() !== characterId ||
    parsed.pathname !== `/${fileName}` ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new AssetLoaderError('INVALID_URL', `Constructed URL failed strict canonical check`, {
      characterId,
      details: fileName,
    });
  }

  return { url, expectedMime };
}

function getDefaultIdleScheduler(): IdleScheduler {
  const g = globalThis as typeof globalThis & {
    requestIdleCallback?: (cb: () => void) => number;
    cancelIdleCallback?: (handle: number) => void;
  };

  if (typeof g.requestIdleCallback === 'function' && typeof g.cancelIdleCallback === 'function') {
    const reqIdle = g.requestIdleCallback.bind(globalThis);
    const cancelIdle = g.cancelIdleCallback.bind(globalThis);
    return {
      schedule: (cb) => reqIdle(cb),
      cancel: (handle) => cancelIdle(handle as number),
    };
  }

  return {
    schedule: (cb) => globalThis.setTimeout(cb, 16),
    cancel: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
}

function computeExpectedDimensions(
  manifest: NormalizedCharacterManifest,
  definition: NormalizedAnimationDef
): { frameWidth: number; frameHeight: number; expectedWidth: number; expectedHeight: number } {
  const frameWidth = definition.frameSize?.width ?? manifest.sprite.frameWidth;
  const frameHeight = definition.frameSize?.height ?? manifest.sprite.frameHeight;
  return {
    frameWidth,
    frameHeight,
    expectedWidth: frameWidth * definition.frames,
    expectedHeight: frameHeight,
  };
}

function assertValidManifest(manifest: NormalizedCharacterManifest): void {
  if (!manifest || typeof manifest !== 'object' || !manifest.animations || !manifest.sprite) {
    throw new AssetLoaderError('INVALID_MANIFEST', 'Manifest must be a NormalizedCharacterManifest');
  }
  if (!CHARACTER_ID_PATTERN.test(manifest.id)) {
    throw new AssetLoaderError(
      'INVALID_MANIFEST',
      `Manifest id '${manifest.id}' does not match CHARACTER_ID_PATTERN`,
      { characterId: manifest.id }
    );
  }
}

/**
 * Framework-independent renderer asset loader for ROA character sprite strips.
 *
 * Security & memory guarantees:
 * - Constructs `roa-asset://<characterId>/<filename>` strictly from validated manifests.
 * - Verifies HTTP status, MIME type matching extension, and exact decoded dimensions.
 * - Enforces a strict hard cap of 3 decoded (or actively decoding) ImageBitmap entries total.
 * - Protects actively leased bitmaps from eviction and closure.
 * - Uses generation tokens and AbortController to prevent stale inserts on character switches.
 * - Closes every rejected, evicted, obsolete, or post-abort decoded ImageBitmap.
 */
export class AssetLoader<TBitmap extends ImageBitmapLike = ImageBitmap> {
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly decodeFn: (blob: Blob) => Promise<TBitmap>;
  private readonly idleScheduler: IdleScheduler;
  private readonly onError?: (report: AssetErrorReport) => void;

  /** LRU map ordered oldest -> newest. Contains strictly <= MAX_DECODED_BITMAPS entries. */
  private readonly cache = new Map<string, CacheEntry<TBitmap>>();
  /** In-flight loads for the current active character generation. */
  private readonly inFlight = new Map<string, InFlightEntry<TBitmap>>();
  /** Deduplication set for runtime error reporting (`characterId:requestedState:failedState`). */
  private readonly reportedErrors = new Set<string>();

  private activeCharacterId: string | null = null;
  private generation = 0;
  private decodingCount = 0;
  private disposed = false;

  private preloadHandle: unknown = null;
  private preloadAbortController: AbortController | null = null;
  private preloadRunId = 0;

  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private closedBitmaps = 0;
  private preloadsSkipped = 0;

  constructor(deps: AssetLoaderDependencies<TBitmap> = {}) {
    this.fetchFn = deps.fetch ?? globalThis.fetch.bind(globalThis);
    this.decodeFn =
      deps.createImageBitmap ??
      ((blob: Blob) => globalThis.createImageBitmap(blob) as unknown as Promise<TBitmap>);
    this.idleScheduler = deps.idleScheduler ?? getDefaultIdleScheduler();
    this.onError = deps.onError;
  }

  /**
   * Switches the active character context.
   * Aborts all pending loads and preloads from the previous generation and
   * immediately closes unleased bitmaps belonging to other characters.
   * Actively leased bitmaps remain valid until their caller releases them,
   * at which point they are closed immediately if still obsolete.
   */
  public switchCharacter(characterId: string): void {
    if (this.disposed) {
      return;
    }
    if (!CHARACTER_ID_PATTERN.test(characterId)) {
      throw new AssetLoaderError(
        'INVALID_MANIFEST',
        `Invalid characterId '${characterId}' passed to switchCharacter`,
        { characterId }
      );
    }

    if (this.activeCharacterId === characterId) {
      return;
    }

    this.generation += 1;
    this.activeCharacterId = characterId;
    this.cancelPreload();
    this.abortInFlight();
    this.evictObsoleteUnleasedEntries();
  }

  /**
   * Loads and leases the resolved animation sprite strip for `manifest` + `requestedState`.
   * Follows the fallback chain: requested -> manifest.fallbacks -> 'idle'.
   *
   * Throws `AssetLoaderError` with explicit `.code` on disposal, abort, capacity exhaustion,
   * invalid manifest, or when every valid fallback candidate fails.
   */
  public async load(
    manifest: NormalizedCharacterManifest,
    requestedState: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<AssetLease<TBitmap>> {
    this.assertNotDisposed();
    assertValidManifest(manifest);

    if (options.signal?.aborted) {
      throw new AssetLoaderError('ABORTED', 'Asset load aborted before start', {
        characterId: manifest.id,
        requestedState,
      });
    }

    // Automatically scope loader to the requested character if switching directly via load()
    if (this.activeCharacterId !== manifest.id) {
      this.switchCharacter(manifest.id);
    }

    const loadGeneration = this.generation;
    const candidates = this.buildFallbackCandidates(manifest, requestedState);
    let lastError: AssetLoaderError | null = null;

    for (const candidate of candidates) {
      this.assertCurrentGeneration(loadGeneration, manifest.id, requestedState);
      if (options.signal?.aborted) {
        throw new AssetLoaderError('ABORTED', 'Asset load aborted', {
          characterId: manifest.id,
          requestedState,
        });
      }

      try {
        const entry = await this.acquireEntry(
          manifest,
          candidate.animationKey,
          candidate.definition,
          loadGeneration,
          { isPreload: false, signal: options.signal }
        );

        // Final generation/disposal guard before creating lease
        if (this.disposed) {
          throw new AssetLoaderError('DISPOSED', 'AssetLoader disposed during load', {
            characterId: manifest.id,
            requestedState,
          });
        }
        if (this.generation !== loadGeneration || this.activeCharacterId !== manifest.id) {
          throw new AssetLoaderError('ABORTED', 'Asset load superseded by character switch', {
            characterId: manifest.id,
            requestedState,
          });
        }

        const { frameWidth, frameHeight, expectedWidth, expectedHeight } =
          computeExpectedDimensions(manifest, candidate.definition);
        const { url } = buildValidatedAssetUrl(manifest.id, candidate.definition.file);

        const asset: LoadedAnimationAsset<TBitmap> = {
          characterId: manifest.id,
          requestedState,
          resolvedState: candidate.animationKey,
          usedFallback: candidate.usedFallback,
          fallbackChain: [...candidate.fallbackChain],
          resolutionReason: candidate.reason,
          fileName: candidate.definition.file,
          url,
          bitmap: entry.bitmap,
          frameWidth,
          frameHeight,
          frames: candidate.definition.frames,
          pixelRatio: manifest.sprite.pixelRatio,
          anchor: candidate.definition.anchor
            ? { ...candidate.definition.anchor }
            : { ...manifest.sprite.anchor },
          defaultFacing: manifest.sprite.defaultFacing,
          expectedWidth,
          expectedHeight,
          definition: candidate.definition,
        };

        return this.createLease(entry, asset);
      } catch (err) {
        const loaderErr =
          err instanceof AssetLoaderError
            ? err
            : new AssetLoaderError('FETCH_ERROR', err instanceof Error ? err.message : String(err), {
                characterId: manifest.id,
                requestedState,
                cause: err,
              });

        // Never treat cancellation, disposal, or capacity exhaustion as a missing-asset fallback.
        if (
          loaderErr.code === 'ABORTED' ||
          loaderErr.code === 'DISPOSED' ||
          loaderErr.code === 'CAPACITY_EXCEEDED'
        ) {
          throw loaderErr;
        }

        lastError = loaderErr;
        this.reportErrorOnce({
          characterId: manifest.id,
          requestedState,
          failedState: candidate.animationKey,
          fileName: candidate.definition.file,
          code: loaderErr.code,
          message: loaderErr.message,
        });
      }
    }

    throw new AssetLoaderError(
      'ALL_CANDIDATES_FAILED',
      `Failed to load animation '${requestedState}' for '${manifest.id}' and all fallbacks`,
      {
        characterId: manifest.id,
        requestedState,
        details: lastError?.message,
        cause: lastError ?? undefined,
      }
    );
  }

  /**
   * Schedules low-priority, cancellable preloading for a limited subset of states
   * of the active character.
   *
   * Rules:
   * - Never preloads inactive characters.
   * - Never preloads all 9 states by default (defaults to `['walking', 'reminding']` when idle).
   * - Never exceeds the 3-bitmap total cap or evicts existing cached/leased entries.
   */
  public schedulePreload(
    manifest: NormalizedCharacterManifest,
    states?: readonly string[],
    options: PreloadOptions = {}
  ): PreloadHandle {
    if (this.disposed) {
      return { cancel: () => undefined };
    }

    assertValidManifest(manifest);

    // Never preload inactive characters
    if (this.activeCharacterId !== null && this.activeCharacterId !== manifest.id) {
      this.preloadsSkipped += 1;
      return { cancel: () => undefined };
    }

    if (this.activeCharacterId === null) {
      this.switchCharacter(manifest.id);
    }

    this.cancelPreload();

    const targetStates = this.selectPreloadStates(manifest, states, options.activeState);
    if (targetStates.length === 0) {
      return { cancel: () => undefined };
    }

    const runId = ++this.preloadRunId;
    const targetGeneration = this.generation;
    const controller = new AbortController();
    this.preloadAbortController = controller;

    this.preloadHandle = this.idleScheduler.schedule(() => {
      if (
        this.disposed ||
        runId !== this.preloadRunId ||
        targetGeneration !== this.generation ||
        controller.signal.aborted
      ) {
        return;
      }
      this.preloadHandle = null;
      void this.runPreloadSequence(manifest, targetStates, targetGeneration, runId, controller.signal);
    });

    return {
      cancel: () => {
        if (runId === this.preloadRunId) {
          this.cancelPreload();
        }
      },
    };
  }

  /** Cancels any pending or running preload operation. */
  public cancelPreload(): void {
    this.preloadRunId += 1;
    if (this.preloadHandle !== null) {
      try {
        this.idleScheduler.cancel(this.preloadHandle);
      } catch {
        // Ignore scheduler cancellation errors
      }
      this.preloadHandle = null;
    }
    if (this.preloadAbortController) {
      this.preloadAbortController.abort();
      this.preloadAbortController = null;
    }
  }

  /**
   * Returns a read-only diagnostic snapshot without exposing mutable internals.
   */
  public getStats(): AssetLoaderStats {
    const cachedKeys: string[] = [];
    const leaseCounts: Record<string, number> = {};
    for (const [key, entry] of this.cache.entries()) {
      cachedKeys.push(key);
      leaseCounts[key] = entry.leaseCount;
    }

    return {
      decodedCount: this.cache.size,
      decodingCount: this.decodingCount,
      maxDecodedCount: MAX_DECODED_BITMAPS,
      inFlightCount: this.inFlight.size,
      cachedKeys: Object.freeze(cachedKeys),
      leaseCounts: Object.freeze(leaseCounts),
      activeCharacterId: this.activeCharacterId,
      generation: this.generation,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      closedBitmaps: this.closedBitmaps,
      preloadsSkipped: this.preloadsSkipped,
      disposed: this.disposed,
    };
  }

  /**
   * Idempotently disposes the loader: cancels preloads, aborts in-flight fetches,
   * clears error dedup state, and closes all unleased cached bitmaps.
   * Actively leased bitmaps remain open until their leases are released, then close immediately.
   */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.generation += 1;
    this.cancelPreload();
    this.abortInFlight();

    for (const [key, entry] of Array.from(this.cache.entries())) {
      if (entry.leaseCount === 0) {
        this.cache.delete(key);
        this.closeEntryBitmap(entry);
      }
    }

    this.reportedErrors.clear();
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new AssetLoaderError('DISPOSED', 'AssetLoader has been disposed');
    }
  }

  private assertCurrentGeneration(
    expectedGeneration: number,
    characterId: string,
    requestedState: string
  ): void {
    if (this.disposed) {
      throw new AssetLoaderError('DISPOSED', 'AssetLoader has been disposed', {
        characterId,
        requestedState,
      });
    }
    if (this.generation !== expectedGeneration || this.activeCharacterId !== characterId) {
      throw new AssetLoaderError('ABORTED', 'Asset load superseded by character switch', {
        characterId,
        requestedState,
      });
    }
  }

  private selectPreloadStates(
    manifest: NormalizedCharacterManifest,
    requestedStates?: readonly string[],
    activeState?: string
  ): string[] {
    let source: readonly string[];
    if (requestedStates) {
      source = requestedStates;
    } else if (activeState === undefined || activeState === 'idle') {
      source = DEFAULT_IDLE_PRELOAD_STATES;
    } else {
      return [];
    }

    const deduped: string[] = [];
    for (const state of source) {
      if (state === activeState) continue;
      if (!Object.prototype.hasOwnProperty.call(manifest.animations, state)) continue;
      if (!deduped.includes(state)) {
        deduped.push(state);
      }
    }
    // Never preload all 9 states in a single preload pass; cap at spare cache size.
    return deduped.slice(0, MAX_DECODED_BITMAPS);
  }

  private async runPreloadSequence(
    manifest: NormalizedCharacterManifest,
    states: readonly string[],
    targetGeneration: number,
    runId: number,
    signal: AbortSignal
  ): Promise<void> {
    for (const state of states) {
      if (
        this.disposed ||
        runId !== this.preloadRunId ||
        targetGeneration !== this.generation ||
        this.activeCharacterId !== manifest.id ||
        signal.aborted
      ) {
        return;
      }

      const def = manifest.animations[state];
      if (!def) continue;

      const key = makeCacheKey(manifest.id, def.file);
      if (this.cache.has(key) || this.inFlight.has(key)) {
        continue;
      }

      if (this.cache.size + this.decodingCount >= MAX_DECODED_BITMAPS) {
        this.preloadsSkipped += 1;
        return;
      }

      try {
        await this.acquireEntry(manifest, state, def, targetGeneration, {
          isPreload: true,
          signal,
        });
      } catch (err) {
        const loaderErr = err instanceof AssetLoaderError ? err : null;
        if (
          loaderErr?.code === 'CAPACITY_EXCEEDED' ||
          loaderErr?.code === 'ABORTED' ||
          loaderErr?.code === 'DISPOSED'
        ) {
          if (loaderErr.code === 'CAPACITY_EXCEEDED') {
            this.preloadsSkipped += 1;
          }
          return;
        }
        this.reportErrorOnce({
          characterId: manifest.id,
          requestedState: state,
          failedState: state,
          fileName: def.file,
          code: loaderErr?.code ?? 'FETCH_ERROR',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /**
   * Uses M21.2a's `resolveAnimationDef` to select the primary candidate, then appends
   * any remaining unvisited explicit fallback targets and finally `'idle'`.
   * Guaranteed cycle-safe and duplicate-free.
   */
  private buildFallbackCandidates(
    manifest: NormalizedCharacterManifest,
    requestedState: string
  ): ResolutionCandidate[] {
    const candidates: ResolutionCandidate[] = [];
    const visitedKeys = new Set<string>();

    let primary: ReturnType<typeof resolveAnimationDef<NormalizedAnimationDef>>;
    try {
      primary = resolveAnimationDef(manifest, requestedState);
    } catch (err) {
      throw new AssetLoaderError(
        'INVALID_MANIFEST',
        err instanceof Error ? err.message : String(err),
        { characterId: manifest.id, requestedState, cause: err }
      );
    }

    candidates.push({
      animationKey: primary.animationKey,
      definition: primary.definition,
      usedFallback: primary.usedFallback,
      fallbackChain: [...primary.fallbackChain],
      reason: primary.reason,
    });
    visitedKeys.add(primary.animationKey);

    let chain = [...primary.fallbackChain];
    let current = primary.animationKey;

    while (
      manifest.fallbacks &&
      Object.prototype.hasOwnProperty.call(manifest.fallbacks, current)
    ) {
      const next = manifest.fallbacks[current];
      if (visitedKeys.has(next)) {
        break;
      }
      if (!Object.prototype.hasOwnProperty.call(manifest.animations, next)) {
        break;
      }
      visitedKeys.add(next);
      chain = [...chain, next];
      candidates.push({
        animationKey: next,
        definition: manifest.animations[next],
        usedFallback: true,
        fallbackChain: chain,
        reason: next === 'idle' ? 'idle-fallback' : 'explicit-fallback',
      });
      current = next;
    }

    if (
      !visitedKeys.has('idle') &&
      Object.prototype.hasOwnProperty.call(manifest.animations, 'idle')
    ) {
      candidates.push({
        animationKey: 'idle',
        definition: manifest.animations.idle,
        usedFallback: true,
        fallbackChain: [...chain, 'idle'],
        reason: 'idle-fallback',
      });
    }

    return candidates;
  }

  private async acquireEntry(
    manifest: NormalizedCharacterManifest,
    stateKey: string,
    definition: NormalizedAnimationDef,
    loadGeneration: number,
    options: { isPreload: boolean; signal?: AbortSignal }
  ): Promise<CacheEntry<TBitmap>> {
    const key = makeCacheKey(manifest.id, definition.file);
    const { expectedWidth, expectedHeight } = computeExpectedDimensions(manifest, definition);

    // 1. Cache hit check
    const cached = this.cache.get(key);
    if (cached && !cached.closed) {
      if (cached.bitmap.width !== expectedWidth || cached.bitmap.height !== expectedHeight) {
        this.hits += 1;
        throw new AssetLoaderError(
          'DIMENSION_MISMATCH',
          `Cached bitmap dimensions ${cached.bitmap.width}x${cached.bitmap.height} do not match expected ${expectedWidth}x${expectedHeight} for '${stateKey}'`,
          { characterId: manifest.id, requestedState: stateKey }
        );
      }
      this.touchLru(key, cached);
      this.hits += 1;
      return cached;
    }

    // 2. Concurrent request deduplication (only within the same active generation)
    const existing = this.inFlight.get(key);
    if (
      existing &&
      existing.generation === loadGeneration &&
      !existing.abortedBySwitch &&
      !existing.controller.signal.aborted
    ) {
      this.hits += 1;
      existing.activeWaiters += 1;
      return await this.awaitWaiter(existing, options.signal, manifest.id, stateKey);
    }

    this.misses += 1;

    // 3. Validate URL before touching network or reserving a slot
    const { url, expectedMime } = buildValidatedAssetUrl(manifest.id, definition.file);

    // 4. Enforce strict 3-bitmap cap BEFORE calling createImageBitmap / fetching
    this.ensureSlotAvailable(manifest.id, stateKey, options.isPreload);

    const controller = new AbortController();

    const entryPromise = this.fetchDecodeAndCache({
      key,
      characterId: manifest.id,
      stateKey,
      fileName: definition.file,
      url,
      expectedMime,
      expectedWidth,
      expectedHeight,
      generation: loadGeneration,
      controller,
      isPreload: options.isPreload,
    }).finally(() => {
      const current = this.inFlight.get(key);
      if (current && current.promise === entryPromise) {
        this.inFlight.delete(key);
      }
    });

    const flightRecord: InFlightEntry<TBitmap> = {
      key,
      characterId: manifest.id,
      generation: loadGeneration,
      controller,
      promise: entryPromise,
      abortedBySwitch: false,
      activeWaiters: 1,
    };
    this.inFlight.set(key, flightRecord);

    return await this.awaitWaiter(flightRecord, options.signal, manifest.id, stateKey);
  }

  private async fetchDecodeAndCache(params: {
    key: string;
    characterId: string;
    stateKey: string;
    fileName: string;
    url: string;
    expectedMime: 'image/webp' | 'image/png';
    expectedWidth: number;
    expectedHeight: number;
    generation: number;
    controller: AbortController;
    isPreload: boolean;
  }): Promise<CacheEntry<TBitmap>> {
    const {
      key,
      characterId,
      stateKey,
      fileName,
      url,
      expectedMime,
      expectedWidth,
      expectedHeight,
      generation,
      controller,
      isPreload,
    } = params;

    let response: Response;
    try {
      response = await this.fetchFn(url, { signal: controller.signal });
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) {
        throw new AssetLoaderError('ABORTED', `Fetch aborted for '${url}'`, {
          characterId,
          requestedState: stateKey,
          cause: err,
        });
      }
      throw new AssetLoaderError('FETCH_ERROR', `Failed to fetch '${url}'`, {
        characterId,
        requestedState: stateKey,
        details: err instanceof Error ? err.message : String(err),
        cause: err,
      });
    }

    if (controller.signal.aborted || this.disposed || this.generation !== generation) {
      throw new AssetLoaderError('ABORTED', `Request superseded after fetch for '${url}'`, {
        characterId,
        requestedState: stateKey,
      });
    }

    if (!response.ok) {
      throw new AssetLoaderError(
        'HTTP_ERROR',
        `HTTP ${response.status} loading '${url}'`,
        { characterId, requestedState: stateKey }
      );
    }

    const rawContentType = response.headers?.get('content-type') ?? '';
    const mediaType = rawContentType.split(';')[0]?.trim().toLowerCase() ?? '';
    if (mediaType !== expectedMime) {
      throw new AssetLoaderError(
        'MIME_MISMATCH',
        `MIME type '${mediaType || 'missing'}' does not match expected '${expectedMime}' for '${fileName}'`,
        { characterId, requestedState: stateKey }
      );
    }

    let blob: Blob;
    try {
      blob = await response.blob();
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) {
        throw new AssetLoaderError('ABORTED', `Body read aborted for '${url}'`, {
          characterId,
          requestedState: stateKey,
          cause: err,
        });
      }
      throw new AssetLoaderError('FETCH_ERROR', `Failed to read response blob for '${url}'`, {
        characterId,
        requestedState: stateKey,
        cause: err,
      });
    }

    if (controller.signal.aborted || this.disposed || this.generation !== generation) {
      throw new AssetLoaderError('ABORTED', `Request superseded before decode for '${url}'`, {
        characterId,
        requestedState: stateKey,
      });
    }

    // Re-check strict capacity right before calling createImageBitmap().
    this.ensureSlotAvailable(characterId, stateKey, isPreload);

    this.decodingCount += 1;
    let bitmap: TBitmap | null = null;
    try {
      bitmap = await this.decodeFn(blob);
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) {
        throw new AssetLoaderError('ABORTED', `Decode aborted for '${url}'`, {
          characterId,
          requestedState: stateKey,
          cause: err,
        });
      }
      throw new AssetLoaderError('DECODE_ERROR', `Failed to decode image '${fileName}'`, {
        characterId,
        requestedState: stateKey,
        details: err instanceof Error ? err.message : String(err),
        cause: err,
      });
    } finally {
      this.decodingCount -= 1;
    }

    // If cancelled, disposed, or switched while decoding, close late bitmap immediately!
    if (
      this.disposed ||
      controller.signal.aborted ||
      this.generation !== generation ||
      this.activeCharacterId !== characterId
    ) {
      this.closeRawBitmap(bitmap);
      throw new AssetLoaderError(
        this.disposed ? 'DISPOSED' : 'ABORTED',
        `Decode finished after cancellation for '${url}'; bitmap closed safely`,
        { characterId, requestedState: stateKey }
      );
    }

    // Validate dimensions against manifest expectations
    if (
      !Number.isFinite(bitmap.width) ||
      !Number.isFinite(bitmap.height) ||
      bitmap.width <= 0 ||
      bitmap.height <= 0 ||
      bitmap.width !== expectedWidth ||
      bitmap.height !== expectedHeight ||
      expectedWidth > CHARACTER_ASSET_LIMITS.maxStripWidth ||
      expectedHeight > CHARACTER_ASSET_LIMITS.maxStripHeight
    ) {
      const actualW = bitmap.width;
      const actualH = bitmap.height;
      this.closeRawBitmap(bitmap);
      throw new AssetLoaderError(
        'DIMENSION_MISMATCH',
        `Decoded bitmap dimensions ${actualW}x${actualH} do not match expected ${expectedWidth}x${expectedHeight} for '${fileName}'`,
        { characterId, requestedState: stateKey }
      );
    }

    // Guard against cache insertion exceeding cap if state changed unexpectedly
    if (this.cache.size >= MAX_DECODED_BITMAPS) {
      if (isPreload || !this.evictOneUnleased()) {
        this.closeRawBitmap(bitmap);
        throw new AssetLoaderError(
          'CAPACITY_EXCEEDED',
          `Cannot cache '${fileName}': all ${MAX_DECODED_BITMAPS} ImageBitmap slots are actively leased`,
          { characterId, requestedState: stateKey }
        );
      }
    }

    const entry: CacheEntry<TBitmap> = {
      key,
      characterId,
      fileName,
      bitmap,
      leaseCount: 0,
      closed: false,
    };
    this.cache.set(key, entry);
    return entry;
  }

  /**
   * Ensures at least one slot is free for a new bitmap without exceeding MAX_DECODED_BITMAPS.
   * For preload requests, never evicts existing cached entries.
   */
  private ensureSlotAvailable(characterId: string, stateKey: string, isPreload: boolean): void {
    while (this.cache.size + this.decodingCount >= MAX_DECODED_BITMAPS) {
      if (isPreload) {
        throw new AssetLoaderError(
          'CAPACITY_EXCEEDED',
          `Skipping preload for '${stateKey}': no spare capacity in ${MAX_DECODED_BITMAPS}-bitmap cache`,
          { characterId, requestedState: stateKey }
        );
      }
      if (!this.evictOneUnleased()) {
        throw new AssetLoaderError(
          'CAPACITY_EXCEEDED',
          `All ${MAX_DECODED_BITMAPS} ImageBitmap slots are actively leased or decoding; release an unused lease before loading '${stateKey}'`,
          { characterId, requestedState: stateKey }
        );
      }
    }
  }

  /**
   * Evicts a single unleased entry in LRU order (preferring obsolete-character entries first).
   * Returns true if an entry was evicted and closed.
   */
  private evictOneUnleased(): boolean {
    let victim: CacheEntry<TBitmap> | null = null;

    // Pass 1: prefer unleased entries from obsolete characters
    for (const entry of this.cache.values()) {
      if (entry.leaseCount === 0 && entry.characterId !== this.activeCharacterId) {
        victim = entry;
        break;
      }
    }

    // Pass 2: oldest unleased entry from current character (LRU order)
    if (!victim) {
      for (const entry of this.cache.values()) {
        if (entry.leaseCount === 0) {
          victim = entry;
          break;
        }
      }
    }

    if (!victim) {
      return false;
    }

    this.cache.delete(victim.key);
    this.evictions += 1;
    this.closeEntryBitmap(victim);
    return true;
  }

  private evictObsoleteUnleasedEntries(): void {
    for (const [key, entry] of Array.from(this.cache.entries())) {
      if (entry.characterId !== this.activeCharacterId && entry.leaseCount === 0) {
        this.cache.delete(key);
        this.evictions += 1;
        this.closeEntryBitmap(entry);
      }
    }
  }

  private touchLru(key: string, entry: CacheEntry<TBitmap>): void {
    this.cache.delete(key);
    this.cache.set(key, entry);
  }

  private createLease(
    entry: CacheEntry<TBitmap>,
    asset: LoadedAnimationAsset<TBitmap>
  ): AssetLease<TBitmap> {
    entry.leaseCount += 1;
    let released = false;

    const release = (): void => {
      if (released) {
        return;
      }
      released = true;
      entry.leaseCount = Math.max(0, entry.leaseCount - 1);

      // If entry belongs to an obsolete character or loader was disposed, close immediately.
      if (
        entry.leaseCount === 0 &&
        (this.disposed || entry.characterId !== this.activeCharacterId)
      ) {
        if (this.cache.get(entry.key) === entry) {
          this.cache.delete(entry.key);
        }
        this.closeEntryBitmap(entry);
      }
    };

    return {
      asset,
      get isReleased(): boolean {
        return released;
      },
      release,
    };
  }

  private abortInFlight(): void {
    for (const flight of this.inFlight.values()) {
      flight.abortedBySwitch = true;
      flight.controller.abort();
    }
    this.inFlight.clear();
  }

  private awaitWaiter(
    flight: InFlightEntry<TBitmap>,
    signal: AbortSignal | undefined,
    characterId: string,
    requestedState: string
  ): Promise<CacheEntry<TBitmap>> {
    if (!signal) {
      return flight.promise.finally(() => {
        flight.activeWaiters = Math.max(0, flight.activeWaiters - 1);
      });
    }

    if (signal.aborted) {
      flight.activeWaiters = Math.max(0, flight.activeWaiters - 1);
      if (flight.activeWaiters === 0) {
        flight.controller.abort();
      }
      // Prevent unhandled rejection on the underlying shared promise if we are the last waiter
      flight.promise.catch(() => undefined);
      return Promise.reject(
        new AssetLoaderError('ABORTED', 'Asset load aborted', { characterId, requestedState })
      );
    }

    return new Promise<CacheEntry<TBitmap>>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        flight.activeWaiters = Math.max(0, flight.activeWaiters - 1);
        if (flight.activeWaiters === 0) {
          flight.controller.abort();
        }
        flight.promise.catch(() => undefined);
        reject(
          new AssetLoaderError('ABORTED', 'Asset load aborted', { characterId, requestedState })
        );
      };
      signal.addEventListener('abort', onAbort, { once: true });
      flight.promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          if (settled) return;
          settled = true;
          flight.activeWaiters = Math.max(0, flight.activeWaiters - 1);
          resolve(value);
        },
        (err) => {
          signal.removeEventListener('abort', onAbort);
          if (settled) return;
          settled = true;
          flight.activeWaiters = Math.max(0, flight.activeWaiters - 1);
          reject(err);
        }
      );
    });
  }

  private closeEntryBitmap(entry: CacheEntry<TBitmap>): void {
    if (entry.closed) {
      return;
    }
    entry.closed = true;
    this.closeRawBitmap(entry.bitmap);
  }

  private closeRawBitmap(bitmap: TBitmap): void {
    this.closedBitmaps += 1;
    try {
      bitmap.close();
    } catch {
      // Ignore errors from already-closed bitmaps
    }
  }

  private reportErrorOnce(report: AssetErrorReport): void {
    const dedupKey = `${report.characterId}:${report.requestedState}:${report.failedState}`;
    if (this.reportedErrors.has(dedupKey)) {
      return;
    }
    this.reportedErrors.add(dedupKey);
    this.onError?.(report);
  }
}
