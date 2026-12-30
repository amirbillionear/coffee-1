import * as THREE from 'three';
import {
  ASSETS,
  STILL_START_URL,
  TAG_BARS,
  clamp,
  eout,
  lerp,
  seg,
  smooth,
} from './oatConfig';

const FPS = 25;
const TOTAL_FRAMES = 130;
const INTRO_END = 0.84;
const LRU_MAX = 14;
const RIB_SQ = 0.62;

const VS_SRC = `
attribute vec2 pos;
attribute vec2 uv;
varying vec2 v;
void main() {
  v = uv;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const FS_SRC = `
precision mediump float;
uniform sampler2D tex;
varying vec2 v;
void main() {
  vec3 c = texture2D(tex, v).rgb;
  float m = max(c.r, c.b);
  float a = 1.0 - smoothstep(0.06, 0.32, c.g - m);
  c.g = min(c.g, min(m * 0.96, (c.r + c.b) * 0.5 + 0.05));
  gl_FragColor = vec4(c * a, a);
}
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  src: string,
): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

interface TagRuntime {
  def: (typeof TAG_BARS)[number];
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  posAttr: THREE.BufferAttribute;
  uvAttr: THREE.BufferAttribute;
  mat: THREE.MeshBasicMaterial;
  tex: THREE.CanvasTexture;
}

export interface FilmController {
  resize: (navHeight: number) => void;
  startIntro: () => void;
  getIntroTime: () => number;
  drawFilm: (ft: number, q: number) => void;
  updateTags: (reelT: number) => void;
  applyDiveStyle: (dv: number) => void;
  destroy: () => void;
}

interface FilmEngineOptions {
  filmCanvas: HTMLCanvasElement;
  streamCanvas: HTMLCanvasElement;
  ribCanvas: HTMLCanvasElement;
  reducedMotion: boolean;
  onFrameCached: () => void;
}

