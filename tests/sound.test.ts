import { afterEach, describe, expect, it, vi } from 'vitest';
import { BilliardSoundEngine } from '../src/audio/soundEngine.js';

interface RecordedOscStart {
  startTime: number;
  stopTime: number;
  type: OscillatorType;
  freq: number;
}

class MockAudioParam {
  value = 0;
  setValueAtTime = vi.fn((val: number) => {
    this.value = val;
  });
  linearRampToValueAtTime = vi.fn((val: number) => {
    this.value = val;
  });
  exponentialRampToValueAtTime = vi.fn((val: number) => {
    this.value = val;
  });
  cancelScheduledValues = vi.fn();
  setTargetAtTime = vi.fn((val: number) => {
    this.value = val;
  });
}

class MockAudioContext {
  state: AudioContextState;
  currentTime: number;
  sampleRate = 48000;
  destination = {};

  oscStarts: RecordedOscStart[] = [];
  noiseStarts: number[] = [];
  resumeCalls = 0;
  closeCalls = 0;

  private pendingResumeResolvers: Array<() => void> = [];
  private deferResume: boolean;

  constructor(options: { initialState?: AudioContextState; currentTime?: number; deferResume?: boolean } = {}) {
    this.state = options.initialState ?? 'running';
    this.currentTime = options.currentTime ?? 1.0;
    this.deferResume = options.deferResume ?? false;
  }

  resume = vi.fn((): Promise<void> => {
    this.resumeCalls += 1;
    if (this.deferResume) {
      return new Promise<void>((resolve) => {
        this.pendingResumeResolvers.push(() => {
          this.state = 'running';
          resolve();
        });
      });
    }
    this.state = 'running';
    return Promise.resolve();
  });

  resolveResume(newCurrentTime?: number): void {
    if (newCurrentTime !== undefined) {
      this.currentTime = newCurrentTime;
    }
    const resolvers = this.pendingResumeResolvers.splice(0);
    for (const resolve of resolvers) {
      resolve();
    }
  }

  close = vi.fn((): Promise<void> => {
    this.closeCalls += 1;
    this.state = 'closed';
    return Promise.resolve();
  });

  createGain = vi.fn(() => ({
    gain: new MockAudioParam(),
    connect: vi.fn(),
    disconnect: vi.fn(),
  }));

  createDynamicsCompressor = vi.fn(() => ({
    threshold: new MockAudioParam(),
    knee: new MockAudioParam(),
    ratio: new MockAudioParam(),
    attack: new MockAudioParam(),
    release: new MockAudioParam(),
    connect: vi.fn(),
    disconnect: vi.fn(),
  }));

  createBuffer = vi.fn((channels: number, length: number, sampleRate: number) => {
    const data = new Float32Array(length);
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: () => data,
    };
  });

  createBiquadFilter = vi.fn(() => ({
    type: 'lowpass' as BiquadFilterType,
    frequency: new MockAudioParam(),
    Q: new MockAudioParam(),
    connect: vi.fn(),
    disconnect: vi.fn(),
  }));

  createOscillator = vi.fn(() => {
    const freq = new MockAudioParam();
    const record: RecordedOscStart = {
      startTime: 0,
      stopTime: 0,
      type: 'sine',
      freq: 0,
    };
    const osc = {
      type: 'sine' as OscillatorType,
      frequency: freq,
      onended: null as (() => void) | null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn((when = 0) => {
        record.startTime = when;
        record.type = osc.type;
        record.freq = freq.value;
        this.oscStarts.push(record);
      }),
      stop: vi.fn((when = 0) => {
        record.stopTime = when;
      }),
    };
    return osc;
  });

  createBufferSource = vi.fn(() => ({
    buffer: null as unknown,
    onended: null as (() => void) | null,
    connect: vi.fn(),
    disconnect: vi.fn(),
    start: vi.fn((when = 0) => {
      this.noiseStarts.push(when);
    }),
  }));
}

