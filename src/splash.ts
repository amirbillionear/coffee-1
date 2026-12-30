import {
  POUR_SPLASH_URL,
  SPLASH_DURATION,
  SPLASH_RING_KNOTS,
  clamp,
  evalKnots,
  lerp,
  seg,
  smooth,
} from './oatConfig';

interface PathPoint {
  x: number;
  y: number;
  nx: number;
  ny: number;
  w: number;
}

interface TailDrop {
  u: number;
  v: number;
  s: number;
  j: number;
}

interface RingDrop {
  a: number;
  v: number;
  s: number;
  d: number;
}

interface GlossBand {
  scale: number;
  shift: number;
  color: string;
  shadow?: boolean;
}

const GLOSS_BANDS: readonly GlossBand[] = [
  { scale: 1.0, shift: 0.0, color: '#8A4F22', shadow: true },
  { scale: 0.86, shift: -0.03, color: '#C98340' },
  { scale: 0.5, shift: -0.1, color: '#E3A764' },
  { scale: 0.14, shift: -0.24, color: 'rgba(255,236,206,0.92)' },
];

const PHI0 = -Math.PI / 2 - 0.7;
const U0 = -1.2;
const UEND = 3.05 * Math.PI + 0.4;

function makeSeededRandom(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

function drawBlob(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  s: number,
  angle: number,
): void {
  if (s <= 0.3) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.ellipse(0, 0, 1.35 * s, s, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#C98340';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(-0.3 * s, -0.32 * s, 0.28 * s, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,236,206,0.85)';
  ctx.fill();
  ctx.restore();
}

function drawGlossyOpenBand(
  ctx: CanvasRenderingContext2D,
  pts: PathPoint[],
  maxW: number,
): void {
  if (pts.length < 2) return;
  for (const band of GLOSS_BANDS) {
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const off = p.w * (band.shift + 0.5 * band.scale);
      const x = p.x + p.nx * off;
      const y = p.y + p.ny * off;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      const off = p.w * (band.shift - 0.5 * band.scale);
      ctx.lineTo(p.x + p.nx * off, p.y + p.ny * off);
    }
    ctx.closePath();
    ctx.fillStyle = band.color;
    if (band.shadow) {
      ctx.shadowBlur = 0.35 * maxW;
      ctx.shadowColor = 'rgba(0,0,0,0.35)';
    }
    ctx.fill();
    ctx.restore();
  }
}

function drawGlossyClosedBand(
  ctx: CanvasRenderingContext2D,
  pts: PathPoint[],
  maxW: number,
): void {
  const n = pts.length;
  if (n < 3) return;
  for (const band of GLOSS_BANDS) {
    ctx.save();
    ctx.beginPath();
    // Outer loop
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const off = p.w * (band.shift + 0.5 * band.scale);
      const x = p.x + p.nx * off;
      const y = p.y + p.ny * off;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    // Inner loop (reversed for evenodd ring fill)
    for (let i = n - 1; i >= 0; i--) {
      const p = pts[i];
      const off = p.w * (band.shift - 0.5 * band.scale);
      const x = p.x + p.nx * off;
      const y = p.y + p.ny * off;
      if (i === n - 1) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = band.color;
    if (band.shadow) {
      ctx.shadowBlur = 0.35 * maxW;
      ctx.shadowColor = 'rgba(0,0,0,0.35)';
    }
    ctx.fill('evenodd');
    ctx.restore();
  }
}

function computeNormals(pts: PathPoint[], closed: boolean): void {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const prev = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)];
    const next = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    // Outward normal
    pts[i].nx = -dy / len;
    pts[i].ny = dx / len;
  }
}

export interface SplashController {
  destroy: () => void;
}

