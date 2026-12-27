import type { TableConfig } from '../config/tableConfig.js';
import type { TableGeometry } from '../physics/types.js';
import { BALL_COLORS, renderBall2D } from './ballRenderer.js';
import {
  worldToScreen,
  type BallTrailMap,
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
        this.drawTrailMap(ctx, vp, state.comparisonTrails, true);
      }
      this.drawTrailMap(ctx, vp, state.currentTrails, false);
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
    calledPocket: import('../physics/types.js').PocketId | null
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
    isComparison: boolean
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
      if (ballId === 0) {
        // Batch contiguous sliding/rolling segments to minimize Canvas stroke calls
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

  private drawAimGuides(
    ctx: CanvasRenderingContext2D,
    vp: TableViewport,
    state: TableRenderState
  ): void {
    const preview = state.aimPreview;
    const traj =
      state.aimGuideMode === 'pro-tangent' ? (state.trajectoryPreview ?? null) : null;
    const rPx = this.table.ballRadius * vp.scale;

    // -------------------------------------------------------------------------
    // Mode A: Full Real-Physics Long Spin Trajectory Preview ('pro-tangent')
    // Shows curved cue-ball path (follow/draw/swerve/English rebounds) AND
    // full struck target-ball path (including throw & cushion rebounds)
    // -------------------------------------------------------------------------
    if (traj && traj.cuePath.points.length >= 2) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // 1. Subtle 90° stun reference line at impact so follow/draw deviation is obvious
      if (preview && preview.hitKind === 'ball' && preview.tangentDir) {
        const ghostS = worldToScreen(vp, preview.ghostPos.x, preview.ghostPos.y);
        const tanEnd = worldToScreen(
          vp,
          preview.ghostPos.x + preview.tangentDir.x * 0.42,
          preview.ghostPos.y + preview.tangentDir.y * 0.42
        );
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.34)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(ghostS.x, ghostS.y);
        ctx.lineTo(tanEnd.x, tanEnd.y);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.font =
          '500 10px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        ctx.fillStyle = 'rgba(203, 213, 225, 0.72)';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const cutTxt =
          preview.cutAngleDeg !== null
            ? `90°切线 · 切角 ${preview.cutAngleDeg.toFixed(1)}°`
            : '90°切线';
        ctx.fillText(cutTxt, tanEnd.x + 5, tanEnd.y);
      }

      // 2. Struck target ball long predicted trajectory (golden-amber)
      if (traj.targetPath && traj.targetPath.points.length >= 2) {
        const tPts = traj.targetPath.points;
        ctx.setLineDash([8, 4]);
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.92)';
        ctx.beginPath();
        for (let i = 0; i < tPts.length; i++) {
          const s = worldToScreen(vp, tPts[i].x, tPts[i].y);
          if (i === 0) {
            ctx.moveTo(s.x, s.y);
          } else {
            ctx.lineTo(s.x, s.y);
          }
        }
        ctx.stroke();

        // End marker for target ball (emerald-gold ring if predicted to pocket!)
        const tLast = tPts[tPts.length - 1];
        const tLastS = worldToScreen(vp, tLast.x, tLast.y);
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(tLastS.x, tLastS.y, traj.targetPath.pocketed ? 6.5 : 3.5, 0, Math.PI * 2);
        if (traj.targetPath.pocketed) {
          ctx.fillStyle = 'rgba(16, 185, 129, 0.28)';
          ctx.fill();
          ctx.strokeStyle = '#34d399';
          ctx.lineWidth = 2;
          ctx.stroke();
        } else {
          ctx.fillStyle = 'rgba(250, 204, 21, 0.95)';
          ctx.fill();
        }
      }

      // 3. Cue ball long predicted trajectory (cyan while sliding/curving, white while pure rolling)
      const cPts = traj.cuePath.points;
      ctx.setLineDash([7, 4]);
      ctx.lineWidth = 2.3;
      let segStart = 0;
      while (segStart < cPts.length - 1) {
        const isSlide = cPts[segStart + 1].mode === 'sliding';
        let segEnd = segStart + 1;
        while (
          segEnd < cPts.length - 1 &&
          (cPts[segEnd + 1].mode === 'sliding') === isSlide
        ) {
          segEnd++;
        }
        ctx.strokeStyle = isSlide
          ? 'rgba(56, 189, 248, 0.95)'
          : 'rgba(241, 245, 249, 0.85)';
        ctx.beginPath();
        const p0 = worldToScreen(vp, cPts[segStart].x, cPts[segStart].y);
        ctx.moveTo(p0.x, p0.y);
        for (let i = segStart + 1; i <= segEnd; i++) {
          const p = worldToScreen(vp, cPts[i].x, cPts[i].y);
          ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
        segStart = segEnd;
      }

      // End marker for cue ball (rose warning ring if predicted to scratch!)
      const cLast = cPts[cPts.length - 1];
      const cLastS = worldToScreen(vp, cLast.x, cLast.y);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(cLastS.x, cLastS.y, traj.cuePath.pocketed ? 6.5 : 3.5, 0, Math.PI * 2);
      if (traj.cuePath.pocketed) {
        ctx.fillStyle = 'rgba(244, 63, 94, 0.30)';
        ctx.fill();
        ctx.strokeStyle = '#fb7185';
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        ctx.fillStyle = '#38bdf8';
        ctx.fill();
      }

      // 4. Translucent ghost ball at exact first impact point
      const ghostWorld = traj.firstHitGhostPos ?? preview?.ghostPos ?? null;
      if (ghostWorld) {
        const ghostS = worldToScreen(vp, ghostWorld.x, ghostWorld.y);
        ctx.beginPath();
        ctx.arc(ghostS.x, ghostS.y, rPx, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.11)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }

      ctx.restore();
      return;
    }

    // -------------------------------------------------------------------------
    // Mode B: Extended Geometric Aim Guide ('standard' or fallback)
    // -------------------------------------------------------------------------
    if (!preview) {
      return;
    }

    const cueS = worldToScreen(vp, preview.cuePos.x, preview.cuePos.y);
    const ghostS = worldToScreen(vp, preview.ghostPos.x, preview.ghostPos.y);

    ctx.save();

    // 1. Primary dashed cue-to-ghost aim line
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.74)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(cueS.x, cueS.y);
    ctx.lineTo(ghostS.x, ghostS.y);
    ctx.stroke();

    // 2. Translucent ghost ball ring at exact impact position
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(ghostS.x, ghostS.y, rPx, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.11)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.68)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // 3. Extended object-ball line of centers & cue-ball tangent line
    if (
      preview.hitKind === 'ball' &&
      preview.targetBallPos &&
      preview.objectDir
    ) {
      const halfL = this.geometry.halfLength;
      const halfW = this.geometry.halfWidth;
      const ox = preview.targetBallPos.x;
      const oy = preview.targetBallPos.y;
      const dx = preview.objectDir.x;
      const dy = preview.objectDir.y;

      // Clip extended target line cleanly to playing bounds (up to 1.35 m)
      let maxT = 1.35;
      if (Math.abs(dx) > 1e-6) {
        const tx = ((dx > 0 ? halfL : -halfL) - ox) / dx;
        if (tx > 0) maxT = Math.min(maxT, tx);
      }
      if (Math.abs(dy) > 1e-6) {
        const ty = ((dy > 0 ? halfW : -halfW) - oy) / dy;
        if (ty > 0) maxT = Math.min(maxT, ty);
      }

      const objStart = worldToScreen(vp, ox, oy);
      const objEnd = worldToScreen(vp, ox + dx * maxT, oy + dy * maxT);

      ctx.strokeStyle = 'rgba(253, 224, 71, 0.90)';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(objStart.x, objStart.y);
      ctx.lineTo(objEnd.x, objEnd.y);
      ctx.stroke();

      ctx.fillStyle = 'rgba(253, 224, 71, 0.95)';
      ctx.beginPath();
      ctx.arc(objEnd.x, objEnd.y, 3.0, 0, Math.PI * 2);
      ctx.fill();

      if (preview.tangentDir) {
        const tanLen = 0.55;
        const tEnd = worldToScreen(
          vp,
          preview.ghostPos.x + preview.tangentDir.x * tanLen,
          preview.ghostPos.y + preview.tangentDir.y * tanLen
        );
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(ghostS.x, ghostS.y);
        ctx.lineTo(tEnd.x, tEnd.y);
        ctx.stroke();
      }
    }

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

    ctx.save();
    ctx.translate(cueScreen.x, cueScreen.y);
    ctx.rotate(backAngle);

    // 1. Cue shadow on cloth (offsets slightly more when elevated over a rail)
    const shadowShift = 3.5 + Math.min(12, elevationDeg * 0.45);
    ctx.save();
    ctx.translate(0, shadowShift);
    ctx.beginPath();
    ctx.moveTo(tipStartPx, -tipHalfW);
    ctx.lineTo(tipStartPx + cueLenPx, -buttHalfW);
    ctx.lineTo(tipStartPx + cueLenPx, buttHalfW);
    ctx.lineTo(tipStartPx, tipHalfW);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.30)';
    ctx.fill();
    ctx.restore();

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
      const bx = Math.max(
        78,
        Math.min(vp.width - 78, cueScreen.x + Math.cos(backAngle) * badgeDist)
      );
      const by = Math.max(
        24,
        Math.min(vp.height - 24, cueScreen.y + Math.sin(backAngle) * badgeDist - 18)
      );
      const highBallLocked = state.cueConstraint.minPlayableB >= 0;
      const text = highBallLocked
        ? `贴库限高杆 · 抬杆 ${elevationDeg.toFixed(1)}°`
        : `近库抬杆 φ = ${elevationDeg.toFixed(1)}°`;

      ctx.save();
      ctx.font =
        '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      const w = ctx.measureText(text).width + 16;
      const h = 22;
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