function isSoftwareGl(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

export function createFilmEngine(opts: FilmEngineOptions): FilmController {
  const { filmCanvas, streamCanvas, ribCanvas, reducedMotion, onFrameCached } = opts;
  const softGl = isSoftwareGl();

  // ---- Chroma-key WebGL setup ----
  const gl = filmCanvas.getContext('webgl', {
    alpha: true,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true,
    antialias: false,
  });

  const streamCtx = streamCanvas.getContext('2d');

  let program: WebGLProgram | null = null;
  let tex: WebGLTexture | null = null;
  let posBuf: WebGLBuffer | null = null;
  let uvBuf: WebGLBuffer | null = null;
  let uvLoc = -1;
  let posLoc = -1;

  if (gl) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, VS_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FS_SRC);
    if (vs && fs) {
      program = gl.createProgram();
      if (program) {
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
          gl.useProgram(program);
          posLoc = gl.getAttribLocation(program, 'pos');
          uvLoc = gl.getAttribLocation(program, 'uv');

          posBuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
          gl.bufferData(
            gl.ARRAY_BUFFER,
            new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
            gl.STATIC_DRAW,
          );
          gl.enableVertexAttribArray(posLoc);
          gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

          uvBuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
          gl.bufferData(
            gl.ARRAY_BUFFER,
            new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]),
            gl.DYNAMIC_DRAW,
          );
          gl.enableVertexAttribArray(uvLoc);
          gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 0, 0);

          tex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        }
      }
    }
  }

  // ---- Start still ----
  const startStill = new Image();
  startStill.crossOrigin = 'anonymous';
  startStill.decoding = 'async';
  let startStillReady = false;
  startStill.onload = () => {
    startStillReady = true;
    onFrameCached();
  };
  startStill.src = STILL_START_URL;

  // ---- Frame cache (hidden 2x2 video + JPEG blobs + LRU ImageBitmap) ----
  const blobCache = new Map<number, Blob>();
  const bitmapCache = new Map<number, ImageBitmap>();
  const decoding = new Set<number>();
  let destroyed = false;
  let videoEl: HTMLVideoElement | null = null;
  let lastMediaW = 1920;
  let lastMediaH = 1080;
  let lastDrawnFt = 0;
  let lastDrawnQ = 0;
  let lastDrawnSource: TexImageSource | null = null;
  let lastDrawnKey = '';
  let lastStreamCleared = false;
  let lastTagTime = -1;
  let lastTagShift = -999;
  let lastDiveStr = '';
  let vortexShift = 0;
  let introTime = reducedMotion ? INTRO_END : 0;
  let introStarted = false;
  let introPlaying = false;
  let introStartMs = 0;
  let introWaitTimer = 0;
  let introRaf = 0;

  const touchBitmap = (idx: number, bmp: ImageBitmap) => {
    if (bitmapCache.has(idx)) {
      bitmapCache.delete(idx);
    }
    bitmapCache.set(idx, bmp);
    while (bitmapCache.size > LRU_MAX) {
      const oldestKey = bitmapCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldBmp = bitmapCache.get(oldestKey);
      bitmapCache.delete(oldestKey);
      oldBmp?.close();
    }
  };

  const requestDecode = (idx: number) => {
    if (bitmapCache.has(idx) || decoding.has(idx)) return;
    const blob = blobCache.get(idx);
    if (!blob || typeof createImageBitmap === 'undefined') return;
    decoding.add(idx);
    createImageBitmap(blob)
      .then((bmp) => {
        decoding.delete(idx);
        if (destroyed) {
          bmp.close();
          return;
        }
        touchBitmap(idx, bmp);
        onFrameCached();
      })
      .catch(() => {
        decoding.delete(idx);
      });
  };

  const getBestSource = (targetIdx: number): TexImageSource | null => {
    if (bitmapCache.has(targetIdx)) {
      const bmp = bitmapCache.get(targetIdx)!;
      touchBitmap(targetIdx, bmp);
      return bmp;
    }
    if (blobCache.has(targetIdx)) {
      requestDecode(targetIdx);
    }
    // Look for nearest cached bitmap first
    let bestBmpIdx = -1;
    let bestBmpDist = Infinity;
    for (const k of bitmapCache.keys()) {
      const d = Math.abs(k - targetIdx);
      if (d < bestBmpDist) {
        bestBmpDist = d;
        bestBmpIdx = k;
      }
    }
    if (bestBmpIdx !== -1) {
      // Also kick off decode for nearest blob if it's closer than bestBmp
      let bestBlobIdx = -1;
      let bestBlobDist = bestBmpDist;
      for (const k of blobCache.keys()) {
        const d = Math.abs(k - targetIdx);
        if (d < bestBlobDist) {
          bestBlobDist = d;
          bestBlobIdx = k;
        }
      }
      if (bestBlobIdx !== -1) {
        requestDecode(bestBlobIdx);
      }
      return bitmapCache.get(bestBmpIdx)!;
    }
    // Check if any blob exists to decode
    let nearestBlob = -1;
    let nearestDist = Infinity;
    for (const k of blobCache.keys()) {
      const d = Math.abs(k - targetIdx);
      if (d < nearestDist) {
        nearestDist = d;
        nearestBlob = k;
      }
    }
    if (nearestBlob !== -1) {
      requestDecode(nearestBlob);
    }
    if (startStillReady) return startStill;
    return null;
  };

  const captureVideoToCache = () => {
    if (reducedMotion || destroyed) return;

    const vid = document.createElement('video');
    vid.crossOrigin = 'anonymous';
    vid.muted = true;
    vid.playsInline = true;
    vid.setAttribute('playsinline', '');
    vid.setAttribute('muted', '');
    vid.preload = 'auto';
    vid.style.position = 'fixed';
    vid.style.left = '-10px';
    vid.style.top = '-10px';
    vid.style.width = '2px';
    vid.style.height = '2px';
    vid.style.opacity = '0.001';
    vid.style.pointerEvents = 'none';
    vid.src = ASSETS.filmMp4;
    document.body.appendChild(vid);
    videoEl = vid;

    const grabCanvas = document.createElement('canvas');
    const grabCtx = grabCanvas.getContext('2d');
    let grabbing = false;
    let fillStarted = false;

    const grabFrame = (mediaTime: number) => {
      if (destroyed || !grabCtx || vid.videoWidth === 0 || vid.videoHeight === 0) return;
      const idx = Math.floor(mediaTime * FPS);
      if (idx < 0 || idx >= TOTAL_FRAMES || blobCache.has(idx)) return;

      const scale = Math.min(1, 1600 / vid.videoWidth);
      const gw = Math.max(1, Math.round(vid.videoWidth * scale));
      const gh = Math.max(1, Math.round(vid.videoHeight * scale));
      if (grabCanvas.width !== gw || grabCanvas.height !== gh) {
        grabCanvas.width = gw;
        grabCanvas.height = gh;
      }
      lastMediaW = vid.videoWidth;
      lastMediaH = vid.videoHeight;

      try {
        grabCtx.drawImage(vid, 0, 0, gw, gh);
        grabCanvas.toBlob(
          (blob) => {
            if (!blob || destroyed) return;
            blobCache.set(idx, blob);
            // Warm first key frames immediately
            if (idx <= 25 || Math.abs(idx - Math.round(lastDrawnFt * FPS)) <= 2) {
              requestDecode(idx);
            }
          },
          'image/jpeg',
          0.85,
        );
      } catch {
        // Ignore transient taint/decode errors
      }
    };

    const seekAndGrab = (idx: number): Promise<void> =>
      new Promise((resolve) => {
        if (destroyed || blobCache.has(idx)) {
          resolve();
          return;
        }
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          vid.removeEventListener('seeked', onSeeked);
          resolve();
        };
        const timer = window.setTimeout(finish, 1500);
        const onSeeked = () => {
          grabFrame(idx / FPS + 0.005);
          finish();
        };
        vid.addEventListener('seeked', onSeeked);
        try {
          vid.currentTime = Math.min(vid.duration || 5.16, idx / FPS + 0.004);
        } catch {
          finish();
        }
      });

    const fillMissingFrames = async () => {
      if (fillStarted || destroyed) return;
      fillStarted = true;
      for (let i = 0; i < TOTAL_FRAMES; i++) {
        if (destroyed) return;
        if (!blobCache.has(i)) {
          await seekAndGrab(i);
        }
      }
      // Done caching — we can pause and detach video
      vid.pause();
      onFrameCached();
    };

    const anyVid = vid as HTMLVideoElement & {
      requestVideoFrameCallback?: (
        cb: (now: number, meta: { mediaTime: number }) => void,
      ) => number;
    };

    const onVideoFrame = (_now: number, meta: { mediaTime: number }) => {
      if (destroyed) return;
      grabFrame(meta.mediaTime);
      if (!vid.ended && !vid.paused && anyVid.requestVideoFrameCallback) {
        anyVid.requestVideoFrameCallback(onVideoFrame);
      }
    };

    vid.addEventListener(
      'loadedmetadata',
      () => {
        if (destroyed) return;
        lastMediaW = vid.videoWidth || 1920;
        lastMediaH = vid.videoHeight || 1080;
        if (anyVid.requestVideoFrameCallback) {
          anyVid.requestVideoFrameCallback(onVideoFrame);
        }
        vid.play().catch(() => {
          // If autoplay is blocked, fill via seeking directly
          void fillMissingFrames();
        });
      },
      { once: true },
    );

    vid.addEventListener('timeupdate', () => {
      if (!anyVid.requestVideoFrameCallback && !grabbing) {
        grabbing = true;
        grabFrame(vid.currentTime);
        grabbing = false;
      }
    });

    vid.addEventListener(
      'ended',
      () => {
        void fillMissingFrames();
      },
      { once: true },
    );

    vid.addEventListener(
      'error',
      () => {
        // Keep using keyed start still gracefully
        onFrameCached();
      },
      { once: true },
    );

    vid.load();
  };

  captureVideoToCache();

  // ---- 3D Spoke Tags (Three.js on #ribCanvas) ----
  const ribRenderer = new THREE.WebGLRenderer({
    canvas: ribCanvas,
    alpha: true,
    antialias: !softGl,
    powerPreference: 'high-performance',
  });
  ribRenderer.setPixelRatio(softGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  ribRenderer.outputColorSpace = THREE.SRGBColorSpace;
  ribRenderer.setClearColor(0x000000, 0);

  const ribScene = new THREE.Scene();
  const ribCamera = new THREE.PerspectiveCamera(34, 1, 1, 20000);
  ribCamera.position.set(0, 0, 0);
  ribCamera.lookAt(0, 0, -1);

  const tags: TagRuntime[] = [];
  let tagsBuilt = false;

  const buildTagTextures = () => {
    if (tagsBuilt || destroyed) return;
    tagsBuilt = true;

    for (const def of TAG_BARS) {
      const len = Math.hypot(def.rn - def.rf, def.dn);
      const texW = 2048;
      const texH = Math.max(24, Math.round((texW * def.w) / Math.max(1, len)));

      const c = document.createElement('canvas');
      c.width = texW;
      c.height = texH;
      const cx = c.getContext('2d')!;

      const grad = cx.createLinearGradient(0, 0, texW, 0);
      grad.addColorStop(0, 'rgba(62,43,31,0)');
      grad.addColorStop(0.03, 'rgba(62,43,31,0.96)');
      grad.addColorStop(0.97, 'rgba(58,40,29,0.96)');
      grad.addColorStop(1, 'rgba(58,40,29,0)');
      cx.fillStyle = grad;
      cx.fillRect(0, 0, texW, texH);

      const sheenH = Math.max(2, Math.round(0.04 * texH));
      cx.fillStyle = 'rgba(255,240,220,0.10)';
      cx.fillRect(0, 0, texW, sheenH);

      if (def.text) {
        const fontSize = Math.round(0.68 * texH);
        cx.save();
        cx.font = `900 ${fontSize}px 'ModamCondensed', 'Morabba', sans-serif`;
        cx.fillStyle = '#EEDFCB';
        cx.direction = 'rtl';
        cx.textAlign = 'center';
        cx.textBaseline = 'middle';
        const metrics = cx.measureText(def.text);
        const maxTextW = texW * 0.88;
        const scaleX = metrics.width > maxTextW ? maxTextW / metrics.width : 1;
        cx.translate(texW * 0.5, texH * 0.55);
        cx.scale(scaleX, 1);
        cx.fillText(def.text, 0, 0);
        cx.restore();
      }

      const canvasTex = new THREE.CanvasTexture(c);
      canvasTex.colorSpace = THREE.SRGBColorSpace;
      canvasTex.anisotropy = Math.min(8, ribRenderer.capabilities.getMaxAnisotropy());
      canvasTex.wrapS = THREE.ClampToEdgeWrapping;
      canvasTex.wrapT = THREE.ClampToEdgeWrapping;

      const geo = new THREE.BufferGeometry();
      const positions = new Float32Array(12);
      const uvs = new Float32Array([0, 1, 0, 0, 1, 1, 1, 0]);
      const posAttr = new THREE.BufferAttribute(positions, 3);
      const uvAttr = new THREE.BufferAttribute(uvs, 2);
      geo.setAttribute('position', posAttr);
      geo.setAttribute('uv', uvAttr);
      geo.setIndex([0, 1, 2, 1, 3, 2]);

      const mat = new THREE.MeshBasicMaterial({
        map: canvasTex,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
        toneMapped: false,
      });

      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      ribScene.add(mesh);

      tags.push({ def, mesh, geo, posAttr, uvAttr, mat, tex: canvasTex });
    }
  };

  if (document.fonts && document.fonts.load) {
    document.fonts
      .load('900 40px ModamCondensed')
      .then(() => {
        buildTagTextures();
        lastTagTime = -1;
        onFrameCached();
      })
      .catch(() => buildTagTextures());
  } else {
    buildTagTextures();
  }

  // Reusable math vectors for zero-GC render loop
  const _A = new THREE.Vector3();
  const _B = new THREE.Vector3();
  const _D = new THREE.Vector3();
  const _N = new THREE.Vector3();
  const _Wv = new THREE.Vector3();
  const _pA = new THREE.Vector3();
  const _pB = new THREE.Vector3();
  const _pTop = new THREE.Vector3();
  const _pBot = new THREE.Vector3();

  let cssW = window.innerWidth;
  let cssH = window.innerHeight;
  let streamCssH = 120;

  const resize = (navHeight: number) => {
    cssW = window.innerWidth;
    cssH = window.innerHeight;
    const dpr = softGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);

    const bw = Math.max(1, Math.round(cssW * dpr));
    const bh = Math.max(1, Math.round(cssH * dpr));
    if (filmCanvas.width !== bw || filmCanvas.height !== bh) {
      filmCanvas.width = bw;
      filmCanvas.height = bh;
    }

    streamCssH = Math.max(48, Math.round(navHeight + 6));
    streamCanvas.style.width = `${cssW}px`;
    streamCanvas.style.height = `${streamCssH}px`;
    const sbw = Math.max(1, Math.round(cssW * dpr));
    const sbh = Math.max(1, Math.round(streamCssH * dpr));
    if (streamCanvas.width !== sbw || streamCanvas.height !== sbh) {
      streamCanvas.width = sbw;
      streamCanvas.height = sbh;
    }

    ribRenderer.setPixelRatio(dpr);
    ribRenderer.setSize(cssW, cssH, false);
    const portrait = cssW < cssH * 0.9;
    ribCamera.fov = portrait ? 50 : 34;
    ribCamera.aspect = cssW / Math.max(1, cssH);
    ribCamera.updateProjectionMatrix();
  };

  const drawFilm = (ft: number, q: number) => {
    lastDrawnFt = ft;
    lastDrawnQ = q;
    if (!gl || !program || !tex || !uvBuf) return;

    const targetIdx = clamp(Math.round(ft * FPS), 0, TOTAL_FRAMES - 1);
    const src = getBestSource(targetIdx);
    if (!src) {
      gl.viewport(0, 0, filmCanvas.width, filmCanvas.height);
      gl.clearColor(0.949, 0.925, 0.894, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }

    const mw =
      src instanceof HTMLImageElement
        ? src.naturalWidth || lastMediaW
        : 'width' in src
          ? src.width || lastMediaW
          : lastMediaW;
    const mh =
      src instanceof HTMLImageElement
        ? src.naturalHeight || lastMediaH
        : 'height' in src
          ? src.height || lastMediaH
          : lastMediaH;

    const cw = filmCanvas.width;
    const ch = filmCanvas.height;
    const portrait = cssW < cssH * 0.9;
    const focusBucket = portrait ? Math.round(smooth(seg(ft, 1.1, 2.1)) * 200) : 0;
    const drawKey = `${targetIdx}|${q > 0 ? 1 : 0}|${cw}x${ch}|${focusBucket}|${streamCanvas.height}`;
    if (src === lastDrawnSource && drawKey === lastDrawnKey) {
      return;
    }
    lastDrawnSource = src;
    lastDrawnKey = drawKey;

    const canvasAspect = cw / Math.max(1, ch);
    const mediaAspect = mw / Math.max(1, mh);

    let u0 = 0;
    let u1 = 1;
    let v0 = 0;
    let v1 = 1;

    if (canvasAspect < mediaAspect) {
      const uSpan = canvasAspect / mediaAspect;
      const focusX = portrait ? lerp(0.345, 0.5, smooth(seg(ft, 1.1, 2.1))) : 0.5;
      const uCenter = clamp(focusX, uSpan * 0.5, 1 - uSpan * 0.5);
      u0 = uCenter - uSpan * 0.5;
      u1 = uCenter + uSpan * 0.5;
      vortexShift = (0.5 - uCenter) / uSpan;
    } else {
      const vSpan = mediaAspect / canvasAspect;
      const focusY = portrait ? 0.62 : 0.5;
      const vCenter = clamp(focusY, vSpan * 0.5, 1 - vSpan * 0.5);
      v0 = vCenter - vSpan * 0.5;
      v1 = vCenter + vSpan * 0.5;
      vortexShift = 0;
    }

    gl.viewport(0, 0, cw, ch);
    gl.useProgram(program);

    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
    gl.bufferSubData(
      gl.ARRAY_BUFFER,
      0,
      new Float32Array([u0, v1, u1, v1, u0, v0, u1, v0]),
    );

    gl.bindTexture(gl.TEXTURE_2D, tex);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    } catch {
      return;
    }

    // Pass 1: transparent clear for stream band above nav (skip when invisible)
    const streamA = reducedMotion || q > 0 ? 0 : 1 - smooth(seg(ft, 1.6, 1.85));
    if (streamCtx) {
      if (streamA > 0.004) {
        lastStreamCleared = false;
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        const bandH = Math.min(ch, streamCanvas.height);
        streamCtx.clearRect(0, 0, streamCanvas.width, streamCanvas.height);
        streamCtx.save();
        streamCtx.globalAlpha = streamA;
        streamCtx.drawImage(
          filmCanvas,
          0,
          0,
          cw,
          bandH,
          0,
          0,
          streamCanvas.width,
          bandH,
        );
        streamCtx.restore();
      } else if (!lastStreamCleared) {
        lastStreamCleared = true;
        streamCtx.clearRect(0, 0, streamCanvas.width, streamCanvas.height);
      }
    }

    // Pass 2: linen clear for main stage
    gl.clearColor(0.949, 0.925, 0.894, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  const updateTags = (t: number) => {
    const visible = t > 6.3 && t < 7.3;
    const op = visible
      ? smooth(seg(t, 6.3, 6.42)) * (1 - smooth(seg(t, 6.94, 7.25)))
      : 0;
    const opStr = op.toFixed(3);
    if (ribCanvas.style.opacity !== opStr) {
      ribCanvas.style.opacity = opStr;
    }
    if (!visible || op <= 0.002 || !tagsBuilt) return;
    if (Math.abs(t - lastTagTime) < 0.0005 && Math.abs(vortexShift - lastTagShift) < 0.0005) {
      return;
    }
    lastTagTime = t;
    lastTagShift = vortexShift;

    const portrait = cssW < cssH * 0.9;
    const sq = portrait ? RIB_SQ : 1;

    ribCamera.setViewOffset(cssW, cssH, -vortexShift * cssW, 0, cssW, cssH);
    ribCamera.updateMatrixWorld();

    const Z =
      t < 6.62
        ? lerp(2600, 1150, eout(seg(t, 6.32, 6.62)))
        : t < 6.94
          ? lerp(1150, 700, seg(t, 6.62, 6.94))
          : lerp(700, 380, seg(t, 6.94, 7.3));

    const spin = (t - 6.6) * 0.35;

    for (const tag of tags) {
      const { a, rf, rn, dn, w } = tag.def;
      const alpha = (a * Math.PI) / 180 + spin;
      const ca = Math.cos(alpha);
      const sa = Math.sin(alpha);

      _A.set(ca * sq * rf, sa * rf, -Z);
      _B.set(ca * sq * rn, sa * rn, -(Z + dn));

      _D.subVectors(_B, _A).normalize();
      _N.addVectors(_A, _B).multiplyScalar(-0.5).normalize();
      _Wv.crossVectors(_D, _N).normalize().multiplyScalar(w * 0.5);

      const posArr = tag.posAttr.array as Float32Array;
      // v0 = A + Wv, v1 = A - Wv, v2 = B + Wv, v3 = B - Wv
      posArr[0] = _A.x + _Wv.x;
      posArr[1] = _A.y + _Wv.y;
      posArr[2] = _A.z + _Wv.z;

      posArr[3] = _A.x - _Wv.x;
      posArr[4] = _A.y - _Wv.y;
      posArr[5] = _A.z - _Wv.z;

      posArr[6] = _B.x + _Wv.x;
      posArr[7] = _B.y + _Wv.y;
      posArr[8] = _B.z + _Wv.z;

      posArr[9] = _B.x - _Wv.x;
      posArr[10] = _B.y - _Wv.y;
      posArr[11] = _B.z - _Wv.z;
      tag.posAttr.needsUpdate = true;

      // Reading direction check in NDC screen space
      _pA.copy(_A).project(ribCamera);
      _pB.copy(_B).project(ribCamera);
      _pTop.set(posArr[0], posArr[1], posArr[2]).project(ribCamera);
      _pBot.set(posArr[3], posArr[4], posArr[5]).project(ribCamera);

      const flipU = _pB.x < _pA.x;
      const flipV = _pTop.y < _pBot.y;

      const uLeft = flipU ? 1 : 0;
      const uRight = flipU ? 0 : 1;
      const vTop = flipV ? 0 : 1;
      const vBot = flipV ? 1 : 0;

      const uvArr = tag.uvAttr.array as Float32Array;
      uvArr[0] = uLeft;
      uvArr[1] = vTop;
      uvArr[2] = uLeft;
      uvArr[3] = vBot;
      uvArr[4] = uRight;
      uvArr[5] = vTop;
      uvArr[6] = uRight;
      uvArr[7] = vBot;
      tag.uvAttr.needsUpdate = true;
    }

    ribRenderer.render(ribScene, ribCamera);
  };

  const applyDiveStyle = (dv: number) => {
    const key = dv <= 0.001 ? '' : dv.toFixed(3);
    if (key === lastDiveStr) return;
    lastDiveStr = key;
    if (!key) {
      filmCanvas.style.transform = '';
      filmCanvas.style.filter = '';
      return;
    }
    const sc = 1 + 0.22 * dv;
    const br = 1 - 0.38 * dv;
    const sat = 1 + 0.25 * dv;
    filmCanvas.style.transform = `scale(${sc.toFixed(4)})`;
    filmCanvas.style.filter = `brightness(${br.toFixed(3)}) saturate(${sat.toFixed(3)})`;
  };

  const beginIntroPlayback = () => {
    if (destroyed || introPlaying) return;
    introPlaying = true;
    introStartMs = performance.now();

    const step = (now: number) => {
      if (destroyed) return;
      const elapsed = (now - introStartMs) / 1000;
      introTime = Math.min(INTRO_END, elapsed);
      // Only overwrite canvas while page is at top of scroll
      if (lastDrawnQ <= 0.001 && window.scrollY <= 12) {
        drawFilm(introTime, 0);
      }
      if (elapsed < INTRO_END) {
        introRaf = requestAnimationFrame(step);
      } else {
        introPlaying = false;
      }
    };
    introRaf = requestAnimationFrame(step);
  };

  const startIntro = () => {
    if (introStarted || reducedMotion || destroyed) return;
    introStarted = true;
    const targetFrame = Math.round(INTRO_END * FPS);
    const waitStart = performance.now();

    const poll = () => {
      if (destroyed) return;
      const ready = blobCache.has(targetFrame);
      const timedOut = performance.now() - waitStart >= 4000;
      if (ready || timedOut) {
        beginIntroPlayback();
      } else {
        introWaitTimer = window.setTimeout(poll, 60);
      }
    };
    poll();
  };

  return {
    resize,
    startIntro,
    getIntroTime: () => introTime,
    drawFilm,
    updateTags,
    applyDiveStyle,
    destroy: () => {
      destroyed = true;
      clearTimeout(introWaitTimer);
      cancelAnimationFrame(introRaf);
      bitmapCache.forEach((b) => b.close());
      bitmapCache.clear();
      blobCache.clear();
      if (videoEl) {
        videoEl.pause();
        videoEl.removeAttribute('src');
        videoEl.load();
        videoEl.remove();
        videoEl = null;
      }
      for (const t of tags) {
        t.geo.dispose();
        t.mat.dispose();
        t.tex.dispose();
      }
      ribRenderer.dispose();
    },
  };
}
