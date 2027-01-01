import type { NormalizedAnimationDef, PlaybackDirection } from '@shared/types/pet';

/**
 * Minimal animation definition input accepted by AnimationPlayer.
 * Directly satisfied by M21.2a's `NormalizedAnimationDef` and `AnimationDefinitionV2`.
 */
export type AnimationPlayerDefinition = Pick<
  NormalizedAnimationDef,
  'frames' | 'frameRate' | 'loop'
> & {
  readonly frameDurationsMs?: readonly number[];
  readonly playbackDirection?: PlaybackDirection;
  readonly repeatCount?: number;
  readonly holdLastFrame?: boolean;
  readonly nextState?: string;
  readonly defaultDurationMs?: number;
  readonly reducedMotionFrame?: number;
};

export type AnimationPlayerStatus =
  | 'idle'
  | 'playing'
  | 'paused'
  | 'stopped'
  | 'completed'
  | 'disposed';

export interface FrameChangeInfo {
  readonly frameIndex: number;
  readonly stepIndex: number;
  readonly cycle: number;
  readonly elapsedMs: number;
  readonly reducedMotion: boolean;
}

export interface AnimationCompleteInfo {
  readonly finalFrameIndex: number;
  readonly nextState: string | undefined;
  readonly holdLastFrame: boolean;
  readonly cyclesCompleted: number;
  readonly elapsedMs: number;
}

export interface AnimationPlayerCallbacks {
  onFrame?: (frameIndex: number, info: FrameChangeInfo) => void;
  onComplete?: (info: AnimationCompleteInfo) => void;
}

export interface AnimationPlayerStatusSnapshot {
  readonly status: AnimationPlayerStatus;
  readonly currentFrame: number;
  readonly currentStepIndex: number;
  readonly currentCycle: number;
  readonly elapsedMs: number;
  readonly reducedMotion: boolean;
  readonly hasPendingTimeout: boolean;
  readonly hasPendingRaf: boolean;
  readonly hasAnimation: boolean;
  readonly disposed: boolean;
}

export interface AnimationScheduler {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
  requestAnimationFrame(callback: (timestamp: number) => void): unknown;
  cancelAnimationFrame(handle: unknown): void;
}

export interface AnimationPlayerOptions {
  scheduler?: AnimationScheduler;
  callbacks?: AnimationPlayerCallbacks;
  reducedMotion?: boolean;
}

interface CompiledTimeline {
  readonly sequence: readonly number[];
  readonly stepStarts: readonly number[];
  readonly stepEnds: readonly number[];
  readonly cycleDurationMs: number;
  readonly totalDurationMs: number;
  readonly repeatCount: number;
  readonly loop: boolean;
  readonly holdLastFrame: boolean;
  readonly reducedMotionFrame: number;
  readonly nextState: string | undefined;
}

interface TimelineSample {
  readonly completed: boolean;
  readonly frameIndex: number;
  readonly stepIndex: number;
  readonly cycle: number;
  readonly nextBoundaryMs: number;
}

