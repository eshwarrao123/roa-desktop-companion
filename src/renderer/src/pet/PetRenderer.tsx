import React, { useEffect, useRef, useState } from 'react';
import type { CharacterManifest, PetAnimation } from '@shared/types/pet';
import {
  AssetLoader,
  AssetLoaderError,
  type AssetLease,
  type ImageBitmapLike,
} from './engine/AssetLoader';
import {
  AnimationPlayer,
  type AnimationPlayerCallbacks,
} from './engine/AnimationPlayer';
import {
  STAGE_SIZE_CSS,
  computeBackingStoreSize,
  drawNeutralMidnightFallback,
  drawSpriteFrame,
  formatCompanionAriaLabel,
  resolveRendererCharacter,
} from './petRendererHelpers';

export type PetRendererStatus = 'idle' | 'loading' | 'ready' | 'fallback';

export interface PetRendererProps<TBitmap extends ImageBitmapLike = ImageBitmap> {
  character: CharacterManifest | null;
  animationKey: PetAnimation;
  flipX?: boolean;
  reminderTitle?: string | null;
  /** Optional DI hooks for deterministic unit tests (defaults to M21.2c engines). */
  createAssetLoader?: () => AssetLoader<TBitmap>;
  createAnimationPlayer?: (
    callbacks: AnimationPlayerCallbacks,
    reducedMotion: boolean
  ) => AnimationPlayer;
  onStatusChange?: (status: PetRendererStatus) => void;
}

function getInitialReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function getCurrentWindowDpr(): number {
  if (typeof window === 'undefined') {
    return 1;
  }
  return window.devicePixelRatio || 1;
}

/**
 * Character-independent Canvas 2D companion renderer.
 *
 * Connects M21.2c `AssetLoader` + `AnimationPlayer` directly to `<canvas>` draws
 * without triggering React re-renders on every animation frame.
 * Zero character-ID-specific SVG or layout branches.
 */
