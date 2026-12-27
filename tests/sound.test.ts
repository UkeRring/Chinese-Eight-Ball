import { describe, expect, it } from 'vitest';
import { BilliardSoundEngine } from '../src/audio/soundEngine.js';

describe('BilliardSoundEngine (Node/SSR safety & controls)', () => {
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
});