export function startSplash(
  canvas: HTMLCanvasElement,
  onHandOff: () => void,
  onComplete: () => void,
): SplashController {
  const ctx = canvas.getContext('2d');
  const layerCanvas = document.createElement('canvas');
  const layerCtx = layerCanvas.getContext('2d');

  if (!ctx || !layerCtx) {
    onHandOff();
    onComplete();
    return { destroy: () => {} };
  }

  document.documentElement.classList.add('splash-lock');

  const rnd = makeSeededRandom(7);
  const tailDrops: TailDrop[] = [];
  for (let i = 0; i < 12; i++) {
    tailDrops.push({
      u: rnd() * 1.4,
      v: 0.3 + rnd() * 0.7,
      s: 0.05 + rnd() * 0.08,
      j: rnd() - 0.5,
    });
  }
  const ringDrops: RingDrop[] = [];
  for (let i = 0; i < 34; i++) {
    ringDrops.push({
      a: rnd() * Math.PI * 2,
      v: 0.25 + rnd() * 0.6,
      s: 0.06 + rnd() * 0.12,
      d: rnd() * 0.25,
    });
  }

  const pourImg = new Image();
  pourImg.crossOrigin = 'anonymous';
  pourImg.decoding = 'async';
  let pourLoaded = false;
  pourImg.onload = () => {
    pourLoaded = true;
  };
  pourImg.src = POUR_SPLASH_URL;

  let rafId = 0;
  let startMs = -1;
  let handedOff = false;
  let destroyed = false;
  let bgCleared = false;
  let lastW = 0;
  let lastH = 0;
  let lastDpr = 1;

  const resizeBuffers = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = window.innerWidth;
    const H = window.innerHeight;
    if (W !== lastW || H !== lastH || dpr !== lastDpr) {
      lastW = W;
      lastH = H;
      lastDpr = dpr;
      const bw = Math.max(1, Math.round(W * dpr));
      const bh = Math.max(1, Math.round(H * dpr));
      canvas.width = bw;
      canvas.height = bh;
      layerCanvas.width = bw;
      layerCanvas.height = bh;
    }
    return { W, H, dpr };
  };

  const render = (t: number) => {
    const { W, H, dpr } = resizeBuffers();
    const cx = W * 0.5;
    const cy = H * 0.5;
    const diag = Math.hypot(W, H) * 0.5;
    const Rd = Math.min(Math.max(W * 0.06, Math.min(W, H) * 0.09), Math.min(W, H) * 0.11);

    const R =
      t < 1.16 ? 1.5 * Rd : Math.max(1.5 * Rd, evalKnots(t, SPLASH_RING_KNOTS) * diag);
    const ringW =
      t < 1.16
        ? 0
        : lerp(0.5 * Rd, diag * lerp(0.12, 0.19, seg(t, 1.24, 1.9)), seg(t, 1.16, 1.24));
    const S = R / (1.5 * Rd);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // 1. Dark screen with expanding cutout
    const bgA = 1 - smooth(seg(t, 1.22, 1.55));
    if (bgA > 0.002) {
      layerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      layerCtx.globalCompositeOperation = 'source-over';
      layerCtx.clearRect(0, 0, W, H);
      layerCtx.fillStyle = '#1C130E';
      layerCtx.fillRect(0, 0, W, H);

      const vig = layerCtx.createRadialGradient(cx, cy, 0.3 * diag, cx, cy, diag);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(0,0,0,0.35)');
      layerCtx.fillStyle = vig;
      layerCtx.fillRect(0, 0, W, H);

      if (t >= 1.16) {
        const cutR = Math.max(0, R - ringW * 0.3);
        layerCtx.globalCompositeOperation = 'destination-out';
        layerCtx.fillStyle = '#000';
        layerCtx.beginPath();
        layerCtx.arc(cx, cy, cutR, 0, Math.PI * 2);
        layerCtx.fill();
      }

      if (bgA < 1) {
        layerCtx.globalCompositeOperation = 'destination-out';
        layerCtx.fillStyle = `rgba(0,0,0,${1 - bgA})`;
        layerCtx.fillRect(0, 0, W, H);
      }

      layerCtx.globalCompositeOperation = 'source-over';
      ctx.drawImage(layerCanvas, 0, 0, W, H);
    }

    // 2. Central amber coffee drop
    const dropA = smooth(seg(t, 0, 0.25)) * (1 - smooth(seg(t, 1.16, 1.26)));
    if (dropA > 0.005) {
      ctx.save();
      ctx.globalAlpha = dropA;
      if (t < 0.25) {
        const blurPx = (1 - t / 0.25) * 10;
        ctx.filter = `blur(${blurPx.toFixed(2)}px)`;
      }
      ctx.beginPath();
      ctx.arc(cx, cy, Rd, 0, Math.PI * 2);
      ctx.clip();

      ctx.fillStyle = '#D98A3E';
      ctx.fillRect(cx - Rd - 2, cy - Rd - 2, Rd * 2 + 4, Rd * 2 + 4);

      if (pourLoaded && pourImg.naturalHeight > 0) {
        const dh = 2.5 * Rd;
        const dw = (pourImg.naturalWidth / pourImg.naturalHeight) * dh;
        ctx.save();
        ctx.globalAlpha = dropA * 0.7;
        ctx.drawImage(pourImg, cx - 0.25 * dw, cy - 0.5 * dh, dw, dh);
        ctx.restore();
      }

      const shade = ctx.createRadialGradient(
        cx - 0.3 * Rd,
        cy - 0.35 * Rd,
        0.1 * Rd,
        cx,
        cy,
        Rd,
      );
      shade.addColorStop(0, 'rgba(255,205,140,0.25)');
      shade.addColorStop(0.75, 'rgba(214,138,62,0.35)');
      shade.addColorStop(1, 'rgba(150,80,30,0.75)');
      ctx.fillStyle = shade;
      ctx.fillRect(cx - Rd - 2, cy - Rd - 2, Rd * 2 + 4, Rd * 2 + 4);

      ctx.filter = 'none';
      ctx.globalAlpha = dropA * 0.8;
      ctx.strokeStyle = 'rgba(255,226,180,0.7)';
      ctx.lineWidth = Math.max(1, 0.04 * Rd);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, Rd * 0.94, 0.95 * Math.PI, 1.6 * Math.PI);
      ctx.stroke();
      ctx.restore();
    }

    // 3. Spiral stream
    const spR = (u: number) => Rd * (1.45 + 3.4 * Math.exp(-u / 1.5)) * S;
    const thick = 1 + 0.55 * seg(t, 1.0, 1.2);
    const spW = (u: number) =>
      Rd * (0.16 + 0.4 * smooth((u - 0.8 * Math.PI - 0.4) / (1.6 * Math.PI))) * thick * Math.pow(S, 0.55);

    const head =
      t < 0.42
        ? U0
        : t < 0.52
          ? lerp(U0, 0, seg(t, 0.42, 0.52))
          : UEND * Math.pow(seg(t, 0.52, 1.18), 1.1);
    const tailU = lerp(U0, 1.1 * Math.PI + 0.4, smooth(seg(t, 0.95, 1.35)));
    const streamA = 1 - smooth(seg(t, 1.24, 1.5));

    if (streamA > 0.005 && head > tailU + 0.02) {
      const span = head - tailU;
      const steps = Math.max(10, Math.ceil(span / 0.03));
      const pts: PathPoint[] = [];
      let maxW = 1;
      const tailMoving = tailU > U0 + 0.001;

      for (let i = 0; i <= steps; i++) {
        const u = tailU + (span * i) / steps;
        const phi = PHI0 - u;
        const r = spR(u);
        const tailTaper = tailMoving ? smooth((u - tailU) / 0.5) : 1;
        const headTaper = 0.75 + 0.25 * smooth((head - u) / 0.25);
        const taper = Math.max(0.35, tailTaper * headTaper);
        const w = spW(u) * taper;
        if (w > maxW) maxW = w;
        pts.push({
          x: cx + Math.cos(phi) * r,
          y: cy + Math.sin(phi) * r,
          nx: 0,
          ny: 0,
          w,
        });
      }

      computeNormals(pts, false);

      ctx.save();
      ctx.globalAlpha = streamA;
      drawGlossyOpenBand(ctx, pts, maxW);
      const hp = pts[pts.length - 1];
      const hPrev = pts[Math.max(0, pts.length - 2)];
      const hAngle = Math.atan2(hp.y - hPrev.y, hp.x - hPrev.x);
      drawBlob(ctx, hp.x, hp.y, hp.w * 0.55, hAngle);
      ctx.restore();
    }

    // 4. Tail drops
    if (t >= 0.95 && t <= 1.55) {
      const k = seg(t, 0.95, 1.5);
      for (const td of tailDrops) {
        const ang = PHI0 - td.u + 0.3 * td.j;
        const r = spR(td.u) + Rd * td.v * 2.5 * k;
        const dx = cx + Math.cos(ang) * r;
        const dy = cy + Math.sin(ang) * r + 1.6 * Rd * k * k;
        const size = Rd * td.s * (1 - 0.6 * k);
        drawBlob(ctx, dx, dy, size, ang + Math.PI * 0.5);
      }
    }

    // 5. Burst ring (from 1.12 s)
    if (t >= 1.12) {
      const ringA = smooth(seg(t, 1.12, 1.16));
      if (ringA > 0.005) {
        const count = 140;
        const baseW = Math.max(0.5 * Rd, ringW);
        const pts: PathPoint[] = [];
        let maxW = 1;
        for (let i = 0; i < count; i++) {
          const phi = (i / count) * Math.PI * 2;
          const r =
            R * (1 + 0.05 * Math.sin(3 * phi + 5 * t) + 0.025 * Math.sin(5 * phi - 3.2 * t));
          const w = baseW * (1 + 0.22 * Math.sin(2 * phi + 1.3 + 2 * t));
          if (w > maxW) maxW = w;
          pts.push({
            x: cx + Math.cos(phi) * r,
            y: cy + Math.sin(phi) * r,
            nx: 0,
            ny: 0,
            w,
          });
        }
        computeNormals(pts, true);
        // Ensure normals point outward from center
        const p0 = pts[0];
        if ((p0.x - cx) * p0.nx + (p0.y - cy) * p0.ny < 0) {
          for (const p of pts) {
            p.nx = -p.nx;
            p.ny = -p.ny;
          }
        }
        ctx.save();
        ctx.globalAlpha = ringA;
        drawGlossyClosedBand(ctx, pts, maxW);
        ctx.restore();
      }
    }

    // 6. Ring drops
    if (t >= 1.2) {
      for (const rd of ringDrops) {
        const k = clamp((t - 1.2 - 0.5 * rd.d) / 0.7, 0, 1);
        if (k <= 0 || k >= 1) continue;
        const r = R + ringW * 0.5 + diag * rd.v * k * 0.6;
        const dx = cx + Math.cos(rd.a) * r;
        const dy = cy + Math.sin(rd.a) * r;
        const size = Rd * rd.s * (1 - 0.5 * k) * Math.pow(S, 0.3);
        drawBlob(ctx, dx, dy, size, rd.a);
      }
    }
  };

  const tick = (now: number) => {
    if (destroyed) return;
    if (startMs < 0) startMs = now;
    if (!bgCleared) {
      canvas.style.background = 'transparent';
      bgCleared = true;
    }

    const t = (now - startMs) / 1000;
    render(Math.min(t, SPLASH_DURATION));

    if (!handedOff && t > 1.16) {
      handedOff = true;
      onHandOff();
    }

    if (t >= SPLASH_DURATION) {
      document.documentElement.classList.remove('splash-lock');
      onComplete();
      return;
    }
    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);

  return {
    destroy: () => {
      destroyed = true;
      cancelAnimationFrame(rafId);
      document.documentElement.classList.remove('splash-lock');
    },
  };
}
