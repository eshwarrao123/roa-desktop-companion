import { describe, it, expect, vi } from 'vitest';
import {
  AnimationPlayer,
  buildPlaybackSequence,
  type AnimationCompleteInfo,
  type AnimationPlayerDefinition,
  type AnimationScheduler,
} from '../../src/renderer/src/pet/engine/AnimationPlayer';

interface ScheduledTask {
  id: number;
  fireAt: number;
  callback: () => void;
}

class FakeAnimationScheduler implements AnimationScheduler {
  public currentTimeMs = 0;
  public timeoutSetCalls = 0;
  public timeoutClearCalls = 0;
  public rafRequestCalls = 0;
  public rafCancelCalls = 0;

  private nextId = 1;
  private timeouts = new Map<number, ScheduledTask>();
  private rafs = new Map<number, (timestamp: number) => void>();

  public now(): number {
    return this.currentTimeMs;
  }

  public setTimeout(callback: () => void, delayMs: number): number {
    this.timeoutSetCalls += 1;
    const id = this.nextId++;
    this.timeouts.set(id, {
      id,
      fireAt: this.currentTimeMs + Math.max(0, delayMs),
      callback,
    });
    return id;
  }

  public clearTimeout(handle: unknown): void {
    this.timeoutClearCalls += 1;
    this.timeouts.delete(handle as number);
  }

  public requestAnimationFrame(callback: (timestamp: number) => void): number {
    this.rafRequestCalls += 1;
    const id = this.nextId++;
    this.rafs.set(id, callback);
    return id;
  }

  public cancelAnimationFrame(handle: unknown): void {
    this.rafCancelCalls += 1;
    this.rafs.delete(handle as number);
  }

  public get pendingTimeouts(): number {
    return this.timeouts.size;
  }

  public get pendingRafs(): number {
    return this.rafs.size;
  }

  /** Fires the next scheduled timeout at its exact due time (or a simulated late time). */
  public fireNextTimeout(atTimeMs?: number): boolean {
    let earliest: ScheduledTask | null = null;
    for (const task of this.timeouts.values()) {
      if (!earliest || task.fireAt < earliest.fireAt) {
        earliest = task;
      }
    }
    if (!earliest) return false;

    this.timeouts.delete(earliest.id);
    this.currentTimeMs = Math.max(this.currentTimeMs, atTimeMs ?? earliest.fireAt);
    earliest.callback();
    return true;
  }

  /** Flushes pending rAF callbacks at current time (or a simulated late timestamp). */
  public flushRafs(atTimeMs?: number): number {
    if (atTimeMs !== undefined) {
      this.currentTimeMs = Math.max(this.currentTimeMs, atTimeMs);
    }
    const entries = Array.from(this.rafs.entries());
    this.rafs.clear();
    for (const [, cb] of entries) {
      cb(this.currentTimeMs);
    }
    return entries.length;
  }

  /** Advances simulated time and runs any due timeouts and resulting rAF callbacks. */
  public advanceBy(ms: number): void {
    const target = this.currentTimeMs + ms;
    let guard = 0;
    while (guard++ < 500) {
      let earliest: ScheduledTask | null = null;
      for (const task of this.timeouts.values()) {
        if (task.fireAt <= target && (!earliest || task.fireAt < earliest.fireAt)) {
          earliest = task;
        }
      }
      if (!earliest) break;
      this.timeouts.delete(earliest.id);
      this.currentTimeMs = earliest.fireAt;
      earliest.callback();
      this.flushRafs();
    }
    this.currentTimeMs = target;
  }
}

describe('buildPlaybackSequence', () => {
  it('produces exact forward, reverse, and pingpong sequences without doubled endpoints', () => {
    expect(buildPlaybackSequence(4, 'forward')).toEqual([0, 1, 2, 3]);
    expect(buildPlaybackSequence(4, 'reverse')).toEqual([3, 2, 1, 0]);
    expect(buildPlaybackSequence(4, 'pingpong')).toEqual([0, 1, 2, 3, 2, 1]);
    expect(buildPlaybackSequence(3, 'pingpong')).toEqual([0, 1, 2, 1]);
    expect(buildPlaybackSequence(2, 'pingpong')).toEqual([0, 1]);
    expect(buildPlaybackSequence(1, 'pingpong')).toEqual([0]);
    expect(buildPlaybackSequence(0, 'forward')).toEqual([]);
  });
});