function createDefaultScheduler(): AnimationScheduler {
  return {
    now: () =>
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now(),
    setTimeout: (cb, delayMs) => globalThis.setTimeout(cb, delayMs),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
    requestAnimationFrame: (cb) => {
      if (typeof globalThis.requestAnimationFrame === 'function') {
        return globalThis.requestAnimationFrame(cb);
      }
      return globalThis.setTimeout(() => cb(Date.now()), 0);
    },
    cancelAnimationFrame: (handle) => {
      if (typeof globalThis.cancelAnimationFrame === 'function') {
        globalThis.cancelAnimationFrame(handle as number);
        return;
      }
      globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };
}

/**
 * Builds the exact ordered frame sequence for one playback cycle.
 *
 * For 4 frames:
 * - `forward`:  [0, 1, 2, 3]
 * - `reverse`:  [3, 2, 1, 0]
 * - `pingpong`: [0, 1, 2, 3, 2, 1] (no duplicated endpoints)
 */
export function buildPlaybackSequence(
  frameCount: number,
  direction: PlaybackDirection
): number[] {
  if (frameCount <= 0 || !Number.isInteger(frameCount)) {
    return [];
  }

  if (frameCount === 1) {
    return [0];
  }

  if (direction === 'reverse') {
    const seq: number[] = [];
    for (let i = frameCount - 1; i >= 0; i -= 1) {
      seq.push(i);
    }
    return seq;
  }

  if (direction === 'pingpong') {
    const seq: number[] = [];
    for (let i = 0; i < frameCount; i += 1) {
      seq.push(i);
    }
    // Omit endpoints so frame `frameCount - 1` and frame `0` are not doubled.
    for (let i = frameCount - 2; i >= 1; i -= 1) {
      seq.push(i);
    }
    return seq;
  }

  const seq: number[] = [];
  for (let i = 0; i < frameCount; i += 1) {
    seq.push(i);
  }
  return seq;
}

/**
 * Compiles an animation definition into an immutable deterministic timeline.
 *
 * Variable duration assignment rule:
 * When `frameDurationsMs` is provided with length equal to `frames`, each step
 * displaying frame `f` uses `frameDurationsMs[f]` regardless of playback direction.
 * Otherwise every frame uses the uniform duration `1000 / frameRate`.
 */
function compileTimeline(def: AnimationPlayerDefinition): CompiledTimeline | null {
  if (!def || typeof def !== 'object') {
    return null;
  }

  if (!Number.isInteger(def.frames) || def.frames < 1) {
    return null;
  }

  const hasValidFrameRate = Number.isFinite(def.frameRate) && def.frameRate > 0;
  const hasValidDurations =
    Array.isArray(def.frameDurationsMs) &&
    def.frameDurationsMs.length === def.frames &&
    def.frameDurationsMs.every((d) => Number.isFinite(d) && d > 0);

  if (!hasValidFrameRate && !hasValidDurations) {
    return null;
  }

  const direction: PlaybackDirection = def.playbackDirection ?? 'forward';
  const sequence = buildPlaybackSequence(def.frames, direction);
  if (sequence.length === 0) {
    return null;
  }

  const uniformDurationMs = hasValidFrameRate ? 1000 / def.frameRate : 250;
  const getFrameDuration = (frameIndex: number): number =>
    hasValidDurations ? def.frameDurationsMs![frameIndex] : uniformDurationMs;

  const stepStarts: number[] = [];
  const stepEnds: number[] = [];
  let cursor = 0;

  for (const frameIndex of sequence) {
    const duration = getFrameDuration(frameIndex);
    stepStarts.push(cursor);
    cursor += duration;
    stepEnds.push(cursor);
  }

  const loop = Boolean(def.loop);
  const repeatCount = loop
    ? Infinity
    : Math.max(1, Number.isFinite(def.repeatCount) ? Math.floor(def.repeatCount!) : 1);
  const holdLastFrame = loop ? false : (def.holdLastFrame ?? true);
  const rawReducedFrame = def.reducedMotionFrame ?? 0;
  const reducedMotionFrame =
    Number.isInteger(rawReducedFrame) && rawReducedFrame >= 0 && rawReducedFrame < def.frames
      ? rawReducedFrame
      : 0;

  return {
    sequence,
    stepStarts,
    stepEnds,
    cycleDurationMs: cursor,
    totalDurationMs: loop ? Infinity : cursor * repeatCount,
    repeatCount,
    loop,
    holdLastFrame,
    reducedMotionFrame,
    nextState: def.nextState,
  };
}

function sampleTimeline(timeline: CompiledTimeline, elapsedMs: number): TimelineSample {
  const safeElapsed = Math.max(0, elapsedMs);

  if (!timeline.loop && safeElapsed >= timeline.totalDurationMs) {
    const lastStep = timeline.sequence.length - 1;
    const terminalFrame = timeline.holdLastFrame
      ? timeline.sequence[lastStep]
      : timeline.sequence[0];
    return {
      completed: true,
      frameIndex: terminalFrame,
      stepIndex: timeline.holdLastFrame ? lastStep : 0,
      cycle: timeline.repeatCount,
      nextBoundaryMs: 0,
    };
  }

  const cycle = Math.floor(safeElapsed / timeline.cycleDurationMs);
  const timeInCycle = safeElapsed - cycle * timeline.cycleDurationMs;

  let stepIndex = timeline.sequence.length - 1;
  for (let i = 0; i < timeline.stepEnds.length; i += 1) {
    if (timeInCycle < timeline.stepEnds[i]) {
      stepIndex = i;
      break;
    }
  }

  const nextBoundaryMs = Math.max(0, timeline.stepEnds[stepIndex] - timeInCycle);

  return {
    completed: false,
    frameIndex: timeline.sequence[stepIndex],
    stepIndex,
    cycle,
    nextBoundaryMs,
  };
}

/**
 * Pure, framework-independent deterministic animation clock.
 *
 * Scheduling strategy (low CPU):
 * 1. Schedules a single `setTimeout()` for the next frame boundary.
 * 2. When that timeout fires and the frame index actually changes, requests a single
 *    `requestAnimationFrame()` to emit the frame update.
 * 3. Re-samples elapsed time inside the rAF callback so late timers never drift.
 * 4. Never runs a permanent 60 Hz rAF loop.
 */
export class AnimationPlayer {
  private readonly scheduler: AnimationScheduler;
  private onFrame?: (frameIndex: number, info: FrameChangeInfo) => void;
  private onComplete?: (info: AnimationCompleteInfo) => void;

  private timeline: CompiledTimeline | null = null;
  private status: AnimationPlayerStatus = 'idle';
  private reducedMotion: boolean;

  private currentFrame = 0;
  private currentStepIndex = 0;
  private currentCycle = 0;

  private startTimeMs = 0;
  private accumulatedElapsedMs = 0;
  private completionEmitted = false;

  private timeoutHandle: unknown = null;
  private rafHandle: unknown = null;
  private disposed = false;

  constructor(options: AnimationPlayerOptions = {}) {
    this.scheduler = options.scheduler ?? createDefaultScheduler();
    this.onFrame = options.callbacks?.onFrame;
    this.onComplete = options.callbacks?.onComplete;
    this.reducedMotion = Boolean(options.reducedMotion);
  }

  /** Updates callbacks without recreating the player. Ignored after disposal. */
  public setCallbacks(callbacks: AnimationPlayerCallbacks): void {
    if (this.disposed) {
      return;
    }
    this.onFrame = callbacks.onFrame;
    this.onComplete = callbacks.onComplete;
  }

  /**
   * Starts playing `definition` from elapsed time 0, cleanly interrupting any prior animation.
   * Returns `false` if the player is disposed or the definition is invalid/empty.
   */
  public play(definition: AnimationPlayerDefinition): boolean {
    if (this.disposed) {
      return false;
    }

    this.cancelScheduled();

    const compiled = compileTimeline(definition);
    if (!compiled) {
      this.timeline = null;
      this.status = 'stopped';
      this.currentFrame = 0;
      this.currentStepIndex = 0;
      this.currentCycle = 0;
      this.accumulatedElapsedMs = 0;
      this.completionEmitted = false;
      return false;
    }

    this.timeline = compiled;
    this.accumulatedElapsedMs = 0;
    this.startTimeMs = this.scheduler.now();
    this.completionEmitted = false;
    this.status = 'playing';

    if (this.reducedMotion) {
      this.currentFrame = compiled.reducedMotionFrame;
      this.currentStepIndex = 0;
      this.currentCycle = 0;
      this.emitFrame(compiled.reducedMotionFrame, 0, 0, 0, true);
      return true;
    }

    const initial = sampleTimeline(compiled, 0);
    this.currentFrame = initial.frameIndex;
    this.currentStepIndex = initial.stepIndex;
    this.currentCycle = initial.cycle;
    this.emitFrame(initial.frameIndex, initial.stepIndex, initial.cycle, 0, false);

    // Single-frame looping animation requires no timers or rAF callbacks.
    if (compiled.loop && compiled.sequence.length === 1) {
      return true;
    }

    this.scheduleNextBoundary(initial.nextBoundaryMs);
    return true;
  }

  /**
   * Pauses playback, cancels all pending timers/rAF callbacks, and preserves timeline position.
   */
  public pause(): void {
    if (this.disposed || this.status !== 'playing') {
      return;
    }

    if (!this.reducedMotion) {
      this.accumulatedElapsedMs = this.getElapsedMsInternal();
    }
    this.cancelScheduled();
    this.status = 'paused';
  }

  /**
   * Resumes a paused animation from its preserved elapsed position without jumping.
   * Returns `false` if not paused, disposed, or no animation is loaded.
   */
  public resume(): boolean {
    if (this.disposed || this.status !== 'paused' || !this.timeline) {
      return false;
    }

    this.startTimeMs = this.scheduler.now();
    this.status = 'playing';

    if (this.reducedMotion) {
      return true;
    }

    if (this.timeline.loop && this.timeline.sequence.length === 1) {
      return true;
    }

    const sample = sampleTimeline(this.timeline, this.accumulatedElapsedMs);
    if (sample.completed) {
      this.finishOneShot(sample, this.accumulatedElapsedMs);
      return true;
    }

    if (sample.frameIndex !== this.currentFrame) {
      this.currentFrame = sample.frameIndex;
      this.currentStepIndex = sample.stepIndex;
      this.currentCycle = sample.cycle;
      this.emitFrame(
        sample.frameIndex,
        sample.stepIndex,
        sample.cycle,
        this.accumulatedElapsedMs,
        false
      );
    }

    this.scheduleNextBoundary(sample.nextBoundaryMs);
    return true;
  }

  /**
   * Stops playback, cancels all pending callbacks, and resets elapsed progress.
   */
  public stop(): void {
    if (this.disposed) {
      return;
    }

    this.cancelScheduled();
    this.accumulatedElapsedMs = 0;
    this.currentStepIndex = 0;
    this.currentCycle = 0;
    this.completionEmitted = false;
    this.status = 'stopped';
  }

  /**
   * Dynamically toggles reduced motion without losing the loaded animation identity.
   *
   * - When enabled: cancels all timers/rAF and emits `reducedMotionFrame` once.
   * - When disabled: if currently playing (and not completed), resumes scheduling from
   *   the preserved timeline position.
   */
  public setReducedMotion(enabled: boolean): void {
    if (this.disposed || this.reducedMotion === enabled) {
      return;
    }

    const wasReduced = this.reducedMotion;
    this.reducedMotion = enabled;

    if (!this.timeline) {
      return;
    }

    if (enabled && !wasReduced) {
      if (this.status === 'playing') {
        this.accumulatedElapsedMs = this.getElapsedMsInternal();
      }
      this.cancelScheduled();

      if (this.status === 'playing' || this.status === 'paused' || this.status === 'completed') {
        this.currentFrame = this.timeline.reducedMotionFrame;
        this.emitFrame(
          this.timeline.reducedMotionFrame,
          0,
          this.currentCycle,
          this.accumulatedElapsedMs,
          true
        );
      }
      return;
    }

    // Reduced motion turned OFF
    if (this.status === 'playing') {
      this.startTimeMs = this.scheduler.now();
      const elapsed = this.accumulatedElapsedMs;
      const sample = sampleTimeline(this.timeline, elapsed);

      if (sample.completed) {
        this.finishOneShot(sample, elapsed);
        return;
      }

      this.currentFrame = sample.frameIndex;
      this.currentStepIndex = sample.stepIndex;
      this.currentCycle = sample.cycle;
      this.emitFrame(sample.frameIndex, sample.stepIndex, sample.cycle, elapsed, false);

      if (!(this.timeline.loop && this.timeline.sequence.length === 1)) {
        this.scheduleNextBoundary(sample.nextBoundaryMs);
      }
    }
  }

  /**
   * Returns a read-only snapshot of current player state for rendering diagnostics and tests.
   */
  public getStatus(): AnimationPlayerStatusSnapshot {
    const elapsedMs =
      this.status === 'playing' && !this.reducedMotion
        ? this.getElapsedMsInternal()
        : this.accumulatedElapsedMs;

    return {
      status: this.status,
      currentFrame: this.currentFrame,
      currentStepIndex: this.currentStepIndex,
      currentCycle: this.currentCycle,
      elapsedMs,
      reducedMotion: this.reducedMotion,
      hasPendingTimeout: this.timeoutHandle !== null,
      hasPendingRaf: this.rafHandle !== null,
      hasAnimation: this.timeline !== null,
      disposed: this.disposed,
    };
  }

  /**
   * Idempotently disposes the player, cancelling all pending timers and rAF callbacks
   * and releasing callback/timeline references.
   */
  public dispose(): void {
    if (this.disposed) {
      return;
    }

    this.disposed = true;
    this.status = 'disposed';
    this.cancelScheduled();
    this.timeline = null;
    this.onFrame = undefined;
    this.onComplete = undefined;
  }

  private getElapsedMsInternal(): number {
    return this.accumulatedElapsedMs + Math.max(0, this.scheduler.now() - this.startTimeMs);
  }

  private scheduleNextBoundary(delayMs: number): void {
    this.cancelTimeout();
    if (this.disposed || this.status !== 'playing' || this.reducedMotion || !this.timeline) {
      return;
    }

    const clampedDelay = Math.max(0, delayMs);
    this.timeoutHandle = this.scheduler.setTimeout(() => {
      this.timeoutHandle = null;
      this.onBoundaryTimeout();
    }, clampedDelay);
  }

  private onBoundaryTimeout(): void {
    if (this.disposed || this.status !== 'playing' || this.reducedMotion || !this.timeline) {
      return;
    }

    const elapsed = this.getElapsedMsInternal();
    const sample = sampleTimeline(this.timeline, elapsed);

    if (sample.completed) {
      if (sample.frameIndex !== this.currentFrame) {
        this.requestSingleDrawFrame();
        return;
      }
      this.finishOneShot(sample, elapsed);
      return;
    }

    // Only request an animation frame when the visible frame index actually changes.
    if (sample.frameIndex !== this.currentFrame) {
      this.requestSingleDrawFrame();
      return;
    }

    // Timer woke early; reschedule without waking rAF.
    this.scheduleNextBoundary(sample.nextBoundaryMs);
  }

  private requestSingleDrawFrame(): void {
    if (this.rafHandle !== null || this.disposed || this.status !== 'playing' || this.reducedMotion) {
      return;
    }

    this.rafHandle = this.scheduler.requestAnimationFrame(() => {
      this.rafHandle = null;
      this.onAnimationFrame();
    });
  }

  private onAnimationFrame(): void {
    if (this.disposed || this.status !== 'playing' || this.reducedMotion || !this.timeline) {
      return;
    }

    // Re-sample using monotonic clock so late rAF scheduling never introduces drift.
    const elapsed = this.getElapsedMsInternal();
    const sample = sampleTimeline(this.timeline, elapsed);

    if (sample.completed) {
      this.finishOneShot(sample, elapsed);
      return;
    }

    if (sample.frameIndex !== this.currentFrame || sample.stepIndex !== this.currentStepIndex) {
      this.currentFrame = sample.frameIndex;
      this.currentStepIndex = sample.stepIndex;
      this.currentCycle = sample.cycle;
      this.emitFrame(sample.frameIndex, sample.stepIndex, sample.cycle, elapsed, false);
    }

    this.scheduleNextBoundary(sample.nextBoundaryMs);
  }

  private finishOneShot(sample: TimelineSample, elapsedMs: number): void {
    if (this.completionEmitted || this.disposed || !this.timeline) {
      return;
    }

    this.cancelScheduled();
    this.completionEmitted = true;
    this.accumulatedElapsedMs = this.timeline.totalDurationMs;
    this.status = 'completed';

    const previousFrame = this.currentFrame;
    this.currentFrame = sample.frameIndex;
    this.currentStepIndex = sample.stepIndex;
    this.currentCycle = sample.cycle;

    if (sample.frameIndex !== previousFrame) {
      this.emitFrame(sample.frameIndex, sample.stepIndex, sample.cycle, elapsedMs, false);
    }

    const completeCb = this.onComplete;
    if (completeCb) {
      completeCb({
        finalFrameIndex: sample.frameIndex,
        nextState: this.timeline.nextState,
        holdLastFrame: this.timeline.holdLastFrame,
        cyclesCompleted: this.timeline.repeatCount,
        elapsedMs,
      });
    }
  }

  private emitFrame(
    frameIndex: number,
    stepIndex: number,
    cycle: number,
    elapsedMs: number,
    reducedMotion: boolean
  ): void {
    if (this.disposed) {
      return;
    }
    this.onFrame?.(frameIndex, {
      frameIndex,
      stepIndex,
      cycle,
      elapsedMs,
      reducedMotion,
    });
  }

  private cancelTimeout(): void {
    if (this.timeoutHandle !== null) {
      const handle = this.timeoutHandle;
      this.timeoutHandle = null;
      this.scheduler.clearTimeout(handle);
    }
  }

  private cancelRaf(): void {
    if (this.rafHandle !== null) {
      const handle = this.rafHandle;
      this.rafHandle = null;
      this.scheduler.cancelAnimationFrame(handle);
    }
  }

  private cancelScheduled(): void {
    this.cancelTimeout();
    this.cancelRaf();
  }
}