describe('BilliardSoundEngine (Node/SSR safety, break scheduling & suspended recovery)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('handles all ShotEvent types and lifecycle safely without browser AudioContext', () => {
    const sound = new BilliardSoundEngine();
    expect(sound.isMuted()).toBe(false);
    expect(sound.getVolume()).toBeCloseTo(0.75, 2);

    sound.setVolume(1.5);
    expect(sound.getVolume()).toBe(1);
    sound.setVolume(-0.3);
    expect(sound.getVolume()).toBe(0);
    sound.setVolume(0.6);
    expect(sound.getVolume()).toBeCloseTo(0.6, 5);

    sound.unlock();
    expect(() => {
      sound.playShotEvent({
        type: 'cue-strike',
        time: 0,
        cueBallId: 0,
        miscue: false,
        elevationDeg: 0,
        appliedTipOffset: { a: 0, b: 0 },
        initialSpeed: 4.5,
      });
      sound.playShotEvent({
        type: 'ball-ball',
        time: 0.1,
        ballA: 0,
        ballB: 1,
        impactSpeed: 3.8,
        contactPoint: { x: 0, y: 0, z: 0.028575 },
      });
      sound.playShotEvent({
        type: 'ball-cushion',
        time: 0.2,
        ballId: 1,
        cushionId: 'right',
        impactSpeed: 2.5,
        contactPoint: { x: 1.27, y: 0, z: 0.028575 },
      });
      sound.playShotEvent({
        type: 'ball-jaw',
        time: 0.3,
        ballId: 1,
        pocketId: 'top-right',
        impactSpeed: 2.0,
        contactPoint: { x: 1.2, y: 0.6, z: 0.028575 },
      });
      sound.playShotEvent({
        type: 'ball-pocket',
        time: 0.4,
        ballId: 1,
        pocketId: 'top-right',
        entrySpeed: 1.8,
      });
    }).not.toThrow();

    sound.setMuted(true);
    expect(sound.isMuted()).toBe(true);
    sound.destroy();
  });

  it('layers rapid same-frame break ball-ball events with sub-frame offsets and energy-aware bypass', () => {
    let mockCtx!: MockAudioContext;
    class StubAudioContext extends MockAudioContext {
      constructor() {
        super({ initialState: 'running', currentTime: 2.0 });
        mockCtx = this;
      }
    }
    vi.stubGlobal('window', { AudioContext: StubAudioContext });

    const sound = new BilliardSoundEngine();

    // All collisions arrive in the SAME synchronous rAF tick (ctx.currentTime remains 2.0):
    // 1. Soft graze at t=0.100 (0.3 m/s) -> plays at 2.000
    // 2. Loud main break impact 1 ms later at t=0.101 (6.2 m/s > 0.3 * 1.35) -> bypasses throttle, plays at 2.001
    // 3. Quiet secondary graze 1 ms later at t=0.102 (0.8 m/s <= 6.2 * 1.35) -> throttled!
    // 4. Subsequent break cascade collisions at t=0.106, 0.112, 0.120 -> all play with staggered offsets
    // 5. Far-ahead event at t=0.160 -> clamped to <= currentTime + 0.035 (2.035)
    const collisions: Array<{ time: number; speed: number; pair: [number, number] }> = [
      { time: 0.100, speed: 0.3, pair: [0, 1] },
      { time: 0.101, speed: 6.2, pair: [1, 2] },
      { time: 0.102, speed: 0.8, pair: [2, 3] },
      { time: 0.106, speed: 4.1, pair: [2, 4] },
      { time: 0.112, speed: 3.3, pair: [4, 8] },
      { time: 0.120, speed: 2.7, pair: [8, 12] },
      { time: 0.160, speed: 2.4, pair: [12, 15] },
    ];

    for (const c of collisions) {
      sound.playShotEvent({
        type: 'ball-ball',
        time: c.time,
        ballA: c.pair[0],
        ballB: c.pair[1],
        impactSpeed: c.speed,
        contactPoint: { x: 0.5, y: 0, z: 0.028575 },
      });
    }

    // Each ball-ball impact schedules 1 noise burst + 2 oscillators.
    // 6 of the 7 events should play (only the quiet 0.8 m/s echo at 0.102 is throttled).
    expect(mockCtx.noiseStarts).toHaveLength(6);
    expect(mockCtx.oscStarts).toHaveLength(12);

    // Scheduled start times must reflect sub-frame micro-offsets, clamped cleanly to [2.0, 2.035]
    expect(mockCtx.noiseStarts[0]).toBeCloseTo(2.000, 6);
    expect(mockCtx.noiseStarts[1]).toBeCloseTo(2.001, 6);
    expect(mockCtx.noiseStarts[2]).toBeCloseTo(2.006, 6);
    expect(mockCtx.noiseStarts[3]).toBeCloseTo(2.012, 6);
    expect(mockCtx.noiseStarts[4]).toBeCloseTo(2.020, 6);
    expect(mockCtx.noiseStarts[5]).toBeCloseTo(2.035, 6);

    for (const t of mockCtx.noiseStarts) {
      expect(t).toBeGreaterThanOrEqual(2.0);
      expect(t).toBeLessThanOrEqual(2.035 + 1e-9);
    }

    sound.destroy();
    expect(mockCtx.closeCalls).toBe(1);
  });

  it('resumes a suspended AudioContext and dispatches queued first-shot strike immediately while dropping stale events', async () => {
    let mockCtx!: MockAudioContext;
    class SuspendedAudioContext extends MockAudioContext {
      constructor() {
        super({ initialState: 'suspended', currentTime: 0.0, deferResume: true });
        mockCtx = this;
      }
    }
    vi.stubGlobal('window', { AudioContext: SuspendedAudioContext });

    let fakeNowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => fakeNowMs);

    const sound = new BilliardSoundEngine();

    // Frame-1 Space press: context is still suspended when cue-strike fires
    sound.unlock();
    sound.playShotEvent({
      type: 'cue-strike',
      time: 0,
      cueBallId: 0,
      miscue: false,
      elevationDeg: 0,
      appliedTipOffset: { a: 0, b: 0 },
      initialSpeed: 7.5,
    });

    // Not scheduled yet while suspended; resume was requested
    expect(mockCtx.resumeCalls).toBeGreaterThanOrEqual(1);
    expect(mockCtx.oscStarts).toHaveLength(0);
    expect(mockCtx.noiseStarts).toHaveLength(0);

    // 18 ms later, resume completes with fresh ctx.currentTime = 0.042
    fakeNowMs += 18;
    mockCtx.resolveResume(0.042);
    await Promise.resolve();
    await Promise.resolve();

    // Queued cue-strike must now be dispatched using fresh ctx.currentTime!
    expect(mockCtx.oscStarts).toHaveLength(1);
    expect(mockCtx.noiseStarts).toHaveLength(1);
    expect(mockCtx.oscStarts[0].startTime).toBeCloseTo(0.042, 6);
    expect(mockCtx.noiseStarts[0]).toBeCloseTo(0.042, 6);

    sound.destroy();

    // Second test: verify stale queued events (> 250 ms old) do NOT fire late
    const staleSound = new BilliardSoundEngine();
    fakeNowMs = 5000;
    staleSound.playShotEvent({
      type: 'cue-strike',
      time: 0,
      cueBallId: 0,
      miscue: false,
      elevationDeg: 0,
      appliedTipOffset: { a: 0, b: 0 },
      initialSpeed: 6.0,
    });
    expect(mockCtx.oscStarts).toHaveLength(0);

    // Resume arrives 400 ms late (> 250 ms stale cutoff)
    fakeNowMs += 400;
    mockCtx.resolveResume(0.5);
    await Promise.resolve();
    await Promise.resolve();

    expect(mockCtx.oscStarts).toHaveLength(0);
    expect(mockCtx.noiseStarts).toHaveLength(0);

    staleSound.destroy();
  });
});