describe('AnimationPlayer — Frame Ordering & Timing', () => {
  it('emits initial frame immediately and plays forward with uniform duration', () => {
    const scheduler = new FakeAnimationScheduler();
    const frames: number[] = [];
    const player = new AnimationPlayer({
      scheduler,
      callbacks: { onFrame: (f) => frames.push(f) },
    });

    const def: AnimationPlayerDefinition = {
      frames: 4,
      frameRate: 4, // 250ms per frame
      loop: true,
      playbackDirection: 'forward',
    };

    expect(player.play(def)).toBe(true);
    expect(frames).toEqual([0]);

    scheduler.advanceBy(1250);
    expect(frames).toEqual([0, 1, 2, 3, 0, 1]);
    player.dispose();
  });

  it('plays reverse and pingpong sequences accurately', () => {
    const scheduler = new FakeAnimationScheduler();
    const reverseFrames: number[] = [];
    const player = new AnimationPlayer({
      scheduler,
      callbacks: { onFrame: (f) => reverseFrames.push(f) },
    });

    player.play({
      frames: 4,
      frameRate: 10, // 100ms
      loop: true,
      playbackDirection: 'reverse',
    });
    scheduler.advanceBy(500);
    expect(reverseFrames).toEqual([3, 2, 1, 0, 3, 2]);

    const pingFrames: number[] = [];
    player.setCallbacks({ onFrame: (f) => pingFrames.push(f) });
    player.play({
      frames: 4,
      frameRate: 10,
      loop: true,
      playbackDirection: 'pingpong',
    });
    scheduler.advanceBy(800);
    expect(pingFrames).toEqual([0, 1, 2, 3, 2, 1, 0, 1, 2]);
    player.dispose();
  });

  it('supports idle breathing and blink variable frame durations and assigns durations to frame index in reverse/pingpong', () => {
    const scheduler = new FakeAnimationScheduler();
    const events: Array<{ frame: number; at: number }> = [];
    const player = new AnimationPlayer({
      scheduler,
      callbacks: { onFrame: (frame, info) => events.push({ frame, at: info.elapsedMs }) },
    });

    const idleDurations = [550, 500, 550, 500, 550, 75, 110, 75];
    player.play({
      frames: 8,
      frameRate: 4,
      frameDurationsMs: idleDurations,
      loop: true,
      playbackDirection: 'forward',
      reducedMotionFrame: 0,
    });

    scheduler.advanceBy(2910);
    expect(events).toEqual([
      { frame: 0, at: 0 },
      { frame: 1, at: 550 },
      { frame: 2, at: 1050 },
      { frame: 3, at: 1600 },
      { frame: 4, at: 2100 },
      { frame: 5, at: 2650 },
      { frame: 6, at: 2725 },
      { frame: 7, at: 2835 },
      { frame: 0, at: 2910 },
    ]);

    // Reverse with variable durations: frame 2 (300ms) -> frame 1 (200ms) -> frame 0 (100ms)
    const revEvents: Array<{ frame: number; at: number }> = [];
    player.setCallbacks({ onFrame: (f, info) => revEvents.push({ frame: f, at: info.elapsedMs }) });
    player.play({
      frames: 3,
      frameRate: 4,
      frameDurationsMs: [100, 200, 300],
      loop: false,
      playbackDirection: 'reverse',
    });
    scheduler.advanceBy(600);
    expect(revEvents).toEqual([
      { frame: 2, at: 0 },
      { frame: 1, at: 300 },
      { frame: 0, at: 500 },
    ]);
    player.dispose();
  });

  it('skips obsolete frames and stays drift-free after delayed timeout and late rAF wakeups', () => {
    const scheduler = new FakeAnimationScheduler();
    const frames: number[] = [];
    const player = new AnimationPlayer({
      scheduler,
      callbacks: { onFrame: (f) => frames.push(f) },
    });

    player.play({
      frames: 8,
      frameRate: 4,
      frameDurationsMs: [550, 500, 550, 500, 550, 75, 110, 75],
      loop: true,
    });
    expect(frames).toEqual([0]);

    // Simulate OS scheduling delay waking timeout at 2700ms (inside frame 5: 2650..2725)
    scheduler.fireNextTimeout(2700);
    expect(scheduler.pendingRafs).toBe(1);

    // Simulate rAF firing late at 2740ms (now inside frame 6: 2725..2835)
    scheduler.flushRafs(2740);
    expect(frames).toEqual([0, 6]);
    expect(player.getStatus().currentFrame).toBe(6);

    // Next timeout should fire at exactly 2835ms (remaining 95ms)
    scheduler.fireNextTimeout();
    expect(scheduler.currentTimeMs).toBe(2835);
    scheduler.flushRafs();
    expect(frames).toEqual([0, 6, 7]);
    player.dispose();
  });
});