export const PetRenderer: React.FC<PetRendererProps> = ({
  character,
  animationKey,
  flipX = false,
  reminderTitle = null,
  createAssetLoader,
  createAnimationPlayer,
  onStatusChange,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loaderRef = useRef<AssetLoader | null>(null);
  const playerRef = useRef<AnimationPlayer | null>(null);
  const activeLeaseRef = useRef<AssetLease | null>(null);
  const currentFrameRef = useRef<number>(0);
  const flipXRef = useRef<boolean>(flipX);
  const activeCharIdRef = useRef<string | null>(null);
  const requestIdRef = useRef<number>(0);
  const usingFallbackRef = useRef<boolean>(true);
  const onStatusChangeRef = useRef(onStatusChange);

  const [renderStatus, setRenderStatus] = useState<PetRendererStatus>('idle');

  onStatusChangeRef.current = onStatusChange;

  const updateStatus = (next: PetRendererStatus) => {
    setRenderStatus((prev) => (prev === next ? prev : next));
    onStatusChangeRef.current?.(next);
  };

  const configureCanvasBackingStore = (canvas: HTMLCanvasElement): CanvasRenderingContext2D | null => {
    const { width, height, dpr } = computeBackingStoreSize(STAGE_SIZE_CSS, getCurrentWindowDpr());
    if (canvas.width !== width) {
      canvas.width = width;
    }
    if (canvas.height !== height) {
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return null;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  };

  const drawCurrent = () => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const ctx = configureCanvasBackingStore(canvas);
    if (!ctx) {
      return;
    }

    const lease = activeLeaseRef.current;
    if (!usingFallbackRef.current && lease && !lease.isReleased) {
      drawSpriteFrame(ctx, lease.asset.bitmap as CanvasImageSource, {
        frameWidth: lease.asset.frameWidth,
        frameHeight: lease.asset.frameHeight,
        stageSizeCss: STAGE_SIZE_CSS,
        anchor: lease.asset.anchor,
        frameIndex: currentFrameRef.current,
        flipX: flipXRef.current,
      });
      return;
    }

    drawNeutralMidnightFallback(ctx, STAGE_SIZE_CSS);
  };

  const drawFallback = () => {
    usingFallbackRef.current = true;
    drawCurrent();
  };

  // 1. Mount lifecycle: initialize engines + DPR / reduced-motion / visibility listeners
  useEffect(() => {
    const initialReducedMotion = getInitialReducedMotion();

    const loader = createAssetLoader ? createAssetLoader() : new AssetLoader();
    const callbacks: AnimationPlayerCallbacks = {
      onFrame: (frameIndex) => {
        currentFrameRef.current = frameIndex;
        drawCurrent();
      },
      onComplete: () => {
        // Completion is intentionally reported without auto-transitioning to nextState;
        // PetApp/usePetBehavior remain the source of truth for mood/behavior changes.
      },
    };
    const player = createAnimationPlayer
      ? createAnimationPlayer(callbacks, initialReducedMotion)
      : new AnimationPlayer({ callbacks, reducedMotion: initialReducedMotion });

    loaderRef.current = loader as AssetLoader;
    playerRef.current = player;

    drawFallback();

    // DPR-change listener (re-subscribes whenever display scale changes across monitors)
    let dprMediaQuery: MediaQueryList | null = null;
    const handleDprChange = () => {
      drawCurrent();
      bindDprQuery();
    };
    const bindDprQuery = () => {
      if (dprMediaQuery) {
        dprMediaQuery.removeEventListener('change', handleDprChange);
        dprMediaQuery = null;
      }
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        const currentDpr = getCurrentWindowDpr();
        dprMediaQuery = window.matchMedia(`(resolution: ${currentDpr}dppx)`);
        dprMediaQuery.addEventListener('change', handleDprChange);
      }
    };
    bindDprQuery();

    // Reduced-motion live listener
    const reducedMediaQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const handleReducedMotionChange = (event: MediaQueryListEvent) => {
      player.setReducedMotion(event.matches);
    };
    reducedMediaQuery?.addEventListener('change', handleReducedMotionChange);

    // Document visibility pause/resume listener
    const handleVisibilityChange = () => {
      if (typeof document === 'undefined') {
        return;
      }
      if (document.hidden) {
        player.pause();
        loader.cancelPreload();
      } else {
        player.resume();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      requestIdRef.current += 1;
      if (dprMediaQuery) {
        dprMediaQuery.removeEventListener('change', handleDprChange);
      }
      reducedMediaQuery?.removeEventListener('change', handleReducedMotionChange);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      player.dispose();
      playerRef.current = null;

      if (activeLeaseRef.current) {
        activeLeaseRef.current.release();
        activeLeaseRef.current = null;
      }

      loader.dispose();
      loaderRef.current = null;
      activeCharIdRef.current = null;
    };
  }, []);

  // 2. Redraw immediately on flipX changes without reloading assets or resetting timeline
  useEffect(() => {
    flipXRef.current = flipX;
    if (!usingFallbackRef.current) {
      drawCurrent();
    }
  }, [flipX]);

  // 3. Load & animate whenever character or requested animationKey changes
  useEffect(() => {
    const loader = loaderRef.current;
    const player = playerRef.current;
    if (!loader || !player) {
      return;
    }

    const requestId = ++requestIdRef.current;
    const resolved = resolveRendererCharacter(character);

    // Degraded, missing, or invalid packs MUST display the generic Midnight fallback
    // rather than loading placeholder artwork as production characters.
    if (!resolved.isHealthy || !resolved.manifest) {
      player.stop();
      loader.cancelPreload();
      if (activeLeaseRef.current) {
        activeLeaseRef.current.release();
        activeLeaseRef.current = null;
      }
      activeCharIdRef.current = null;
      currentFrameRef.current = 0;
      drawFallback();
      updateStatus('fallback');
      return;
    }

    const manifest = resolved.manifest;
    const switchingCharacter = activeCharIdRef.current !== manifest.id;
    activeCharIdRef.current = manifest.id;

    // Stop previous animation callbacks cleanly before switching state
    player.stop();
    loader.cancelPreload();

    if (switchingCharacter) {
      loader.switchCharacter(manifest.id);
    }

    updateStatus('loading');

    const loadController = new AbortController();

    const startLoad = async (retriedAfterRelease = false): Promise<void> => {
      try {
        const lease = await loader.load(manifest, animationKey, {
          signal: loadController.signal,
        });

        if (requestId !== requestIdRef.current || loadController.signal.aborted) {
          lease.release();
          return;
        }

        const previousLease = activeLeaseRef.current;
        activeLeaseRef.current = lease as AssetLease;
        usingFallbackRef.current = false;
        currentFrameRef.current = 0;

        // Release old lease only after the new lease is safely installed
        if (previousLease && previousLease !== lease) {
          previousLease.release();
        }

        player.play(lease.asset.definition);
        if (typeof document !== 'undefined' && document.hidden) {
          player.pause();
        } else if (lease.asset.resolvedState === 'idle') {
          loader.schedulePreload(manifest, undefined, { activeState: 'idle' });
        }

        updateStatus('ready');
      } catch (err) {
        if (requestId !== requestIdRef.current || loadController.signal.aborted) {
          return;
        }

        const code = err instanceof AssetLoaderError ? err.code : undefined;
        if (code === 'ABORTED' || code === 'DISPOSED') {
          return;
        }

        // Release active lease and retry once if transient capacity exhaustion occurred
        if (code === 'CAPACITY_EXCEEDED' && !retriedAfterRelease && activeLeaseRef.current) {
          activeLeaseRef.current.release();
          activeLeaseRef.current = null;
          await startLoad(true);
          return;
        }

        // Fallback safely to neutral Midnight silhouette
        if (activeLeaseRef.current) {
          activeLeaseRef.current.release();
          activeLeaseRef.current = null;
        }
        currentFrameRef.current = 0;
        drawFallback();
        updateStatus('fallback');
      }
    };

    void startLoad();

    return () => {
      loadController.abort();
    };
  }, [character, animationKey]);

  const ariaLabel = formatCompanionAriaLabel(character?.name, animationKey, reminderTitle);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={ariaLabel}
      data-render-status={renderStatus}
      data-animation-key={animationKey}
      width={STAGE_SIZE_CSS}
      height={STAGE_SIZE_CSS}
      className="block select-none pointer-events-none"
      style={{ width: `${STAGE_SIZE_CSS}px`, height: `${STAGE_SIZE_CSS}px` }}
    />
  );
};
