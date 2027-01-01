import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_PHYSICS_CONFIG } from '../src/config/physicsConfig.js';
import { CHINESE_8_BALL_TABLE } from '../src/config/tableConfig.js';
import {
  BilliardPhysicsEngine,
  createBall,
  radToDeg,
  simulateShotTrajectoryPreview,
} from '../src/physics/index.js';
import { Chinese8BallRules } from '../src/rules/chinese8Ball.js';
import {
  clampBallPositionOnTable,
  TableInputController,
} from '../src/ui/inputController.js';

type ListenerFn = (evt: Record<string, unknown>) => void;

class MockEventTarget {
  private readonly listeners = new Map<string, Set<ListenerFn>>();
  public style: Record<string, string> = {};
  public hidden = false;

  public addEventListener(type: string, fn: ListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: ListenerFn): void {
    this.listeners.get(type)?.delete(fn);
  }

  public dispatch(type: string, evt: Record<string, unknown> = {}): void {
    const payload = {
      preventDefault: () => {},
      ...evt,
    };
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      fn(payload);
    }
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600 };
  }

  public setPointerCapture(): void {}
  public releasePointerCapture(): void {}
  public hasPointerCapture(): boolean {
    return true;
  }
}

describe('UI Input Flow, Aim Lock, Trackpad Damping & State Isolation', () => {
  const table = CHINESE_8_BALL_TABLE;
  const R = table.ballRadius;

  const origWindow = (globalThis as Record<string, unknown>).window;
  const origDocument = (globalThis as Record<string, unknown>).document;
  const origHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;

  afterEach(() => {
    (globalThis as Record<string, unknown>).window = origWindow;
    (globalThis as Record<string, unknown>).document = origDocument;
    (globalThis as Record<string, unknown>).HTMLElement = origHTMLElement;
  });

  function setupMockDom() {
    const mockWindow = new MockEventTarget();
    const mockDocument = new MockEventTarget();
    const mockCanvas = new MockEventTarget();
    (globalThis as Record<string, unknown>).window = mockWindow;
    (globalThis as Record<string, unknown>).document = mockDocument;
    (globalThis as Record<string, unknown>).HTMLElement = class {};
    return { mockWindow, mockDocument, mockCanvas };
  }

  it('locks aim on single click so moving mouse to tip selector never disturbs aimAngle, and unlocks via click/L/Esc', () => {
    const { mockWindow, mockCanvas } = setupMockDom();
    const balls = [createBall(0, 'cue', 0, 0, R)];
    const viewport = { width: 1000, height: 600, scale: 300, originX: 500, originY: 300 };

    let aimAngle = 0;
    let aimLocked = false;
    let strikeCount = 0;

    const ctrl = new TableInputController(
      mockCanvas as unknown as HTMLCanvasElement,
      table,
      {
        getViewport: () => viewport,
        getBalls: () => balls,
        getAimAngle: () => aimAngle,
        canShoot: () => true,
        canAim: () => true,
        isMoveBallsMode: () => false,
        isAimLocked: () => aimLocked,
        onAimLockChange: (locked) => {
          aimLocked = locked;
        },
        onAimAngleChange: (rad) => {
          aimAngle = rad;
        },
        onChargeChange: () => {},
        onStrike: () => {
          strikeCount += 1;
        },
        onMoveBall: () => {},
        onDragBallStateChange: () => {},
        onCancelCharge: () => {},
      }
    );

    // 1. Hover up-left while unlocked -> aims at ~+135° (screen y < 300 means physics +Y)
    mockCanvas.dispatch('pointermove', { clientX: 350, clientY: 150, altKey: false, shiftKey: false });
    const aimedDeg = radToDeg(aimAngle);
    expect(aimedDeg).toBeCloseTo(135, 1);

    // 2. Single click on table -> locks aim (does NOT strike!)
    mockCanvas.dispatch('pointerdown', { button: 0, pointerId: 1, clientX: 350, clientY: 150, altKey: false });
    mockCanvas.dispatch('pointerup', { button: 0, pointerId: 1, clientX: 351, clientY: 151, altKey: false });
    expect(aimLocked).toBe(true);
    expect(strikeCount).toBe(0);

    // 3. Sweep cursor all the way across the right side (toward tip selector) -> aimAngle stays frozen!
    mockCanvas.dispatch('pointermove', { clientX: 900, clientY: 480, altKey: false, shiftKey: false });
    mockCanvas.dispatch('pointermove', { clientX: 980, clientY: 290, altKey: false, shiftKey: false });
    expect(radToDeg(aimAngle)).toBeCloseTo(aimedDeg, 5);

    // 4. Fine-tuning with wheel still works while locked & gently damps small 2px trackpad deltas
    const angleBeforeWheel = aimAngle;
    mockCanvas.dispatch('wheel', { deltaY: 2, deltaMode: 0, shiftKey: false });
    const wheelDeltaDeg = Math.abs(radToDeg(aimAngle - angleBeforeWheel));
    expect(wheelDeltaDeg).toBeGreaterThan(0.01);
    expect(wheelDeltaDeg).toBeLessThan(0.05);

    // 5. Escape unlocks cleanly
    mockWindow.dispatch('keydown', { key: 'Escape', target: null });
    expect(aimLocked).toBe(false);

    // 6. 'L' key toggles lock back on
    mockWindow.dispatch('keydown', { key: 'l', target: null });
    expect(aimLocked).toBe(true);

    ctrl.destroy();
  });

  it('allows aiming and pocket clicking when canAim=true and canShoot=false (8-ball pre-pocket-call)', () => {
    const { mockCanvas } = setupMockDom();
    const engine = new BilliardPhysicsEngine(table);
    const balls = [
      createBall(0, 'cue', 0, 0, R),
      createBall(8, 'eight', 0.4, 0.2, R),
    ];
    const viewport = { width: 1000, height: 600, scale: 300, originX: 500, originY: 300 };

    let aimAngle = 0;
    let aimLocked = false;
    let selectedPocket: string | null = null;

    const ctrl = new TableInputController(
      mockCanvas as unknown as HTMLCanvasElement,
      table,
      {
        getViewport: () => viewport,
        getBalls: () => balls,
        getAimAngle: () => aimAngle,
        canShoot: () => false, // Blocked until pocket called!
        canAim: () => true,    // Still allowed to aim & inspect angles!
        isMoveBallsMode: () => false,
        isAimLocked: () => aimLocked,
        onAimLockChange: (locked) => {
          aimLocked = locked;
        },
        getGeometry: () => engine.geometry,
        isPocketCallActive: () => true,
        onSelectPocket: (pid) => {
          selectedPocket = pid;
        },
        onAimAngleChange: (rad) => {
          aimAngle = rad;
        },
        onChargeChange: () => {},
        onStrike: () => {},
        onMoveBall: () => {},
        onDragBallStateChange: () => {},
        onCancelCharge: () => {},
      }
    );

    // Hovering updates aim angle even while canShoot === false
    mockCanvas.dispatch('pointermove', { clientX: 650, clientY: 200, altKey: false, shiftKey: false });
    expect(Math.abs(aimAngle)).toBeGreaterThan(0.2);

    // Clicking top-right pocket calls that pocket without toggling aim lock
    const topRight = engine.geometry.pockets.find((p) => p.id === 'top-right')!;
    const px = viewport.originX + topRight.center.x * viewport.scale;
    const py = viewport.originY - topRight.center.y * viewport.scale;
    mockCanvas.dispatch('pointerdown', { button: 0, pointerId: 2, clientX: px, clientY: py, altKey: false });
    expect(selectedPocket).toBe('top-right');
    expect(aimLocked).toBe(false);

    ctrl.destroy();
  });

  it('clears stuck Alt key and charging state cleanly on window.blur', () => {
    const { mockWindow, mockCanvas } = setupMockDom();
    const balls = [createBall(0, 'cue', 0, 0, R)];
    const viewport = { width: 1000, height: 600, scale: 300, originX: 500, originY: 300 };

    let cancelCalls = 0;
    let aimAngle = 0;

    const ctrl = new TableInputController(
      mockCanvas as unknown as HTMLCanvasElement,
      table,
      {
        getViewport: () => viewport,
        getBalls: () => balls,
        getAimAngle: () => aimAngle,
        canShoot: () => true,
        isMoveBallsMode: () => false,
        allowCanvasDragCharge: () => true,
        onAimAngleChange: (rad) => {
          aimAngle = rad;
        },
        onChargeChange: () => {},
        onStrike: () => {},
        onMoveBall: () => {},
        onDragBallStateChange: () => {},
        onCancelCharge: () => {
          cancelCalls += 1;
        },
      }
    );

    mockWindow.dispatch('keydown', { key: 'Alt', target: null });
    expect(mockCanvas.style.cursor).toBe('grab');

    // Window loses focus (Alt+Tab) -> altKeyHeld must clear immediately
    mockWindow.dispatch('blur');
    expect(mockCanvas.style.cursor).toBe('crosshair');

    // Start legacy canvas charge, then lose focus -> must cancel cleanly
    mockCanvas.dispatch('pointerdown', { button: 0, pointerId: 3, clientX: 500, clientY: 300, altKey: false });
    mockWindow.dispatch('blur');
    expect(cancelCalls).toBe(1);

    ctrl.destroy();
  });

  it('keeps behind-head-string ball-in-hand placement non-overlapping without teleporting 55 cm', () => {
    const obstacleX = table.headStringX - 0.015;
    const balls = [
      createBall(0, 'cue', table.headStringX - 0.2, 0, R),
      createBall(1, 'solid', obstacleX, 0, R),
      createBall(2, 'solid', obstacleX - 0.07, 0.06, R),
    ];

    const clamped = clampBallPositionOnTable(
      table.headStringX,
      0.005,
      0,
      balls,
      table,
      { maxX: table.headStringX }
    );

    // Strictly behind head string
    expect(clamped.x).toBeLessThanOrEqual(table.headStringX + 1e-9);
    // Strictly non-overlapping with every active ball
    for (const other of balls) {
      if (other.id === 0) continue;
      const dist = Math.hypot(clamped.x - other.position.x, clamped.y - other.position.y);
      expect(dist).toBeGreaterThanOrEqual(2 * R - 1e-6);
    }
    // No 55 cm teleport to the far left rail!
    const displacement = Math.hypot(clamped.x - table.headStringX, clamped.y - 0.005);
    expect(displacement).toBeLessThan(0.18);
  });

  it('preserves mid-motion match physics and ShotEventLog across isolated Match <-> Lab engine switching', () => {
    const matchEngine = new BilliardPhysicsEngine(table);
    const labEngine = new BilliardPhysicsEngine(table);
    const rules = new Chinese8BallRules(table);

    const { balls } = rules.resetMatch(1);
    matchEngine.setBalls(balls);
    const preShotCuePos = { x: balls[0].position.x, y: balls[0].position.y };

    // Strike in Match mode and simulate briefly (mid-motion)
    matchEngine.strikeCueBall({
      aimAngle: 0,
      cueSpeed: 6.5,
      tipOffset: { a: 0, b: 0 },
      allowMiscue: false,
    });
    matchEngine.step(0.12);
    expect(matchEngine.isAtRest()).toBe(false);

    // Switch to Lab mode and run an unrelated shot on labEngine
    labEngine.setBalls([createBall(0, 'cue', 0, 0, R)]);
    labEngine.strikeCueBall({
      aimAngle: 0.4,
      cueSpeed: 3.0,
      tipOffset: { a: 0, b: -0.4 },
      allowMiscue: false,
    });
    labEngine.simulateUntilRest(15.0);
    expect(labEngine.isAtRest()).toBe(true);

    // Switch back to Match mode: matchEngine is still mid-shot with intact event log!
    expect(matchEngine.isAtRest()).toBe(false);
    matchEngine.simulateUntilRest(12.0);
    expect(matchEngine.isAtRest()).toBe(true);

    const log = matchEngine.getCurrentShotLog();
    expect(log).not.toBeNull();
    expect(log!.firstBallHitId).not.toBeNull();

    const nextState = rules.evaluateShot(log!, matchEngine.getBalls(), {
      cueStartPos: preShotCuePos,
    });
    // Turn must cleanly advance out of 'break' phase (no permanent deadlock!)
    expect(nextState.phase).not.toBe('break');
  });

  it('guarantees zero lateral deviation in arcade lock mode even on elevated near-rail side-spin shots (P0-2)', () => {
    // Cue ball near bottom rail (forces ~12 deg cue elevation!) aiming at an object ball with strong right English
    const halfW = table.width / 2;
    const balls = [
      createBall(0, 'cue', -0.45, -halfW + R + 0.012, R),
      createBall(3, 'solid', 0.35, -halfW + R + 0.32, R),
    ];
    const aimAngle = Math.atan2(
      balls[1].position.y - balls[0].position.y,
      balls[1].position.x - balls[0].position.x
    );

    const arcadeConfig = {
      ...DEFAULT_PHYSICS_CONFIG,
      enableSquirt: false,
      ballBallFriction: 0,
      swerveScale: 0,
    };

    const neutral = simulateShotTrajectoryPreview(
      balls,
      { aimAngle, cueSpeed: 4.5, tipOffset: { a: 0, b: 0.35 } },
      table,
      arcadeConfig
    );
    const rightEnglish = simulateShotTrajectoryPreview(
      balls,
      { aimAngle, cueSpeed: 4.5, tipOffset: { a: 0.65, b: 0.35 } },
      table,
      arcadeConfig
    );

    expect(neutral.elevationDeg).toBeGreaterThan(3);
    expect(neutral.firstHitBallId).toBe(3);
    expect(rightEnglish.firstHitBallId).toBe(3);

    const ghostShift = Math.hypot(
      rightEnglish.firstHitGhostPos!.x - neutral.firstHitGhostPos!.x,
      rightEnglish.firstHitGhostPos!.y - neutral.firstHitGhostPos!.y
    );
    // Zero squirt + zero swerve -> cue ball hits the exact same contact point (< 0.5 mm!)
    expect(ghostShift).toBeLessThan(0.0005);
  });

  it('prevents first-frame angle jump when starting a drag inside cue-ball deadzone and freezes aim on pocket hover (P1-5)', () => {
    const { mockCanvas } = setupMockDom();
    const engine = new BilliardPhysicsEngine(table);
    const balls = [
      createBall(0, 'cue', 0, 0, R),
      createBall(8, 'eight', 0.4, 0.2, R),
    ];
    const viewport = { width: 1000, height: 600, scale: 300, originX: 500, originY: 300 };

    let aimAngle = 0.5;
    let aimLocked = true;

    const ctrl = new TableInputController(
      mockCanvas as unknown as HTMLCanvasElement,
      table,
      {
        getViewport: () => viewport,
        getBalls: () => balls,
        getAimAngle: () => aimAngle,
        canShoot: () => true,
        canAim: () => true,
        isMoveBallsMode: () => false,
        isAimLocked: () => aimLocked,
        onAimLockChange: (locked) => {
          aimLocked = locked;
        },
        getGeometry: () => engine.geometry,
        isPocketCallActive: () => true,
        onAimAngleChange: (rad) => {
          aimAngle = rad;
        },
        onChargeChange: () => {},
        onStrike: () => {},
        onMoveBall: () => {},
        onDragBallStateChange: () => {},
        onCancelCharge: () => {},
      }
    );

    // 1. Start drag 2px from cue center (inside 15mm deadzone) and exit toward -150 deg -> first move anchors without jump!
    mockCanvas.dispatch('pointerdown', { button: 0, pointerId: 10, clientX: 501, clientY: 300, altKey: false });
    mockCanvas.dispatch('pointermove', { pointerId: 10, clientX: 470, clientY: 315, altKey: false, shiftKey: false });
    expect(aimAngle).toBeCloseTo(0.5, 5);
    mockCanvas.dispatch('pointerup', { button: 0, pointerId: 10, clientX: 470, clientY: 315, altKey: false });

    // 2. Unlock aim and hover directly over top-right pocket -> hover-aim freezes so moving onto pocket won't ruin angle!
    aimLocked = false;
    const savedAngle = aimAngle;
    const topRight = engine.geometry.pockets.find((p) => p.id === 'top-right')!;
    const px = viewport.originX + topRight.center.x * viewport.scale;
    const py = viewport.originY - topRight.center.y * viewport.scale;
    mockCanvas.dispatch('pointermove', { clientX: px, clientY: py, altKey: false, shiftKey: false });
    expect(aimAngle).toBeCloseTo(savedAngle, 5);
    expect(mockCanvas.style.cursor).toBe('pointer');

    ctrl.destroy();
  });
});