describe('AnimationPlayer — One-Shot, Repeat Count & Completion', () => {
  it('completes one-shot once with holdLastFrame: true (default)', () => {
    const scheduler = new FakeAnimationScheduler();
    const frames: number[] = [];
    const completions: AnimationCompleteInfo[] = [];

    const player = new AnimationPlayer({
      scheduler,
      callbacks: {
        onFrame: (f) => frames.push(f),
        onComplete: (info) => completions.push(info),
      },
    });

    player.play({
      frames: 4,
      frameRate: 10, // 100ms
      loop: false,
      nextState: 'idle',
    });

    scheduler.advanceBy(1000);
    expect(frames).toEqual([0, 1, 2, 3]);
    expect(completions).toHaveLength(1);
    expect(completions[0]).toMatchObject({
      finalFrameIndex: 3,
      nextState: 'idle',
      holdLastFrame: true,
      cyclesCompleted: 1,
    });
    expect(player.getStatus().status).toBe('completed');
    expect(player.getStatus().currentFrame).toBe(3);
    expect(scheduler.pendingTimeouts).toBe(0);
    expect(scheduler.pendingRafs).toBe(0);
    player.dispose();
  });

  it('supports repeatCount and holdLastFrame: false without continuing to schedule', () => {
    const scheduler = new FakeAnimationScheduler();
    const frames: number[] = [];
    const onComplete = vi.fn();

    const player = new AnimationPlayer({
      scheduler,
      callbacks: {
        onFrame: (f) => frames.push(f),
        onComplete,
      },
    });

    player.play({
      frames: 3,
      frameRate: 10, // 100ms
      loop: false,
      repeatCount: 2,
      holdLastFrame: false,
    });

    scheduler.advanceBy(1000);
    expect(frames).toEqual([0, 1, 2, 0, 1, 2, 0]);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        finalFrameIndex: 0,
        holdLastFrame: false,
        cyclesCompleted: 2,
      })
    );
    expect(scheduler.pendingTimeouts).toBe(0);
    expect(scheduler.pendingRafs).toBe(0);
    player.dispose();
  });
});

