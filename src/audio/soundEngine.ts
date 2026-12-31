import type { ShotEvent } from '../physics/types.js';

type AudioContextCtor = typeof AudioContext;

interface GlobalWithWebkitAudio {
  AudioContext?: AudioContextCtor;
  webkitAudioContext?: AudioContextCtor;
}

type ThrottleCategory = 'ball-ball' | 'rail';

interface ThrottleTracker {
  lastSimTime: number;
  lastScheduleTime: number;
  lastImpactSpeed: number;
}

interface ActiveVoiceEntry {
  endTime: number;
  impactSpeed: number;
}

interface QueuedSuspendedEvent {
  event: ShotEvent;
  queuedAtMs: number;
}

interface ToneOptions {
  startTime: number;
  type: OscillatorType;
  startFreq: number;
  endFreq?: number;
  pitchDuration?: number;
  peakGain: number;
  attack: number;
  decay: number;
}

interface NoiseBurstOptions {
  startTime: number;
  filterType: BiquadFilterType;
  frequency: number;
  q?: number;
  peakGain: number;
  attack: number;
  decay: number;
}

const DEFAULT_VOLUME = 0.75;
const NOISE_BUFFER_DURATION_SEC = 0.25;
const MIN_GAIN = 0.0001;

const MAX_SUBFRAME_OFFSET_SEC = 0.035;
const MAX_ANCHOR_AUDIO_GAP_SEC = 0.05;
const MAX_ANCHOR_SIM_JUMP_SEC = 0.25;

const THROTTLE_WINDOW_SIM_SEC: Record<ThrottleCategory, number> = {
  'ball-ball': 0.004,
  rail: 0.008,
};
const LOUD_BYPASS_RATIO = 1.35;
const LOUD_BYPASS_FLOOR_SPEED = 0.05;

const MAX_SOFT_ACTIVE_VOICES = 14;
const MAX_HARD_ACTIVE_VOICES = 20;
const VOICE_DURATION_SEC: Record<ThrottleCategory, number> = {
  'ball-ball': 0.018,
  rail: 0.070,
};

const MAX_SUSPENDED_EVENT_AGE_MS = 250;
const MAX_SUSPENDED_QUEUE_LENGTH = 12;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function sanitizeNonNegative(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return value;
}

function randomPitchFactor(spread: number): number {
  return 1 + (Math.random() * 2 - 1) * spread;
}

function getMonotonicMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function createInitialThrottleState(): Record<ThrottleCategory, ThrottleTracker> {
  return {
    'ball-ball': {
      lastSimTime: -Infinity,
      lastScheduleTime: -Infinity,
      lastImpactSpeed: 0,
    },
    rail: {
      lastSimTime: -Infinity,
      lastScheduleTime: -Infinity,
      lastImpactSpeed: 0,
    },
  };
}

