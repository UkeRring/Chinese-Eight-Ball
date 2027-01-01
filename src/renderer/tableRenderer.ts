import type { TableConfig } from '../config/tableConfig.js';
import { clamp, radToDeg } from '../physics/math.js';
import type {
  BallMotionMode,
  PocketId,
  TableGeometry,
} from '../physics/types.js';
import { BALL_COLORS, renderBall2D } from './ballRenderer.js';
import {
  worldToScreen,
  type BallTrailMap,
  type PocketDropEffect,
  type TableRenderState,
  type TableViewport,
} from './types.js';

/**
 * Computes an aspect-preserving top-down viewport fitting the entire table
 * (playing surface + wooden rails) comfortably inside the canvas.
 */
export function computeTableViewport(
  canvasWidth: number,
  canvasHeight: number,
  table: TableConfig,
  paddingPx = 40
): TableViewport {
  const totalW = table.length + 2 * table.railOuterWidth;
  const totalH = table.width + 2 * table.railOuterWidth;
  const usableW = Math.max(60, canvasWidth - 2 * paddingPx);
  const usableH = Math.max(60, canvasHeight - 2 * paddingPx);
  const scale = Math.max(10, Math.min(usableW / totalW, usableH / totalH));

  return {
    width: canvasWidth,
    height: canvasHeight,
    scale,
    originX: canvasWidth * 0.5,
    originY: canvasHeight * 0.5,
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export class TableRenderer2D {
  private readonly table: TableConfig;
  private readonly geometry: TableGeometry;
  private feltPattern: CanvasPattern | null = null;
  private patternInitialized = false;

  constructor(table: TableConfig, geometry: TableGeometry) {
    this.table = table;
    this.geometry = geometry;
  }

  public render(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    state: TableRenderState
  ): void {
    this.ensureFeltPattern(ctx);

    this.drawBackdrop(ctx, vp);
    this.drawTableFrame(ctx, vp);
    this.drawClothAndMarkings(ctx, vp);
    this.drawCushionsJawsAndPockets(ctx, vp);

    if (state.ballInHandZone && state.ballInHandZone !== 'none') {
      this.drawBallInHandZone(ctx, vp, state.ballInHandZone);
    }

    if (state.pocketCallActive) {
      this.drawPocketCallTargets(ctx, vp, state.calledPocket ?? null);
    }

    if (state.showTrails) {
      if (state.comparisonTrails) {
        this.drawTrailMap(ctx, vp, state.comparisonTrails, true, false);
      }
      this.drawTrailMap(
        ctx,
        vp,
        state.currentTrails,
        false,
        Boolean(state.subtleTrails)
      );
    }

    if (
      state.canShoot &&
      !state.moveBallsMode &&
      state.aimGuideMode !== 'off' &&
      (state.aimPreview || state.trajectoryPreview)
    ) {
      this.drawAimGuides(ctx, vp, state);
    }

    // Render all active balls
    for (const ball of state.balls) {
      if (!ball.pocketed) {
        renderBall2D(
          ctx,
          ball,
          vp,
          this.table.ballRadius,
          ball.id === state.draggingBallId
        );
      }
    }

    if (state.pocketEffects && state.pocketEffects.length > 0) {
      this.drawPocketDropEffects(ctx, vp, state.pocketEffects);
    }

    if (state.canShoot && !state.moveBallsMode) {
      this.drawCueStick(ctx, vp, state);
    }

    if (state.bannerText) {
      this.drawBanner(ctx, vp, state.bannerText);
    }
  }

  private drawBallInHandZone(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    mode: 'behind-head-string' | 'anywhere'
  ): void {
    const halfL = this.geometry.halfLength;
    const halfW = this.geometry.halfWidth;
    const maxX = mode === 'behind-head-string' ? this.table.headStringX : halfL;

    const tl = worldToScreen(vp, -halfL, halfW);
    const br = worldToScreen(vp, maxX, -halfW);
    const w = br.x - tl.x;
    const h = br.y - tl.y;

    ctx.save();
    ctx.fillStyle =
      mode === 'behind-head-string'
        ? 'rgba(16, 185, 129, 0.13)'
        : 'rgba(16, 185, 129, 0.06)';
    ctx.fillRect(tl.x, tl.y, w, h);

    ctx.strokeStyle = 'rgba(52, 211, 153, 0.72)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(tl.x + 1, tl.y + 1, w - 2, h - 2);
    ctx.restore();
  }

  private drawPocketCallTargets(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    calledPocket: PocketId | null
  ): void {
    ctx.save();
    for (const pocket of this.geometry.pockets) {
      const p = worldToScreen(vp, pocket.center.x, pocket.center.y);
      const r = pocket.dropRadius * vp.scale * 1.24;
      const isSelected = pocket.id === calledPocket;

      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      if (isSelected) {
        ctx.fillStyle = 'rgba(250, 204, 21, 0.24)';
        ctx.fill();
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 2.8;
        ctx.setLineDash([]);
        ctx.stroke();

        // Crisp target crosshair inside selected pocket
        ctx.beginPath();
        ctx.moveTo(p.x - r * 0.48, p.y);
        ctx.lineTo(p.x + r * 0.48, p.y);
        ctx.moveTo(p.x, p.y - r * 0.48);
        ctx.lineTo(p.x, p.y + r * 0.48);
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.72)';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([4, 3]);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private ensureFeltPattern(ctx: CanvasRenderingContext2D): void {
    if (this.patternInitialized) {
      return;
    }
    this.patternInitialized = true;
    if (typeof document === 'undefined') {
      return;
    }

    const tile = document.createElement('canvas');
    tile.width = 48;
    tile.height = 48;
    const tCtx = tile.getContext('2d');
    if (!tCtx) {
      return;
    }

    // Subtle deterministic worsted cloth micro-texture
    let seed = 1337;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let y = 0; y < 48; y += 2) {
      for (let x = 0; x < 48; x += 2) {
        const v = rand();
        tCtx.fillStyle =
          v > 0.5 ? 'rgba(255, 255, 255, 0.018)' : 'rgba(0, 0, 0, 0.022)';
        tCtx.fillRect(x, y, 2, 2);
      }
    }
    this.feltPattern = ctx.createPattern(tile, 'repeat');
  }

  private drawBackdrop(ctx: CanvasRenderingContext2D, vp: TableViewport): void {
    const bgGrad = ctx.createRadialGradient(
      vp.originX,
      vp.originY,
      Math.min(vp.width, vp.height) * 0.1,
      vp.originX,
      vp.originY,
      Math.max(vp.width, vp.height) * 0.72
    );
    bgGrad.addColorStop(0, '#121b24');
    bgGrad.addColorStop(1, '#080c10');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, vp.width, vp.height);
  }

  private drawTableFrame(ctx: CanvasRenderingContext2D, vp: TableViewport): void {
    const halfL = this.geometry.halfLength;
    const halfW = this.geometry.halfWidth;
    const outer = this.table.railOuterWidth;

    const outerTL = worldToScreen(vp, -halfL - outer, halfW + outer);
    const outerBR = worldToScreen(vp, halfL + outer, -halfW - outer);
    const frameW = outerBR.x - outerTL.x;
    const frameH = outerBR.y - outerTL.y;
    const outerRadius = Math.max(12, outer * vp.scale * 0.44);

    // Table cast shadow on billiard hall floor
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 12;
    drawRoundedRect(ctx, outerTL.x, outerTL.y, frameW, frameH, outerRadius);
    ctx.fillStyle = '#2d1a10';
    ctx.fill();
    ctx.restore();

    // Rich walnut wooden rail body
    const woodGrad = ctx.createLinearGradient(
      outerTL.x,
      outerTL.y,
      outerBR.x,
      outerBR.y
    );
    woodGrad.addColorStop(0, '#5a3622');
    woodGrad.addColorStop(0.35, '#432617');
    woodGrad.addColorStop(0.7, '#341c11');
    woodGrad.addColorStop(1, '#4c2c1b');

    drawRoundedRect(ctx, outerTL.x, outerTL.y, frameW, frameH, outerRadius);
    ctx.fillStyle = woodGrad;
    ctx.fill();

    // Outer metallic/bevel trim
    ctx.strokeStyle = 'rgba(212, 168, 83, 0.25)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Brushed brass corner and side pocket castings
    this.drawBrassPocketPlates(ctx, vp, outerTL.x, outerTL.y, frameW, frameH, outerRadius);

    // 18 Pearl diamond sights along the wooden rails
    const sightOffset = outer * 0.52;
    const sightSize = Math.max(2.3, outer * vp.scale * 0.095);

    const drawDiamond = (wx: number, wy: number): void => {
      const p = worldToScreen(vp, wx, wy);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(Math.PI * 0.25);
      ctx.fillStyle = '#efe7d2';
      ctx.fillRect(-sightSize * 0.5, -sightSize * 0.5, sightSize, sightSize);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.lineWidth = 0.7;
      ctx.strokeRect(-sightSize * 0.5, -sightSize * 0.5, sightSize, sightSize);
      ctx.restore();
    };

    // Long rails (top & bottom): 1/8 length increments, skipping middle pocket (i = 0)
    for (const i of [-3, -2, -1, 1, 2, 3]) {
      const wx = (i / 4) * halfL;
      drawDiamond(wx, halfW + sightOffset);
      drawDiamond(wx, -halfW - sightOffset);
    }
    // Short rails (left & right): 1/4 width increments
    for (const j of [-1, 0, 1]) {
      const wy = (j / 2) * halfW;
      drawDiamond(-halfL - sightOffset, wy);
      drawDiamond(halfL + sightOffset, wy);
    }
  }

  private drawBrassPocketPlates(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    frameX: number,
    frameY: number,
    frameW: number,
    frameH: number,
    outerRadius: number
  ): void {
    const outerPx = this.table.railOuterWidth * vp.scale;
    const cornerSpan = outerPx * 1.55;
    const brassGrad = ctx.createLinearGradient(
      frameX,
      frameY,
      frameX + frameW,
      frameY + frameH
    );
    brassGrad.addColorStop(0, '#cfa960');
    brassGrad.addColorStop(0.5, '#9d7939');
    brassGrad.addColorStop(1, '#c59e54');

    ctx.save();
    drawRoundedRect(ctx, frameX, frameY, frameW, frameH, outerRadius);
    ctx.clip();

    ctx.fillStyle = brassGrad;
    // 4 Corner castings
    ctx.fillRect(frameX, frameY, cornerSpan, cornerSpan);
    ctx.fillRect(frameX + frameW - cornerSpan, frameY, cornerSpan, cornerSpan);
    ctx.fillRect(frameX, frameY + frameH - cornerSpan, cornerSpan, cornerSpan);
    ctx.fillRect(
      frameX + frameW - cornerSpan,
      frameY + frameH - cornerSpan,
      cornerSpan,
      cornerSpan
    );

    // 2 Middle pocket castings
    const midPlateW = outerPx * 1.45;
    const midPlateH = outerPx * 0.92;
    ctx.fillRect(vp.originX - midPlateW * 0.5, frameY, midPlateW, midPlateH);
    ctx.fillRect(
      vp.originX - midPlateW * 0.5,
      frameY + frameH - midPlateH,
      midPlateW,
      midPlateH
    );
    ctx.restore();
  }

  private drawClothAndMarkings(ctx: CanvasRenderingContext2D, vp: TableViewport): void {
    const halfL = this.geometry.halfLength;
    const halfW = this.geometry.halfWidth;
    const cushionThickness = Math.max(0.036, this.table.railNoseOverhang * 1.65);

    // Slate cloth spans slightly beneath cushions into pocket throats
    const slateTL = worldToScreen(
      vp,
      -halfL - cushionThickness,
      halfW + cushionThickness
    );
    const slateBR = worldToScreen(
      vp,
      halfL + cushionThickness,
      -halfW - cushionThickness
    );
    const slateW = slateBR.x - slateTL.x;
    const slateH = slateBR.y - slateTL.y;

    const feltGrad = ctx.createRadialGradient(
      vp.originX,
      vp.originY,
      slateH * 0.08,
      vp.originX,
      vp.originY,
      slateW * 0.65
    );
    // Authentic Chinese 8-Ball tournament blue-green worsted felt
    feltGrad.addColorStop(0, '#197967');
    feltGrad.addColorStop(0.55, '#136052');
    feltGrad.addColorStop(1, '#0c463c');

    ctx.fillStyle = feltGrad;
    ctx.fillRect(slateTL.x, slateTL.y, slateW, slateH);

    if (this.feltPattern) {
      ctx.fillStyle = this.feltPattern;
      ctx.fillRect(slateTL.x, slateTL.y, slateW, slateH);
    }

    // Playing-surface markings (head string, foot spot, center spot)
    const playTL = worldToScreen(vp, -halfL, halfW);
    const playBR = worldToScreen(vp, halfL, -halfW);

    ctx.save();
    ctx.beginPath();
    ctx.rect(playTL.x, playTL.y, playBR.x - playTL.x, playBR.y - playTL.y);
    ctx.clip();

    // Head string (开球线)
    const headTop = worldToScreen(vp, this.table.headStringX, halfW);
    const headBot = worldToScreen(vp, this.table.headStringX, -halfW);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(headTop.x, headTop.y);
    ctx.lineTo(headBot.x, headBot.y);
    ctx.stroke();

    // Foot spot (置球点)
    const footPt = worldToScreen(vp, this.table.footSpot.x, this.table.footSpot.y);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.beginPath();
    ctx.arc(footPt.x, footPt.y, Math.max(2.5, vp.scale * 0.0055), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.30)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(footPt.x, footPt.y, Math.max(5.5, vp.scale * 0.014), 0, Math.PI * 2);
    ctx.stroke();

    // Center spot
    const centerPt = worldToScreen(
      vp,
      this.table.centerSpot.x,
      this.table.centerSpot.y
    );
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.beginPath();
    ctx.arc(centerPt.x, centerPt.y, Math.max(2, vp.scale * 0.004), 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  private drawCushionsJawsAndPockets(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport
  ): void {
    const halfL = this.geometry.halfLength;
    const halfW = this.geometry.halfWidth;
    const bandDepth = Math.max(0.038, this.table.railNoseOverhang * 1.72);
    const bandPx = bandDepth * vp.scale;

    // 1. Soft inner shadow cast by cushions onto the playing surface
    ctx.save();
    ctx.lineCap = 'butt';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.26)';
    ctx.lineWidth = Math.max(4, vp.scale * 0.016);
    for (const c of this.geometry.cushions) {
      const offset = 0.006;
      const p1 = worldToScreen(
        vp,
        c.start.x + c.normal.x * offset,
        c.start.y + c.normal.y * offset
      );
      const p2 = worldToScreen(
        vp,
        c.end.x + c.normal.x * offset,
        c.end.y + c.normal.y * offset
      );
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
    ctx.restore();

    // Clip cushion rubber & rounded jaw knuckles cleanly inside the wooden rail inner boundary
    const railInnerTL = worldToScreen(
      vp,
      -halfL - bandDepth,
      halfW + bandDepth
    );
    const railInnerBR = worldToScreen(
      vp,
      halfL + bandDepth,
      -halfW - bandDepth
    );

    ctx.save();
    ctx.beginPath();
    ctx.rect(
      railInnerTL.x,
      railInnerTL.y,
      railInnerBR.x - railInnerTL.x,
      railInnerBR.y - railInnerTL.y
    );
    ctx.clip();

    // 2. Straight raised cushion profiles (cloth-wrapped rubber backing)
    ctx.fillStyle = '#0c4d41';
    for (const c of this.geometry.cushions) {
      const p1 = worldToScreen(vp, c.start.x, c.start.y);
      const p2 = worldToScreen(vp, c.end.x, c.end.y);
      // Outward screen direction away from playing surface is (-normal.x, +normal.y)
      const ox = -c.normal.x * bandPx;
      const oy = c.normal.y * bandPx;

      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p2.x + ox, p2.y + oy);
      ctx.lineTo(p1.x + ox, p1.y + oy);
      ctx.closePath();
      ctx.fill();
    }

    // 3. Exact C1-tangent Snooker / Chinese 8-Ball rounded jaw knuckles
    for (const jaw of this.geometry.jaws) {
      const center = worldToScreen(vp, jaw.center.x, jaw.center.y);
      const rPx = jaw.radius * vp.scale;

      ctx.beginPath();
      ctx.arc(center.x, center.y, rPx, 0, Math.PI * 2);
      ctx.fillStyle = '#0c4d41';
      ctx.fill();

      ctx.strokeStyle = 'rgba(45, 212, 191, 0.34)';
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }

    // 4. Crisp cushion nose edge highlight
    ctx.strokeStyle = 'rgba(45, 212, 191, 0.36)';
    ctx.lineWidth = 1.3;
    for (const c of this.geometry.cushions) {
      const p1 = worldToScreen(vp, c.start.x, c.start.y);
      const p2 = worldToScreen(vp, c.end.x, c.end.y);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }

    ctx.restore();

    // 5. Inner wooden lip border surrounding the cushion backing
    ctx.strokeStyle = 'rgba(20, 12, 7, 0.72)';
    ctx.lineWidth = 2;
    ctx.strokeRect(
      railInnerTL.x,
      railInnerTL.y,
      railInnerBR.x - railInnerTL.x,
      railInnerBR.y - railInnerTL.y
    );

    // 6. Six dark leather pocket wells
    for (const pocket of this.geometry.pockets) {
      const p = worldToScreen(vp, pocket.center.x, pocket.center.y);
      const wellR = pocket.dropRadius * vp.scale * 1.05;

      // Subtle leather rim surround
      ctx.beginPath();
      ctx.arc(p.x, p.y, wellR + 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#1b1410';
      ctx.fill();

      // Deep dark pocket hole
      const holeGrad = ctx.createRadialGradient(
        p.x,
        p.y,
        wellR * 0.2,
        p.x,
        p.y,
        wellR
      );
      holeGrad.addColorStop(0, '#030507');
      holeGrad.addColorStop(0.8, '#080c10');
      holeGrad.addColorStop(1, '#141a20');

      ctx.beginPath();
      ctx.arc(p.x, p.y, wellR, 0, Math.PI * 2);
      ctx.fillStyle = holeGrad;
      ctx.fill();
    }
  }

  private drawTrailMap(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    trails: BallTrailMap,
    isComparison: boolean,
    subtle = false
  ): void {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const [ballId, points] of trails.entries()) {
      if (points.length < 2) {
        continue;
      }

      if (isComparison) {
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = ballId === 0 ? 2.1 : 1.3;
        ctx.strokeStyle =
          ballId === 0
            ? 'rgba(251, 191, 36, 0.62)'
            : 'rgba(251, 191, 36, 0.26)';
        ctx.beginPath();
        for (let i = 0; i < points.length; i++) {
          const s = worldToScreen(vp, points[i].x, points[i].y);
          if (i === 0) {
            ctx.moveTo(s.x, s.y);
          } else {
            ctx.lineTo(s.x, s.y);
          }
        }
        ctx.stroke();
        continue;
      }

      ctx.setLineDash([]);
      if (subtle) {
        // Match mode: whisper-quiet warm-slate history trails that never compete with active aim guides
        ctx.lineWidth = ballId === 0 ? 1.5 : 1.25;
        ctx.strokeStyle =
          ballId === 0
            ? 'rgba(226, 232, 240, 0.22)'
            : 'rgba(226, 232, 240, 0.16)';
        ctx.beginPath();
        for (let i = 0; i < points.length; i++) {
          const s = worldToScreen(vp, points[i].x, points[i].y);
          if (i === 0) {
            ctx.moveTo(s.x, s.y);
          } else {
            ctx.lineTo(s.x, s.y);
          }
        }
        ctx.stroke();
        continue;
      }

      if (ballId === 0) {
        // Lab mode: batch contiguous sliding/rolling segments to minimize Canvas stroke calls
        ctx.lineWidth = 2.4;
        let segStart = 0;
        while (segStart < points.length - 1) {
          const isSlide = points[segStart + 1].mode === 'sliding';
          let segEnd = segStart + 1;
          while (
            segEnd < points.length - 1 &&
            (points[segEnd + 1].mode === 'sliding') === isSlide
          ) {
            segEnd++;
          }
          ctx.strokeStyle = isSlide
            ? 'rgba(56, 189, 248, 0.90)'
            : 'rgba(248, 250, 252, 0.80)';
          ctx.beginPath();
          const p0 = worldToScreen(vp, points[segStart].x, points[segStart].y);
          ctx.moveTo(p0.x, p0.y);
          for (let i = segStart + 1; i <= segEnd; i++) {
            const p = worldToScreen(vp, points[i].x, points[i].y);
            ctx.lineTo(p.x, p.y);
          }
          ctx.stroke();
          segStart = segEnd;
        }
      } else {
        ctx.lineWidth = 1.65;
        ctx.globalAlpha = 0.55;
        ctx.strokeStyle = BALL_COLORS[ballId] ?? '#cbd5e1';
        ctx.beginPath();
        for (let i = 0; i < points.length; i++) {
          const s = worldToScreen(vp, points[i].x, points[i].y);
          if (i === 0) {
            ctx.moveTo(s.x, s.y);
          } else {
            ctx.lineTo(s.x, s.y);
          }
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    ctx.restore();
  }

  private drawTaperedPath(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    pts: readonly { x: number; y: number; mode?: BallMotionMode }[],
    lineWidth: number,
    startAlpha: number,
    endAlpha: number,
    colorForMode: (mode: BallMotionMode | undefined) => {
      r: number;
      g: number;
      b: number;
      alphaScale?: number;
    }
  ): number {
    if (pts.length < 2) {
      return 0;
    }

    const cumLen = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) {
      cumLen[i] =
        cumLen[i - 1] +
        Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    const totalLen = cumLen[pts.length - 1];
    if (totalLen <= 1e-5) {
      return 0;
    }

    const NUM_BANDS = 18;
    const bandLen = totalLen / NUM_BANDS;

    ctx.save();
    ctx.setLineDash([]);
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';

    let currentBand = -1;
    let currentMode: BallMotionMode | undefined = undefined;
    let strokeOpen = false;

    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const d0 = cumLen[i];
      const d1 = cumLen[i + 1];
      const segLen = d1 - d0;
      if (segLen <= 1e-9) {
        continue;
      }

      const segMode = p1.mode;
      let band = Math.min(NUM_BANDS - 1, Math.floor(d0 / bandLen));
      let curD = d0;

      while (curD < d1 - 1e-12) {
        const nextBoundary = band < NUM_BANDS - 1 ? (band + 1) * bandLen : d1;
        const subEndD = Math.min(d1, nextBoundary);

        if (subEndD > curD + 1e-12) {
          const tA = (curD - d0) / segLen;
          const tB = (subEndD - d0) / segLen;
          const ax = p0.x + (p1.x - p0.x) * tA;
          const ay = p0.y + (p1.y - p0.y) * tA;
          const bx = p0.x + (p1.x - p0.x) * tB;
          const by = p0.y + (p1.y - p0.y) * tB;

          if (band !== currentBand || segMode !== currentMode) {
            if (strokeOpen) {
              ctx.stroke();
            }
            const tMid = (band + 0.5) / NUM_BANDS;
            const baseAlpha = startAlpha + (endAlpha - startAlpha) * tMid;
            const col = colorForMode(segMode);
            const alpha = clamp(baseAlpha * (col.alphaScale ?? 1), 0, 1);
            ctx.strokeStyle = `rgba(${col.r}, ${col.g}, ${col.b}, ${alpha.toFixed(3)})`;
            ctx.beginPath();
            const sa = worldToScreen(vp, ax, ay);
            ctx.moveTo(sa.x, sa.y);
            currentBand = band;
            currentMode = segMode;
            strokeOpen = true;
          }

          const sb = worldToScreen(vp, bx, by);
          ctx.lineTo(sb.x, sb.y);
        }

        curD = subEndD;
        if (band < NUM_BANDS - 1 && curD >= nextBoundary - 1e-12) {
          band += 1;
        } else {
          break;
        }
      }
    }

    if (strokeOpen) {
      ctx.stroke();
    }

    ctx.restore();
    return totalLen;
  }

  private drawGhostBall(
    ctx: CanvasRenderingContext2D,
    ghostS: { x: number; y: number },
    rPx: number,
    aimLocked: boolean
  ): void {
    ctx.save();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(ghostS.x, ghostS.y, rPx, 0, Math.PI * 2);
    ctx.fillStyle = aimLocked
      ? 'rgba(52, 211, 153, 0.12)'
      : 'rgba(255, 255, 255, 0.10)';
    ctx.fill();
    ctx.strokeStyle = aimLocked
      ? 'rgba(52, 211, 153, 0.92)'
      : 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = aimLocked ? 1.5 : 1.3;
    ctx.stroke();

    if (aimLocked) {
      const innerR = rPx + 2.5;
      const outerR = rPx + 6.5;
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.90)';
      ctx.lineWidth = 1.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      // 4 subtle precision reticle ticks around the locked ghost ball
      ctx.moveTo(ghostS.x + innerR, ghostS.y);
      ctx.lineTo(ghostS.x + outerR, ghostS.y);
      ctx.moveTo(ghostS.x - innerR, ghostS.y);
      ctx.lineTo(ghostS.x - outerR, ghostS.y);
      ctx.moveTo(ghostS.x, ghostS.y + innerR);
      ctx.lineTo(ghostS.x, ghostS.y + outerR);
      ctx.moveTo(ghostS.x, ghostS.y - innerR);
      ctx.lineTo(ghostS.x, ghostS.y - outerR);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawStunTangentTick(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    ghostWorld: { x: number; y: number },
    tangentDir: { x: number; y: number },
    cutAngleDeg: number | null,
    showLabel: boolean
  ): void {
    const ghostS = worldToScreen(vp, ghostWorld.x, ghostWorld.y);
    const tanEnd = worldToScreen(
      vp,
      ghostWorld.x + tangentDir.x * 0.22,
      ghostWorld.y + tangentDir.y * 0.22
    );

    ctx.save();
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.30)';
    ctx.lineWidth = 1.1;
    ctx.lineCap = 'round';
    ctx.setLineDash([2, 3.5]);
    ctx.beginPath();
    ctx.moveTo(ghostS.x, ghostS.y);
    ctx.lineTo(tanEnd.x, tanEnd.y);
    ctx.stroke();

    if (showLabel) {
      ctx.setLineDash([]);
      ctx.font =
        '500 10px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      const cutTxt =
        cutAngleDeg !== null
          ? `90°切线 · 切角 ${cutAngleDeg.toFixed(1)}°`
          : '90°切线';
      const textW = ctx.measureText(cutTxt).width;
      const maxX = Math.max(8, vp.width - textW - 8);
      const tx = Math.max(8, Math.min(maxX, tanEnd.x + 5));
      const ty = Math.max(16, Math.min(vp.height - 16, tanEnd.y));

      ctx.fillStyle = 'rgba(203, 213, 225, 0.72)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(cutTxt, tx, ty);
    }
    ctx.restore();
  }

  private drawPrimaryAimPolyline(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    points: readonly { x: number; y: number }[],
    aimLocked: boolean
  ): void {
    if (points.length < 2) {
      return;
    }
    ctx.save();
    ctx.setLineDash([]);
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = aimLocked
      ? 'rgba(52, 211, 153, 0.92)'
      : 'rgba(255, 255, 255, 0.78)';
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const s = worldToScreen(vp, points[i].x, points[i].y);
      if (i === 0) {
        ctx.moveTo(s.x, s.y);
      } else {
        ctx.lineTo(s.x, s.y);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawCueEndMarker(
    ctx: CanvasRenderingContext2D,
    endS: { x: number; y: number },
    pocketed: boolean,
    endMode: BallMotionMode | undefined
  ): void {
    ctx.save();
    ctx.setLineDash([]);
    if (pocketed) {
      ctx.beginPath();
      ctx.arc(endS.x, endS.y, 10.5, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(251, 113, 133, 0.30)';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(endS.x, endS.y, 6.8, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(244, 63, 94, 0.28)';
      ctx.fill();
      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 2.0;
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(endS.x, endS.y, 2.4, 0, Math.PI * 2);
      ctx.fillStyle =
        endMode === 'sliding'
          ? 'rgba(56, 189, 248, 0.50)'
          : 'rgba(241, 245, 249, 0.42)';
      ctx.fill();
    }
    ctx.restore();
  }

  private findFirstHitPointIndex(
    points: readonly { x: number; y: number }[],
    ghostPos: { x: number; y: number }
  ): number {
    let bestIdx = 0;
    let bestDistSq = Infinity;
    for (let i = 0; i < points.length; i++) {
      const dx = points[i].x - ghostPos.x;
      const dy = points[i].y - ghostPos.y;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
        if (dSq < 1e-8) {
          break;
        }
      }
    }
    return bestIdx;
  }

  private findFirstCushionBounceIndex(
    points: readonly { x: number; y: number }[]
  ): number {
    const nearX = this.geometry.halfLength - this.table.ballRadius - 0.018;
    const nearY = this.geometry.halfWidth - this.table.ballRadius - 0.018;

    for (let i = 1; i < points.length - 1; i++) {
      const prev = points[i - 1];
      const curr = points[i];
      const next = points[i + 1];

      const v1x = curr.x - prev.x;
      const v1y = curr.y - prev.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const len1 = Math.hypot(v1x, v1y);
      const len2 = Math.hypot(v2x, v2y);
      if (len1 <= 1e-6 || len2 <= 1e-6) {
        continue;
      }

      const dot = (v1x * v2x + v1y * v2y) / (len1 * len2);
      const isNearRail =
        Math.abs(curr.x) >= nearX || Math.abs(curr.y) >= nearY;

      if (dot < 0.85 || (isNearRail && dot < 0.985)) {
        return i;
      }
    }
    return -1;
  }

  private drawAimGuides(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    state: TableRenderState
  ): void {
    const preview = state.aimPreview;
    const traj =
      state.aimGuideMode === 'pro-tangent' ? (state.trajectoryPreview ?? null) : null;
    const rPx = this.table.ballRadius * vp.scale;
    const aimLocked = Boolean(state.aimLocked);
    const showTangentLabel = state.showTangentLabel === true;

    const cueSpinColor = (mode: BallMotionMode | undefined) =>
      mode === 'sliding'
        ? { r: 56, g: 189, b: 248, alphaScale: 1.0 }
        : { r: 241, g: 245, b: 249, alphaScale: 0.82 };

    const targetBeamColor = () => ({ r: 250, g: 204, b: 21, alphaScale: 1.0 });

    // -------------------------------------------------------------------------
    // Mode A: Full Real-Physics Long Spin Trajectory Preview ('pro-tangent')
    // Clean visual hierarchy: crisp solid primary aim line + smoothly fading
    // amber target beam + smoothly fading post-impact cyan/white spin curve.
    // -------------------------------------------------------------------------
    if (traj && traj.cuePath.points.length >= 2) {
      const cPts = traj.cuePath.points;
      ctx.save();

      // Case A1: Real-physics trajectory impacts an object ball -> derive ALL impact
      // geometry directly from traj (zero squirt split with non-squirt preview!).
      if (traj.firstHitGhostPos && traj.targetImpactPos) {
        const ghostWorld = traj.firstHitGhostPos;
        const targetWorld = traj.targetImpactPos;
        const hitIdx = this.findFirstHitPointIndex(cPts, ghostWorld);

        // Actual pre-impact approach vector immediately entering firstHitGhostPos
        let anchorIdx = 0;
        for (let k = hitIdx - 1; k >= 0; k--) {
          if (
            Math.hypot(ghostWorld.x - cPts[k].x, ghostWorld.y - cPts[k].y) >= 0.02
          ) {
            anchorIdx = k;
            break;
          }
        }
        const rawInX = ghostWorld.x - cPts[anchorIdx].x;
        const rawInY = ghostWorld.y - cPts[anchorIdx].y;
        const rawInLen = Math.hypot(rawInX, rawInY);
        const inDirX = rawInLen > 1e-6 ? rawInX / rawInLen : Math.cos(state.aimAngle);
        const inDirY = rawInLen > 1e-6 ? rawInY / rawInLen : Math.sin(state.aimAngle);

        const rawObjX = targetWorld.x - ghostWorld.x;
        const rawObjY = targetWorld.y - ghostWorld.y;
        const rawObjLen = Math.hypot(rawObjX, rawObjY);
        const objDirX = rawObjLen > 1e-9 ? rawObjX / rawObjLen : inDirX;
        const objDirY = rawObjLen > 1e-9 ? rawObjY / rawObjLen : inDirY;

        const dotDO = inDirX * objDirX + inDirY * objDirY;
        const cutAngleDeg = radToDeg(Math.acos(clamp(dotDO, 0, 1)));
        const tRawX = inDirX - dotDO * objDirX;
        const tRawY = inDirY - dotDO * objDirY;
        const tLen = Math.hypot(tRawX, tRawY);
        const tangentDir =
          tLen > 1e-4 ? { x: tRawX / tLen, y: tRawY / tLen } : null;

        // 1. Ultra-subtle 90° stun reference tick (label only in Lab mode)
        if (tangentDir) {
          this.drawStunTangentTick(
            ctx,
            vp,
            ghostWorld,
            tangentDir,
            cutAngleDeg,
            showTangentLabel
          );
        }

        // 2. Struck target ball trajectory: bright, legible solid amber-gold beam
        // Keeps strong visibility all the way into pockets on full-table long shots & bank shots (翻袋)
        if (traj.targetPath && traj.targetPath.points.length >= 2) {
          const tPts = traj.targetPath.points;
          const isPocketed = traj.targetPath.pocketed;
          this.drawTaperedPath(
            ctx,
            vp,
            tPts,
            isPocketed ? 2.4 : 2.15,
            0.94,
            isPocketed ? 0.78 : 0.42,
            targetBeamColor
          );

          // Glowing emerald pocket-target ring when predicted to pocket (including bank shots!)
          if (isPocketed) {
            const tLast = tPts[tPts.length - 1];
            const tLastS = worldToScreen(vp, tLast.x, tLast.y);
            ctx.save();
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.arc(tLastS.x, tLastS.y, 11.5, 0, Math.PI * 2);
            ctx.strokeStyle = 'rgba(52, 211, 153, 0.36)';
            ctx.lineWidth = 1.4;
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(tLastS.x, tLastS.y, 7.2, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(16, 185, 129, 0.28)';
            ctx.fill();
            ctx.strokeStyle = '#34d399';
            ctx.lineWidth = 2.2;
            ctx.stroke();
            ctx.restore();
          }
        }

        // 3. Post-impact cue ball spin trajectory ONLY (never double-drawn on aim line)
        const postImpactPts = cPts.slice(hitIdx);
        if (postImpactPts.length >= 2) {
          const postLen = this.drawTaperedPath(
            ctx,
            vp,
            postImpactPts,
            2.0,
            0.88,
            0.12,
            cueSpinColor
          );
          if (traj.cuePath.pocketed || postLen > 0.015) {
            const cLast = postImpactPts[postImpactPts.length - 1];
            const cLastS = worldToScreen(vp, cLast.x, cLast.y);
            this.drawCueEndMarker(
              ctx,
              cLastS,
              traj.cuePath.pocketed,
              cLast.mode
            );
          }
        } else if (traj.cuePath.pocketed) {
          const cLast = cPts[cPts.length - 1];
          const cLastS = worldToScreen(vp, cLast.x, cLast.y);
          this.drawCueEndMarker(ctx, cLastS, true, cLast.mode);
        }

        // 4. Primary solid aim line (Cue ball -> First hit point)
        const preImpactPts =
          hitIdx >= 1
            ? [...cPts.slice(0, hitIdx), ghostWorld]
            : [cPts[0], ghostWorld];
        this.drawPrimaryAimPolyline(ctx, vp, preImpactPts, aimLocked);

        // 5. Clean ghost ball ring at exact real-physics first impact
        const ghostS = worldToScreen(vp, ghostWorld.x, ghostWorld.y);
        this.drawGhostBall(ctx, ghostS, rPx, aimLocked);

        ctx.restore();
        return;
      }

      // Case A2: No object ball struck; check for first real cushion contact
      const bounceIdx =
        traj.cuePath.cushionBounces > 0
          ? this.findFirstCushionBounceIndex(cPts)
          : -1;

      if (bounceIdx > 0) {
        // Post-cushion spin rebound curve
        const postBouncePts = cPts.slice(bounceIdx);
        const postLen = this.drawTaperedPath(
          ctx,
          vp,
          postBouncePts,
          2.0,
          0.88,
          0.12,
          cueSpinColor
        );
        if (traj.cuePath.pocketed || postLen > 0.015) {
          const cLast = postBouncePts[postBouncePts.length - 1];
          const cLastS = worldToScreen(vp, cLast.x, cLast.y);
          this.drawCueEndMarker(ctx, cLastS, traj.cuePath.pocketed, cLast.mode);
        }

        // Primary solid aim line to exact cushion contact + ghost ball
        this.drawPrimaryAimPolyline(ctx, vp, cPts.slice(0, bounceIdx + 1), aimLocked);
        const bounceS = worldToScreen(vp, cPts[bounceIdx].x, cPts[bounceIdx].y);
        this.drawGhostBall(ctx, bounceS, rPx, aimLocked);
      } else {
        // Case A3: Open-table curved path (soft pull stopping short or straight into pocket)
        this.drawTaperedPath(
          ctx,
          vp,
          cPts,
          2.0,
          0.88,
          0.24,
          aimLocked
            ? () => ({ r: 52, g: 211, b: 153, alphaScale: 1.0 })
            : cueSpinColor
        );
        const cLast = cPts[cPts.length - 1];
        const cLastS = worldToScreen(vp, cLast.x, cLast.y);
        this.drawCueEndMarker(ctx, cLastS, traj.cuePath.pocketed, cLast.mode);

        // If a very gentle pull stops before reaching a distant target ball, draw a subtle
        // geometric continuation line & ghost ring so the player never loses sight of their aim!
        if (!traj.cuePath.pocketed && preview && preview.hitKind === 'ball') {
          const ghostS = worldToScreen(vp, preview.ghostPos.x, preview.ghostPos.y);
          const remPx = Math.hypot(ghostS.x - cLastS.x, ghostS.y - cLastS.y);
          if (remPx > rPx * 0.8) {
            ctx.save();
            ctx.setLineDash([4, 5]);
            ctx.lineWidth = 1.15;
            ctx.strokeStyle = aimLocked
              ? 'rgba(52, 211, 153, 0.34)'
              : 'rgba(255, 255, 255, 0.24)';
            ctx.beginPath();
            ctx.moveTo(cLastS.x, cLastS.y);
            ctx.lineTo(ghostS.x, ghostS.y);
            ctx.stroke();
            ctx.restore();
            this.drawGhostBall(ctx, ghostS, rPx, aimLocked);
          }
        } else if (!traj.cuePath.pocketed && aimLocked) {
          const ghostS = worldToScreen(vp, cLast.x, cLast.y);
          this.drawGhostBall(ctx, ghostS, rPx, true);
        }
      }

      ctx.restore();
      return;
    }

    // -------------------------------------------------------------------------
    // Mode B: Clean Classic Solid Aim Guide ('standard' or fallback)
    // -------------------------------------------------------------------------
    if (!preview) {
      return;
    }

    const ghostS = worldToScreen(vp, preview.ghostPos.x, preview.ghostPos.y);
    ctx.save();

    // 1. Subtle short 90° stun tick & solid tapered golden target line when hitting a ball
    if (
      preview.hitKind === 'ball' &&
      preview.targetBallPos &&
      preview.objectDir
    ) {
      if (preview.tangentDir) {
        this.drawStunTangentTick(
          ctx,
          vp,
          preview.ghostPos,
          preview.tangentDir,
          preview.cutAngleDeg,
          showTangentLabel
        );
      }

      const halfL = this.geometry.halfLength;
      const halfW = this.geometry.halfWidth;
      const ox = preview.targetBallPos.x;
      const oy = preview.targetBallPos.y;
      const dx = preview.objectDir.x;
      const dy = preview.objectDir.y;

      // Clip medium-length target line cleanly to playing bounds
      let maxT = 1.05;
      if (Math.abs(dx) > 1e-6) {
        const tx = ((dx > 0 ? halfL : -halfL) - ox) / dx;
        if (tx > 0) maxT = Math.min(maxT, tx);
      }
      if (Math.abs(dy) > 1e-6) {
        const ty = ((dy > 0 ? halfW : -halfW) - oy) / dy;
        if (ty > 0) maxT = Math.min(maxT, ty);
      }

      this.drawTaperedPath(
        ctx,
        vp,
        [
          { x: ox, y: oy },
          { x: ox + dx * maxT, y: oy + dy * maxT },
        ],
        2.1,
        0.90,
        0.16,
        targetBeamColor
      );
    }

    // 2. Crisp solid cue-to-ghost primary aim line
    this.drawPrimaryAimPolyline(
      ctx,
      vp,
      [preview.cuePos, preview.ghostPos],
      aimLocked
    );

    // 3. Clean ghost ball ring (with emerald lock indicator when aimLocked)
    this.drawGhostBall(ctx, ghostS, rPx, aimLocked);

    ctx.restore();
  }

  private drawCueStick(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    state: TableRenderState
  ): void {
    const cueBall = state.balls.find((b) => b.id === 0 && !b.pocketed);
    if (!cueBall) {
      return;
    }

    const cueScreen = worldToScreen(vp, cueBall.position.x, cueBall.position.y);
    // Screen-space angle of aim direction (+Y physics = -Y screen)
    const screenAimAngle = -state.aimAngle;
    // Cue extends backward along -aimDir
    const backAngle = screenAimAngle + Math.PI;

    const pullbackMeters = state.chargePower * 0.24;
    const tipStartPx =
      (this.table.ballRadius + 0.015 + pullbackMeters) * vp.scale;
    const cueLenPx = 1.15 * vp.scale;

    const tipHalfW = Math.max(2.1, 0.0056 * vp.scale);
    const buttHalfW = Math.max(4.4, 0.013 * vp.scale);
    const elevationDeg = state.cueConstraint?.minElevationDeg ?? 0;
    const cueAlpha = state.canStrike === false ? 0.58 : 1;

    // 1. Cue shadow on cloth using fixed world directional offset (bottom-right, matching ball shadows)
    const shadowDx = 3 + Math.min(10, elevationDeg * 0.35);
    const shadowDy = 4.5 + Math.min(12, elevationDeg * 0.45);
    ctx.save();
    ctx.globalAlpha = cueAlpha;
    ctx.translate(cueScreen.x + shadowDx, cueScreen.y + shadowDy);
    ctx.rotate(backAngle);
    ctx.beginPath();
    ctx.moveTo(tipStartPx, -tipHalfW);
    ctx.lineTo(tipStartPx + cueLenPx, -buttHalfW);
    ctx.lineTo(tipStartPx + cueLenPx, buttHalfW);
    ctx.lineTo(tipStartPx, tipHalfW);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.30)';
    ctx.fill();
    ctx.restore();

    // 2. Cue stick body
    ctx.save();
    ctx.globalAlpha = cueAlpha;
    ctx.translate(cueScreen.x, cueScreen.y);
    ctx.rotate(backAngle);

    const drawSegment = (
      x0: number,
      x1: number,
      w0: number,
      w1: number,
      fill: string | CanvasGradient
    ): void => {
      ctx.beginPath();
      ctx.moveTo(x0, -w0);
      ctx.lineTo(x1, -w1);
      ctx.lineTo(x1, w1);
      ctx.lineTo(x0, w0);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    };

    const lerpW = (t: number): number => tipHalfW + (buttHalfW - tipHalfW) * t;

    const tipEnd = tipStartPx + cueLenPx * 0.012;
    const ferruleEnd = tipStartPx + cueLenPx * 0.032;
    const shaftEnd = tipStartPx + cueLenPx * 0.56;
    const collarEnd = tipStartPx + cueLenPx * 0.578;
    const wrapEnd = tipStartPx + cueLenPx * 0.88;
    const buttEnd = tipStartPx + cueLenPx;

    // Blue chalked leather tip
    drawSegment(tipStartPx, tipEnd, tipHalfW * 0.92, tipHalfW, '#2563eb');
    // Ivory ferrule
    drawSegment(tipEnd, ferruleEnd, tipHalfW, lerpW(0.032), '#f1f5f9');
    // Warm tapered maple shaft
    const shaftGrad = ctx.createLinearGradient(0, -buttHalfW, 0, buttHalfW);
    shaftGrad.addColorStop(0, '#f3d9ae');
    shaftGrad.addColorStop(0.5, '#d7ad73');
    shaftGrad.addColorStop(1, '#9e723d');
    drawSegment(ferruleEnd, shaftEnd, lerpW(0.032), lerpW(0.56), shaftGrad);
    // Gold joint collar
    drawSegment(shaftEnd, collarEnd, lerpW(0.56), lerpW(0.578), '#d4a853');
    // Dark ebony / leather wrap
    drawSegment(collarEnd, wrapEnd, lerpW(0.578), lerpW(0.88), '#1c1917');
    // Rosewood butt cap with gold band
    drawSegment(wrapEnd, buttEnd, lerpW(0.88), buttHalfW, '#4a2518');

    ctx.restore();

    // Floating elevation/obstruction pill near the cue shaft when obstructed/elevated
    if (state.cueConstraint && elevationDeg > 1.5) {
      const badgeDist = tipStartPx + Math.min(92, cueLenPx * 0.22);
      const highBallLocked = state.cueConstraint.minPlayableB >= 0;
      const degStr = elevationDeg.toFixed(1);
      const reason = state.cueConstraint.obstructionReason;
      let text: string;
      if (reason === 'ball') {
        text = highBallLocked
          ? `障碍球限高杆 · 抬杆 ${degStr}°`
          : `障碍微抬杆 φ = ${degStr}°`;
      } else if (reason === 'both') {
        text = highBallLocked
          ? `库+球限高杆 · 抬杆 ${degStr}°`
          : `近库+障碍抬杆 φ = ${degStr}°`;
      } else {
        text = highBallLocked
          ? `贴库限高杆 · 抬杆 ${degStr}°`
          : `近库抬杆 φ = ${degStr}°`;
      }

      ctx.save();
      ctx.font =
        '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      const w = ctx.measureText(text).width + 16;
      const h = 22;
      const halfBadgeW = w * 0.5 + 8;
      const bx = Math.max(
        halfBadgeW,
        Math.min(
          Math.max(halfBadgeW, vp.width - halfBadgeW),
          cueScreen.x + Math.cos(backAngle) * badgeDist
        )
      );
      const by = Math.max(
        24,
        Math.min(vp.height - 24, cueScreen.y + Math.sin(backAngle) * badgeDist - 18)
      );

      drawRoundedRect(ctx, bx - w * 0.5, by - h * 0.5, w, h, 11);
      ctx.fillStyle = highBallLocked
        ? 'rgba(159, 18, 57, 0.90)'
        : 'rgba(146, 64, 14, 0.88)';
      ctx.fill();
      ctx.strokeStyle = highBallLocked
        ? 'rgba(251, 113, 133, 0.7)'
        : 'rgba(251, 191, 36, 0.65)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#fffbeb';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx, by + 0.5);
      ctx.restore();
    }
  }

  private drawPocketDropEffects(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    effects: readonly PocketDropEffect[]
  ): void {
    const baseRPx = this.table.ballRadius * vp.scale;

    for (const fx of effects) {
      const p = clamp(fx.progress, 0, 1);
      const isCue = fx.ballId === 0 || fx.group === 'cue';
      const isPowerPot = !isCue && fx.entrySpeed >= 2.2;
      const pocketS = worldToScreen(vp, fx.pocketX, fx.pocketY);
      const startS = worldToScreen(vp, fx.startX, fx.startY);

      // 1. Smooth shrinking ball sink into the dark leather pocket well (first 32% = ~240 ms)
      if (p < 0.32) {
        const tDrop = p / 0.32;
        const eased = 1 - (1 - tDrop) * (1 - tDrop);
        const bx = startS.x + (pocketS.x - startS.x) * eased;
        const by = startS.y + (pocketS.y - startS.y) * eased;
        const br = baseRPx * (1 - 0.52 * eased);
        const isStripe = fx.group === 'stripe' || fx.ballId >= 9;

        ctx.save();
        ctx.globalAlpha = 1 - tDrop * 0.92;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.clip();
        if (isStripe) {
          // Preserve striped ball ivory caps + central color band during drop animation (Fixes P2-3)
          ctx.fillStyle = '#f5f1e6';
          ctx.fillRect(bx - br, by - br, br * 2, br * 2);
          ctx.fillStyle = BALL_COLORS[fx.ballId] ?? '#94a3b8';
          ctx.fillRect(bx - br, by - br * 0.48, br * 2, br * 0.96);
        } else {
          ctx.fillStyle = BALL_COLORS[fx.ballId] ?? '#f5f2e9';
          ctx.fillRect(bx - br, by - br, br * 2, br * 2);
        }
        ctx.restore();

        ctx.save();
        ctx.globalAlpha = 1 - tDrop * 0.92;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
        ctx.restore();
      }

      // 2. Velocity-scaled expanding shock-ring around pocket mouth (0 -> 65%)
      if (p < 0.68) {
        const tRing = p / 0.68;
        const eased = 1 - Math.pow(1 - tRing, 3);
        const ringBase = baseRPx * 1.15;
        const ringExpand = baseRPx * (isPowerPot ? 2.1 : 1.35);
        const ringR = ringBase + ringExpand * eased;
        const ringAlpha = (1 - tRing) * (isPowerPot ? 0.95 : 0.72);

        ctx.save();
        ctx.beginPath();
        ctx.arc(pocketS.x, pocketS.y, ringR, 0, Math.PI * 2);
        ctx.strokeStyle = isCue
          ? `rgba(251, 113, 133, ${ringAlpha.toFixed(3)})`
          : isPowerPot
            ? `rgba(250, 204, 21, ${ringAlpha.toFixed(3)})`
            : `rgba(52, 211, 153, ${ringAlpha.toFixed(3)})`;
        ctx.lineWidth = isPowerPot ? 3.2 - 1.6 * tRing : 2.2 - 1.0 * tRing;
        ctx.stroke();

        // Secondary crisp inner emerald ring on high-speed power pots
        if (isPowerPot && tRing < 0.75) {
          const t2 = tRing / 0.75;
          const r2 = ringBase * 0.95 + baseRPx * 1.15 * t2;
          ctx.beginPath();
          ctx.arc(pocketS.x, pocketS.y, r2, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(52, 211, 153, ${((1 - t2) * 0.78).toFixed(3)})`;
          ctx.lineWidth = 1.8;
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3. Clean rising micro-badge near the pocket (0 -> 100%)
      const labelAlpha =
        p < 0.14 ? p / 0.14 : p > 0.65 ? (1 - p) / 0.35 : 1;
      if (labelAlpha > 0.02) {
        const label = isCue
          ? '白球洗袋'
          : fx.ballId === 8
            ? isPowerPot
              ? '💥 爆袋 黑8'
              : '黑8 进袋'
            : isPowerPot
              ? `💥 爆袋 ${fx.ballId}号`
              : `${fx.ballId}号 进袋`;

        // Push slightly inward toward table center so corner badges stay inside viewport
        const inwardX = fx.pocketX > 0 ? -24 : fx.pocketX < 0 ? 24 : 0;
        const inwardY = fx.pocketY > 0 ? 22 : -22;
        const risePx = -18 * (1 - Math.pow(1 - p, 2));

        ctx.save();
        ctx.globalAlpha = clamp(labelAlpha, 0, 1);
        ctx.font =
          '700 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        const w = ctx.measureText(label).width + 14;
        const h = 20;
        const cx = clamp(pocketS.x + inwardX, w * 0.5 + 8, vp.width - w * 0.5 - 8);
        const cy = clamp(pocketS.y + inwardY + risePx, h * 0.5 + 8, vp.height - h * 0.5 - 8);

        drawRoundedRect(ctx, cx - w * 0.5, cy - h * 0.5, w, h, 10);
        ctx.fillStyle = isCue
          ? 'rgba(136, 19, 55, 0.90)'
          : isPowerPot
            ? 'rgba(146, 64, 14, 0.92)'
            : 'rgba(6, 78, 59, 0.90)';
        ctx.fill();
        ctx.strokeStyle = isCue
          ? 'rgba(251, 113, 133, 0.80)'
          : isPowerPot
            ? 'rgba(250, 204, 21, 0.88)'
            : 'rgba(52, 211, 153, 0.78)';
        ctx.lineWidth = 1.1;
        ctx.stroke();

        ctx.fillStyle = '#f8fafc';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, cx, cy + 0.5);
        ctx.restore();
      }
    }
  }

  private drawBanner(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    text: string
  ): void {
    ctx.save();
    ctx.font =
      '600 12px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    const w = ctx.measureText(text).width + 24;
    const h = 28;
    const x = vp.width * 0.5 - w * 0.5;
    const y = 12;

    drawRoundedRect(ctx, x, y, w, h, 14);
    ctx.fillStyle = 'rgba(9, 14, 19, 0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(212, 168, 83, 0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, vp.width * 0.5, y + h * 0.5 + 0.5);
    ctx.restore();
  }
}