describe('AnimationPlayer — Low-CPU Scheduling, Pause/Resume & Reduced Motion', () => {
  it('never runs a 60 Hz rAF loop (4 FPS wakes only ~4 times/sec; early timeout skips rAF)', () => {
    const scheduler = new FakeAnimationScheduler();
    const player = new AnimationPlayer({ scheduler });

    player.play({ frames: 4, frameRate: 4, loop: true });
    scheduler.advanceBy(1000);

    // 4 transitions in 1 second (250, 500, 750, 1000ms)
    expect(scheduler.rafRequestCalls).toBe(4);

    // Simulate an early wakeup 5ms before next boundary -> must NOT request rAF
    const rafsBefore = scheduler.rafRequestCalls;
    scheduler.fireNextTimeout(1100);
    expect(scheduler.rafRequestCalls).toBe(rafsBefore);
    expect(scheduler.pendingTimeouts).toBe(1);

    // Single-frame loop schedules zero timers and zero rAF
    player.play({ frames: 1, frameRate: 4, loop: true });
    expect(scheduler.pendingTimeouts).toBe(0);
    expect(scheduler.pendingRafs).toBe(0);
    player.dispose();
  });

  it('pauses cleanly with zero active timers and resumes without a timeline jump', () => {
    const scheduler = new FakeAnimationScheduler();
    const frames: number[] = [];
    const player = new AnimationPlayer({
      scheduler,
      callbacks: { onFrame: (f) => frames.push(f) },
    });

    player.play({ frames: 4, frameRate: 2, loop: true }); // 500ms per frame
    scheduler.currentTimeMs = 200;
    player.pause();

    expect(player.getStatus().status).toBe('paused');
    expect(scheduler.pendingTimeouts).toBe(0);
    expect(scheduler.pendingRafs).toBe(0);

    // Wait 10 seconds while paused
    scheduler.currentTimeMs = 10200;
    expect(player.resume()).toBe(true);
    expect(frames).toEqual([0]);

    // Only 300ms remaining until frame 1
    scheduler.advanceBy(299);
    expect(frames).toEqual([0]);
    scheduler.advanceBy(1);
    expect(frames).toEqual([0, 1]);
    player.dispose();
  });

  it('supports stop, mid-play interruption, and dynamic reduced motion toggling', () => {
    const scheduler = new FakeAnimationScheduler();
    const frames: Array<{ f: number; reduced: boolean }> = [];
    const player = new AnimationPlayer({
      scheduler,
      callbacks: { onFrame: (f, info) => frames.push({ f, reduced: info.reducedMotion }) },
    });

    const walkDef: AnimationPlayerDefinition = {
      frames: 4,
      frameRate: 4, // 250ms
      loop: true,
      reducedMotionFrame: 2,
    };

    player.play(walkDef);
    scheduler.currentTimeMs = 100;

    // Enable reduced motion mid-play -> cancels timers and emits frame 2 once
    player.setReducedMotion(true);
    expect(scheduler.pendingTimeouts).toBe(0);
    expect(scheduler.pendingRafs).toBe(0);
    expect(frames.at(-1)).toEqual({ f: 2, reduced: true });

    // Time passes with zero wakeups
    scheduler.advanceBy(5000);
    expect(frames).toHaveLength(2);

    // Disable reduced motion -> resumes from elapsed 100ms (150ms left to frame 1)
    player.setReducedMotion(false);
    expect(frames.at(-1)).toEqual({ f: 0, reduced: false });
    scheduler.advanceBy(150);
    expect(frames.at(-1)).toEqual({ f: 1, reduced: false });

    // Mid-play interruption resets cleanly
    player.play({ frames: 2, frameRate: 10, loop: true });
    expect(player.getStatus().currentFrame).toBe(0);

    // Stop cancels timers
    player.stop();
    expect(player.getStatus().status).toBe('stopped');
    expect(scheduler.pendingTimeouts).toBe(0);
    expect(scheduler.pendingRafs).toBe(0);
    player.dispose();
  });

  it('clamps out-of-range reducedMotionFrame and handles invalid definitions safely', () => {
    const scheduler = new FakeAnimationScheduler();
    const frames: number[] = [];
    const player = new AnimationPlayer({
      scheduler,
      reducedMotion: true,
      callbacks: { onFrame: (f) => frames.push(f) },
    });

    expect(
      player.play({ frames: 3, frameRate: 4, loop: true, reducedMotionFrame: 99 })
    ).toBe(true);
    expect(frames).toEqual([0]);

    expect(player.play({ frames: 0, frameRate: 4, loop: true })).toBe(false);
    expect(player.getStatus().status).toBe('stopped');
    expect(player.play({ frames: 4, frameRate: 0, loop: true })).toBe(false);
    player.dispose();
  });

  it('disposes idempotently, cancels all timers/rAF, and prevents future callbacks', () => {
    const scheduler = new FakeAnimationScheduler();
    const onFrame = vi.fn();
    const onComplete = vi.fn();
    const player = new AnimationPlayer({
      scheduler,
      callbacks: { onFrame, onComplete },
    });

    player.play({ frames: 4, frameRate: 10, loop: false });
    scheduler.fireNextTimeout(); // leaves pending rAF
    expect(scheduler.pendingRafs).toBe(1);

    const callsBeforeDispose = onFrame.mock.calls.length;
    player.dispose();
    player.dispose(); // idempotent

    expect(player.getStatus().disposed).toBe(true);
    expect(player.getStatus().status).toBe('disposed');
    expect(scheduler.pendingTimeouts).toBe(0);
    expect(scheduler.pendingRafs).toBe(0);

    expect(player.play({ frames: 4, frameRate: 10, loop: true })).toBe(false);
    expect(player.resume()).toBe(false);
    scheduler.advanceBy(2000);
    expect(onFrame).toHaveBeenCalledTimes(callsBeforeDispose);
    expect(onComplete).not.toHaveBeenCalled();
  });
});