function getAudioContextConstructor(): AudioContextCtor | null {
  const scope =
    typeof window !== 'undefined'
      ? (window as unknown as GlobalWithWebkitAudio)
      : (globalThis as unknown as GlobalWithWebkitAudio);
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/**
 * Zero-asset procedural Web Audio synthesizer for billiard acoustics.
 * Safe in SSR / headless Node environments where `window` or `AudioContext` is absent.
 */
export class BilliardSoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private muted = false;
  private volume = DEFAULT_VOLUME;

  private frameAnchorAudioTime = -Infinity;
  private frameAnchorSimTime = -Infinity;
  private lastTriggerState: Record<ThrottleCategory, ThrottleTracker> =
    createInitialThrottleState();
  private activeVoiceEnds: ActiveVoiceEntry[] = [];
  private pendingSuspendedEvents: QueuedSuspendedEvent[] = [];

  /**
   * Creates or resumes the underlying Web Audio context on a user gesture.
   */
  public unlock(): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }
    if (ctx.state === 'suspended') {
      this.resumeContext(ctx);
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.syncMasterGain();
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setVolume(volume: number): void {
    if (!Number.isFinite(volume)) {
      return;
    }
    this.volume = clamp(volume, 0, 1);
    this.syncMasterGain();
  }

  public getVolume(): number {
    return this.volume;
  }

  /**
   * Triggers a velocity-scaled procedural sound for a physics `ShotEvent`.
   */
  public playShotEvent(event: ShotEvent): void {
    if (this.muted || this.volume <= 0) {
      return;
    }

    const ctx = this.ensureContext();
    const dest = this.masterGain;
    if (!ctx || !dest) {
      return;
    }

    if (ctx.state === 'suspended') {
      this.enqueueSuspendedEvent(event);
      this.resumeContext(ctx);
      return;
    }

    this.dispatchShotEvent(ctx, dest, event);
  }

  /**
   * Disconnects audio nodes and closes the Web Audio context cleanly.
   */
  public destroy(): void {
    const ctx = this.ctx;
    const masterGain = this.masterGain;
    const compressor = this.compressor;

    this.ctx = null;
    this.masterGain = null;
    this.compressor = null;
    this.noiseBuffer = null;
    this.frameAnchorAudioTime = -Infinity;
    this.frameAnchorSimTime = -Infinity;
    this.lastTriggerState = createInitialThrottleState();
    this.activeVoiceEnds = [];
    this.pendingSuspendedEvents = [];

    try {
      masterGain?.disconnect();
    } catch {
      // Ignore already-disconnected nodes.
    }
    try {
      compressor?.disconnect();
    } catch {
      // Ignore already-disconnected nodes.
    }

    if (ctx && ctx.state !== 'closed') {
      try {
        const closePromise = ctx.close();
        if (closePromise && typeof closePromise.catch === 'function') {
          void closePromise.catch(() => {
            // Ignore close errors in restricted environments.
          });
        }
      } catch {
        // Ignore close errors in restricted environments.
      }
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx && this.ctx.state !== 'closed') {
      return this.ctx;
    }

    const AudioCtx = getAudioContextConstructor();
    if (!AudioCtx) {
      return null;
    }

    try {
      const ctx = new AudioCtx();
      const masterGain = ctx.createGain();
      const compressor = ctx.createDynamicsCompressor();

      // Gentle master limiter so dense 15-ball break impacts remain punchy and clip-free.
      compressor.threshold.value = -10;
      compressor.knee.value = 6;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.002;
      compressor.release.value = 0.08;

      masterGain.gain.value = this.muted ? 0 : this.volume;

      masterGain.connect(compressor);
      compressor.connect(ctx.destination);

      this.ctx = ctx;
      this.masterGain = masterGain;
      this.compressor = compressor;
      this.noiseBuffer = this.createWhiteNoiseBuffer(ctx);
      this.frameAnchorAudioTime = -Infinity;
      this.frameAnchorSimTime = -Infinity;
      this.lastTriggerState = createInitialThrottleState();
      this.activeVoiceEnds = [];
      this.pendingSuspendedEvents = [];

      return ctx;
    } catch {
      this.ctx = null;
      this.masterGain = null;
      this.compressor = null;
      this.noiseBuffer = null;
      return null;
    }
  }

  private createWhiteNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const frameCount = Math.max(1, Math.floor(ctx.sampleRate * NOISE_BUFFER_DURATION_SEC));
    const buffer = ctx.createBuffer(1, frameCount, ctx.sampleRate);
    const channelData = buffer.getChannelData(0);
    for (let i = 0; i < frameCount; i += 1) {
      channelData[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private syncMasterGain(): void {
    if (!this.ctx || !this.masterGain) {
      return;
    }
    const target = this.muted ? 0 : this.volume;
    if (this.ctx.state === 'running') {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(target, now, 0.008);
    } else {
      this.masterGain.gain.value = target;
    }
  }

  private resumeContext(ctx: AudioContext): void {
    try {
      const promise = ctx.resume();
      if (promise && typeof promise.then === 'function') {
        void promise
          .then(() => {
            this.flushSuspendedEvents(ctx);
          })
          .catch(() => {
            // Ignore autoplay rejection; prune stale queued events so they never fire late.
            this.pruneStaleSuspendedEvents();
          });
      } else {
        this.flushSuspendedEvents(ctx);
      }
    } catch {
      this.pruneStaleSuspendedEvents();
    }
  }

  private enqueueSuspendedEvent(event: ShotEvent): void {
    const nowMs = getMonotonicMs();
    this.pruneStaleSuspendedEvents(nowMs);

    if (this.pendingSuspendedEvents.length >= MAX_SUSPENDED_QUEUE_LENGTH) {
      const isHighPriority = event.type === 'cue-strike' || event.type === 'ball-pocket';
      if (!isHighPriority) {
        return;
      }
      // Evict oldest non-strike event to preserve the first-shot cue-strike / pocket sound
      const dropIdx = this.pendingSuspendedEvents.findIndex(
        (item) => item.event.type !== 'cue-strike'
      );
      if (dropIdx >= 0) {
        this.pendingSuspendedEvents.splice(dropIdx, 1);
      } else {
        this.pendingSuspendedEvents.shift();
      }
    }

    this.pendingSuspendedEvents.push({ event, queuedAtMs: nowMs });
  }

  private pruneStaleSuspendedEvents(nowMs: number = getMonotonicMs()): void {
    if (this.pendingSuspendedEvents.length === 0) {
      return;
    }
    this.pendingSuspendedEvents = this.pendingSuspendedEvents.filter(
      (item) => nowMs - item.queuedAtMs <= MAX_SUSPENDED_EVENT_AGE_MS
    );
  }

  private flushSuspendedEvents(ctx: AudioContext): void {
    if (
      this.ctx !== ctx ||
      this.masterGain === null ||
      ctx.state !== 'running' ||
      this.pendingSuspendedEvents.length === 0
    ) {
      return;
    }

    const queued = this.pendingSuspendedEvents;
    this.pendingSuspendedEvents = [];

    if (this.muted || this.volume <= 0) {
      return;
    }

    const nowMs = getMonotonicMs();
    for (let i = 0; i < queued.length; i += 1) {
      const item = queued[i];
      if (nowMs - item.queuedAtMs > MAX_SUSPENDED_EVENT_AGE_MS) {
        continue;
      }
      this.dispatchShotEvent(ctx, this.masterGain, item.event);
    }
  }

  private computeScheduledTime(
    now: number,
    simTime: number,
    forceReanchor: boolean
  ): number {
    const audioGap = now - this.frameAnchorAudioTime;
    const simDelta = simTime - this.frameAnchorSimTime;

    if (
      forceReanchor ||
      !Number.isFinite(this.frameAnchorAudioTime) ||
      !Number.isFinite(this.frameAnchorSimTime) ||
      simDelta < -1e-9 ||
      audioGap > MAX_ANCHOR_AUDIO_GAP_SEC ||
      simDelta > MAX_ANCHOR_SIM_JUMP_SEC
    ) {
      this.frameAnchorAudioTime = now;
      this.frameAnchorSimTime = simTime;
      return now;
    }

    const projectedOffset = simDelta - Math.max(0, audioGap);
    if (projectedOffset < 0) {
      this.frameAnchorAudioTime = now;
      this.frameAnchorSimTime = simTime;
      return now;
    }

    return now + clamp(projectedOffset, 0, MAX_SUBFRAME_OFFSET_SEC);
  }

  private shouldThrottle(
    category: ThrottleCategory,
    simTime: number,
    scheduleTime: number,
    impactSpeed: number
  ): boolean {
    const tracker = this.lastTriggerState[category];
    const speed = sanitizeNonNegative(impactSpeed);
    const minSpacing = THROTTLE_WINDOW_SIM_SEC[category];
    const dtSim = simTime - tracker.lastSimTime;
    const dtSchedule = scheduleTime - tracker.lastScheduleTime;

    // Fresh timeline (first event or simulation clock reset)
    if (!Number.isFinite(tracker.lastSimTime) || dtSim < -1e-9) {
      tracker.lastSimTime = simTime;
      tracker.lastScheduleTime = scheduleTime;
      tracker.lastImpactSpeed = speed;
      return false;
    }

    const elapsed = Math.max(dtSim, dtSchedule);
    if (elapsed < minSpacing) {
      // Energy-aware bypass: a significantly louder impact never gets silenced by a soft graze
      const bypassThreshold =
        Math.max(tracker.lastImpactSpeed, LOUD_BYPASS_FLOOR_SPEED) * LOUD_BYPASS_RATIO;
      if (speed <= bypassThreshold) {
        return true;
      }
    }

    tracker.lastSimTime = simTime;
    tracker.lastScheduleTime = scheduleTime;
    tracker.lastImpactSpeed = speed;
    return false;
  }

  private tryAllocateCollisionVoice(
    category: ThrottleCategory,
    now: number,
    scheduleTime: number,
    impactSpeed: number
  ): boolean {
    const pruneCutoff = Math.max(now, scheduleTime);
    if (this.activeVoiceEnds.length > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.activeVoiceEnds.length; i += 1) {
        if (this.activeVoiceEnds[i].endTime > pruneCutoff) {
          this.activeVoiceEnds[writeIdx++] = this.activeVoiceEnds[i];
        }
      }
      this.activeVoiceEnds.length = writeIdx;
    }

    const speed = sanitizeNonNegative(impactSpeed);
    const endTime = scheduleTime + VOICE_DURATION_SEC[category];

    if (this.activeVoiceEnds.length >= MAX_HARD_ACTIVE_VOICES) {
      return false;
    }

    if (this.activeVoiceEnds.length >= MAX_SOFT_ACTIVE_VOICES) {
      let minIdx = 0;
      for (let i = 1; i < this.activeVoiceEnds.length; i += 1) {
        if (this.activeVoiceEnds[i].impactSpeed < this.activeVoiceEnds[minIdx].impactSpeed) {
          minIdx = i;
        }
      }
      if (speed <= this.activeVoiceEnds[minIdx].impactSpeed * LOUD_BYPASS_RATIO) {
        return false;
      }
      this.activeVoiceEnds[minIdx] = { endTime, impactSpeed: speed };
      return true;
    }

    this.activeVoiceEnds.push({ endTime, impactSpeed: speed });
    return true;
  }

  private dispatchShotEvent(
    ctx: AudioContext,
    dest: AudioNode,
    event: ShotEvent
  ): void {
    const now = ctx.currentTime;
    const simTime = sanitizeNonNegative(event.time);

    switch (event.type) {
      case 'cue-strike': {
        const startTime = this.computeScheduledTime(now, simTime, true);
        this.lastTriggerState = createInitialThrottleState();
        this.playCueStrike(ctx, dest, startTime, event.initialSpeed, event.miscue);
        break;
      }
      case 'ball-ball': {
        const startTime = this.computeScheduledTime(now, simTime, false);
        if (this.shouldThrottle('ball-ball', simTime, startTime, event.impactSpeed)) {
          return;
        }
        if (!this.tryAllocateCollisionVoice('ball-ball', now, startTime, event.impactSpeed)) {
          return;
        }
        this.playBallBall(ctx, dest, startTime, event.impactSpeed);
        break;
      }
      case 'ball-cushion': {
        const startTime = this.computeScheduledTime(now, simTime, false);
        if (this.shouldThrottle('rail', simTime, startTime, event.impactSpeed)) {
          return;
        }
        if (!this.tryAllocateCollisionVoice('rail', now, startTime, event.impactSpeed)) {
          return;
        }
        this.playBallCushion(ctx, dest, startTime, event.impactSpeed, false);
        break;
      }
      case 'ball-jaw': {
        const startTime = this.computeScheduledTime(now, simTime, false);
        if (this.shouldThrottle('rail', simTime, startTime, event.impactSpeed)) {
          return;
        }
        if (!this.tryAllocateCollisionVoice('rail', now, startTime, event.impactSpeed)) {
          return;
        }
        this.playBallCushion(ctx, dest, startTime, event.impactSpeed, true);
        break;
      }
      case 'ball-pocket': {
        const startTime = this.computeScheduledTime(now, simTime, false);
        this.playBallPocket(ctx, dest, startTime, event.entrySpeed);
        break;
      }
      default: {
        const exhaustiveCheck: never = event;
        void exhaustiveCheck;
        break;
      }
    }
  }

  private playCueStrike(
    ctx: AudioContext,
    dest: AudioNode,
    now: number,
    initialSpeed: number,
    miscue: boolean,
  ): void {
    const intensity = clamp(sanitizeNonNegative(initialSpeed) / 9.5, 0.12, 1.0);
    const jitter = randomPitchFactor(0.025);

    if (miscue) {
      const miscueLevel = clamp(0.28 + 0.72 * intensity, 0.28, 1.0);
      // Sharp high-frequency chalk scrape/click (3.8 kHz bandpass noise, 35 ms)
      this.scheduleNoiseBurst(ctx, dest, {
        startTime: now,
        filterType: 'bandpass',
        frequency: 3800 * jitter,
        q: 3.0,
        peakGain: 0.56 * miscueLevel,
        attack: 0.0012,
        decay: 0.035,
      });
      // Glancing ferrule/tip metallic ping (1.9 kHz)
      this.scheduleTone(ctx, dest, {
        startTime: now,
        type: 'triangle',
        startFreq: 1900 * jitter,
        endFreq: 1820 * jitter,
        pitchDuration: 0.028,
        peakGain: 0.28 * miscueLevel,
        attack: 0.0008,
        decay: 0.030,
      });
      return;
    }

    // Crisp chalked leather tip thump (280 Hz -> 95 Hz over 45 ms)
    this.scheduleTone(ctx, dest, {
      startTime: now,
      type: 'sine',
      startFreq: 280 * jitter,
      endFreq: 95 * jitter,
      pitchDuration: 0.045,
      peakGain: 0.62 * intensity,
      attack: 0.0015,
      decay: 0.045,
    });

    // Subtle dry maple shaft transient (1.6 kHz bandpass noise, 14 ms)
    this.scheduleNoiseBurst(ctx, dest, {
      startTime: now,
      filterType: 'bandpass',
      frequency: 1600 * (0.94 + 0.12 * intensity) * jitter,
      q: 2.2,
      peakGain: 0.36 * Math.pow(intensity, 1.1),
      attack: 0.001,
      decay: 0.014,
    });
  }

  private playBallBall(
    ctx: AudioContext,
    dest: AudioNode,
    now: number,
    impactSpeed: number,
  ): void {
    const intensity = clamp(sanitizeNonNegative(impactSpeed) / 7.5, 0.06, 1.0);
    const pitchJitter = randomPitchFactor(0.03);

    // Primary phenolic resin eigenmode (~2550 Hz, 14 ms decay)
    this.scheduleTone(ctx, dest, {
      startTime: now,
      type: 'sine',
      startFreq: 2550 * pitchJitter,
      peakGain: 0.50 * Math.pow(intensity, 0.92),
      attack: 0.0006,
      decay: 0.014,
    });

    // Upper harmonic brightness (~4900 Hz, 9 ms decay), brighter on hard breaks
    this.scheduleTone(ctx, dest, {
      startTime: now,
      type: 'triangle',
      startFreq: 4900 * pitchJitter,
      peakGain: 0.28 * Math.pow(intensity, 1.45),
      attack: 0.0005,
      decay: 0.009,
    });

    // Crisp 3.5 ms high-passed broadband impact click (3200 Hz)
    this.scheduleNoiseBurst(ctx, dest, {
      startTime: now,
      filterType: 'highpass',
      frequency: 3200,
      q: 0.7,
      peakGain: 0.52 * Math.pow(intensity, 1.35),
      attack: 0.0004,
      decay: 0.0035,
    });
  }

  private playBallCushion(
    ctx: AudioContext,
    dest: AudioNode,
    now: number,
    impactSpeed: number,
    isJaw: boolean,
  ): void {
    const intensity = clamp(sanitizeNonNegative(impactSpeed) / 7.0, 0.08, 1.0);
    const jitter = randomPitchFactor(0.03);

    // Warm damped rubber/steel-rail thump (165 Hz -> 68 Hz over 65 ms)
    this.scheduleTone(ctx, dest, {
      startTime: now,
      type: 'sine',
      startFreq: 165 * jitter,
      endFreq: 68 * jitter,
      pitchDuration: 0.065,
      peakGain: 0.58 * intensity,
      attack: 0.002,
      decay: 0.065,
    });

    // Low-passed (420 Hz) short rail thud noise (40 ms)
    this.scheduleNoiseBurst(ctx, dest, {
      startTime: now,
      filterType: 'lowpass',
      frequency: 420 * (0.92 + 0.14 * intensity),
      q: 0.9,
      peakGain: 0.42 * intensity,
      attack: 0.002,
      decay: 0.040,
    });

    // Pocket-jaw woody/slate knuckle knock (680 Hz, 22 ms)
    if (isJaw) {
      this.scheduleTone(ctx, dest, {
        startTime: now,
        type: 'triangle',
        startFreq: 680 * jitter,
        endFreq: 540 * jitter,
        pitchDuration: 0.022,
        peakGain: 0.24 * Math.pow(intensity, 1.05),
        attack: 0.001,
        decay: 0.022,
      });
    }
  }

  private playBallPocket(
    ctx: AudioContext,
    dest: AudioNode,
    now: number,
    entrySpeed: number,
  ): void {
    const speed = sanitizeNonNegative(entrySpeed);
    const intensity = clamp(speed / 4.2, 0.32, 1.0);
    // Power-pot boost kicks in smoothly above ~1.8 m/s for that crisp tournament "啪-咚哒!" slam
    const powerFactor = clamp((speed - 1.4) / 2.6, 0, 1);
    const jitter = randomPitchFactor(0.03);

    // Stage 0 (t = 0ms): Crisp leather pocket-back slam / lip contact
    // Weighty low-mid pocket cavity boom (165 Hz -> 52 Hz)
    this.scheduleTone(ctx, dest, {
      startTime: now,
      type: 'sine',
      startFreq: (150 + 35 * powerFactor) * jitter,
      endFreq: 52 * jitter,
      pitchDuration: 0.055,
      peakGain: (0.44 + 0.34 * powerFactor) * intensity,
      attack: 0.0012,
      decay: 0.062,
    });
    // Taut leather/pocket-liner slap ("啪!" — super satisfying on firm & power pots)
    this.scheduleNoiseBurst(ctx, dest, {
      startTime: now,
      filterType: 'bandpass',
      frequency: (920 + 480 * powerFactor) * jitter,
      q: 1.5,
      peakGain: (0.28 + 0.42 * powerFactor) * intensity,
      attack: 0.0008,
      decay: 0.022 + 0.012 * powerFactor,
    });
    if (powerFactor > 0.15) {
      // High-energy pocket-back rubber/leather snap transient
      this.scheduleNoiseBurst(ctx, dest, {
        startTime: now + 0.002,
        filterType: 'bandpass',
        frequency: 2450 * jitter,
        q: 1.8,
        peakGain: 0.34 * powerFactor * intensity,
        attack: 0.0006,
        decay: 0.011,
      });
    }

    // Stage 1 (+42..54 ms): Heavy drop into leather cup / ball return tray ("咚哒！")
    const dropTime = now + (0.054 - 0.014 * powerFactor);
    this.scheduleTone(ctx, dest, {
      startTime: dropTime,
      type: 'sine',
      startFreq: (122 + 18 * powerFactor) * jitter,
      endFreq: 50 * jitter,
      pitchDuration: 0.068,
      peakGain: (0.48 + 0.24 * powerFactor) * intensity,
      attack: 0.002,
      decay: 0.072,
    });
    // Hollow wooden/leather pocket body knock
    this.scheduleTone(ctx, dest, {
      startTime: dropTime,
      type: 'triangle',
      startFreq: 390 * jitter,
      endFreq: 210 * jitter,
      pitchDuration: 0.026,
      peakGain: (0.18 + 0.16 * powerFactor) * intensity,
      attack: 0.0012,
      decay: 0.028,
    });
    this.scheduleNoiseBurst(ctx, dest, {
      startTime: dropTime,
      filterType: 'lowpass',
      frequency: 520 + 240 * powerFactor,
      q: 0.9,
      peakGain: (0.22 + 0.16 * powerFactor) * intensity,
      attack: 0.0018,
      decay: 0.032,
    });

    // Iconic tournament ball-in-tray phenolic clack-rattle (slightly delayed after hitting cup)
    const trayClackTime = dropTime + 0.016;
    const clackJitter = randomPitchFactor(0.04);
    this.scheduleTone(ctx, dest, {
      startTime: trayClackTime,
      type: 'sine',
      startFreq: 2180 * clackJitter,
      peakGain: (0.14 + 0.22 * powerFactor) * intensity,
      attack: 0.0005,
      decay: 0.011,
    });
    this.scheduleTone(ctx, dest, {
      startTime: trayClackTime,
      type: 'triangle',
      startFreq: 4100 * clackJitter,
      peakGain: (0.07 + 0.14 * powerFactor) * intensity,
      attack: 0.0004,
      decay: 0.007,
    });

    // Stage 2 (+102..118 ms): Second bounce settle inside pocket channel
    const settle1Time = dropTime + (0.064 - 0.008 * powerFactor);
    const settleJitter = jitter * 0.95;
    this.scheduleTone(ctx, dest, {
      startTime: settle1Time,
      type: 'sine',
      startFreq: 112 * settleJitter,
      endFreq: 56 * settleJitter,
      pitchDuration: 0.056,
      peakGain: (0.28 + 0.10 * powerFactor) * intensity,
      attack: 0.0025,
      decay: 0.062,
    });
    this.scheduleNoiseBurst(ctx, dest, {
      startTime: settle1Time,
      filterType: 'lowpass',
      frequency: 420,
      q: 0.85,
      peakGain: 0.14 * intensity,
      attack: 0.002,
      decay: 0.026,
    });

    // Stage 3 (+162..182 ms): Final subtle settling click on firm/power shots
    if (intensity > 0.45) {
      const settle2Time = settle1Time + 0.058;
      this.scheduleTone(ctx, dest, {
        startTime: settle2Time,
        type: 'sine',
        startFreq: 98 * settleJitter,
        endFreq: 60 * settleJitter,
        pitchDuration: 0.044,
        peakGain: 0.16 * intensity,
        attack: 0.003,
        decay: 0.048,
      });
      this.scheduleTone(ctx, dest, {
        startTime: settle2Time + 0.006,
        type: 'sine',
        startFreq: 2050 * clackJitter,
        peakGain: 0.08 * powerFactor * intensity,
        attack: 0.0006,
        decay: 0.008,
      });
    }
  }

  private scheduleTone(ctx: AudioContext, dest: AudioNode, opts: ToneOptions): void {
    if (opts.peakGain <= MIN_GAIN * 2) {
      return;
    }

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    const peakTime = opts.startTime + opts.attack;
    const endTime = peakTime + opts.decay;
    const stopTime = endTime + 0.004;

    osc.type = opts.type;
    osc.frequency.setValueAtTime(Math.max(1, opts.startFreq), opts.startTime);
    if (opts.endFreq !== undefined && opts.endFreq !== opts.startFreq) {
      const pitchDur = opts.pitchDuration ?? opts.decay;
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(1, opts.endFreq),
        opts.startTime + pitchDur,
      );
    }

    gain.gain.setValueAtTime(MIN_GAIN, opts.startTime);
    gain.gain.linearRampToValueAtTime(opts.peakGain, peakTime);
    gain.gain.exponentialRampToValueAtTime(MIN_GAIN, endTime);

    osc.connect(gain);
    gain.connect(dest);

    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };

    osc.start(opts.startTime);
    osc.stop(stopTime);
  }

  private scheduleNoiseBurst(
    ctx: AudioContext,
    dest: AudioNode,
    opts: NoiseBurstOptions,
  ): void {
    if (!this.noiseBuffer || opts.peakGain <= MIN_GAIN * 2) {
      return;
    }

    const src = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    const peakTime = opts.startTime + opts.attack;
    const endTime = peakTime + opts.decay;
    const totalDuration = opts.attack + opts.decay + 0.004;

    const maxOffset = Math.max(0, this.noiseBuffer.duration - totalDuration - 0.005);
    const offset = maxOffset > 0 ? Math.random() * maxOffset : 0;
    const playDuration = Math.min(this.noiseBuffer.duration - offset, totalDuration);

    src.buffer = this.noiseBuffer;

    filter.type = opts.filterType;
    filter.frequency.setValueAtTime(Math.max(20, opts.frequency), opts.startTime);
    if (opts.q !== undefined) {
      filter.Q.setValueAtTime(opts.q, opts.startTime);
    }

    gain.gain.setValueAtTime(MIN_GAIN, opts.startTime);
    gain.gain.linearRampToValueAtTime(opts.peakGain, peakTime);
    gain.gain.exponentialRampToValueAtTime(MIN_GAIN, endTime);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);

    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };

    src.start(opts.startTime, offset, playDuration);
  }
}
