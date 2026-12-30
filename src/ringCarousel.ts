import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import {
  ASSETS,
  INITIAL_ACTIVE_INDEX,
  PRODUCTS,
  ProductDef,
  clamp,
  eio,
  eout,
  isSmallTier,
  lerp,
  seg,
  smooth,
} from './oatConfig';

const BASE_Y = -266;
const BAG_HEIGHT = 470;
const CUP_HEIGHT = 118;
const STEP_ANGLE = Math.PI / 3; // 60 deg
const COUNT = PRODUCTS.length;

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

function wrapAngle(a: number): number {
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function splitNotes(notes: string): [string, string] {
  const idx = notes.indexOf(' / ');
  if (idx !== -1) {
    return [notes.slice(0, idx), notes.slice(idx + 3)];
  }
  const mid = notes.indexOf(' · ');
  if (mid !== -1) {
    return [notes.slice(0, mid), notes.slice(mid + 3)];
  }
  return [notes, ''];
}

function makeRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function createLabelCanvasTexture(product: ProductDef, maxAniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 600;
  const ctx = c.getContext('2d')!;

  ctx.clearRect(0, 0, 512, 600);
  ctx.direction = 'rtl';

  // Wordmark: اوت و / امبر
  ctx.fillStyle = product.ink;
  ctx.font = '800 124px "Morabba", "Peyda", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('اوت و', 256, 152, 430);
  ctx.fillText('امبر', 256, 266, 430);

  // Rounded label box
  const bx = 60;
  const by = 372;
  const bw = 392;
  const bh = 158;
  makeRoundedRect(ctx, bx, by, bw, bh, 10);
  ctx.fillStyle = product.label;
  ctx.fill();

  // Notes inside label box (RTL: text right-aligned, emblem on left)
  const [line1, line2] = splitNotes(product.notes);
  ctx.fillStyle = product.labelInk;
  ctx.font = '600 32px "Peyda", sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(line1, bx + bw - 26, by + 62, 265);
  if (line2) {
    ctx.fillText(line2, bx + bw - 26, by + 110, 265);
  }

  // Stroked circle + inner arc at left of label box
  const rx = bx + 56;
  const ry = by + bh * 0.5;
  ctx.strokeStyle = product.labelInk;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(rx, ry, 32, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(rx, ry, 15, 0.4, 1.7 * Math.PI);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAniso);
  tex.needsUpdate = true;
  return tex;
}

function createProceduralFallbackBag(): THREE.Group {
  const g = new THREE.Group();
  const bodyGeo = new THREE.BoxGeometry(240, 420, 118, 8, 12, 6);
  const pos = bodyGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const yn = (y + 210) / 420; // 0 bottom, 1 top
    const pinch = Math.pow(yn, 2.2) * 0.85;
    const bulge = Math.sin(yn * Math.PI) * 1.12;
    const sideTaper = 1 - yn * 0.06;
    pos.setX(i, x * sideTaper);
    pos.setZ(i, z * (1 - pinch) * (0.94 + 0.06 * bulge));
  }
  bodyGeo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0.02 });
  const body = new THREE.Mesh(bodyGeo, mat);
  body.position.y = 210;
  body.name = 'BagBody';
  g.add(body);

  // Top folded crimp seal
  const sealGeo = new THREE.BoxGeometry(224, 50, 20);
  const seal = new THREE.Mesh(sealGeo, mat);
  seal.position.y = 445;
  g.add(seal);

  return g;
}

function createProceduralFallbackCup(): THREE.Group {
  const g = new THREE.Group();
  const pts = [
    new THREE.Vector2(0, 0),
    new THREE.Vector2(30, 0),
    new THREE.Vector2(36, 12),
    new THREE.Vector2(44, 65),
    new THREE.Vector2(47, 112),
    new THREE.Vector2(46, 118),
    new THREE.Vector2(41, 118),
    new THREE.Vector2(39, 98),
    new THREE.Vector2(32, 16),
    new THREE.Vector2(0, 14),
  ];
  const cupGeo = new THREE.LatheGeometry(pts, 32);
  const cupMat = new THREE.MeshStandardMaterial({
    color: 0xeae1d5,
    roughness: 0.25,
    metalness: 0.05,
  });
  const cup = new THREE.Mesh(cupGeo, cupMat);
  g.add(cup);

  const espressoGeo = new THREE.CircleGeometry(39, 32);
  espressoGeo.rotateX(-Math.PI / 2);
  const espressoMat = new THREE.MeshStandardMaterial({
    color: 0x4b2a14,
    roughness: 0.18,
    metalness: 0.08,
  });
  const espresso = new THREE.Mesh(espressoGeo, espressoMat);
  espresso.position.y = 99;
  g.add(espresso);

  return g;
}

interface RingItemRuntime {
  index: number;
  root: THREE.Group;
  bagPivot: THREE.Group;
  bagMaterials: THREE.MeshStandardMaterial[];
  decalMat: THREE.MeshStandardMaterial | null;
  pairGroup: THREE.Group;
  pairMaterials: THREE.MeshStandardMaterial[];
  singleGroup: THREE.Group;
  singleMaterials: THREE.MeshStandardMaterial[];
  labelTex: THREE.CanvasTexture;
}

interface LineLayer {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  baseOp: number;
}

export interface RingLayoutMetrics {
  ru: number;
  ox: number;
  oy: number;
  small: boolean;
}

export interface RingController {
  resize: (navLinksBottom: number) => RingLayoutMetrics;
  render: (state: RingRenderState) => void;
  getCenterBagScreen: () => { x: number; y: number };
  stepBy: (deltaSteps: number) => void;
  goToIndex: (targetIndex: number) => void;
  getActiveIndex: () => number;
  isSwitching: () => boolean;
  tickSwitch: (nowMs: number) => boolean;
  rebuildLabelsForFonts: () => void;
  destroy: () => void;
}

export interface RingRenderState {
  riseY: number;
  landingSpin: number;
  lineLo: number;
  lineHi: number;
  lineTime: number;
  warm: number;
}

interface RingOptions {
  container: HTMLElement;
  reducedMotion: boolean;
  onActiveChange: (index: number) => void;
  onSwitchLabelsOpacity: (opacity: number) => void;
  onNeedFrame: () => void;
}

const ORBIT_VS = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const ORBIT_FS = `
uniform vec3 color;
uniform float op;
uniform float lo;
uniform float hi;
uniform float time;
uniform float warmMul;
varying vec2 vUv;
void main() {
  float u = vUv.x;
  float vis = smoothstep(lo, lo + 0.02, u) * (1.0 - smoothstep(hi - 0.004, hi, u));
  float ends = smoothstep(0.0, 0.07, u) * (1.0 - smoothstep(0.9, 1.0, u));
  float flow = 0.62 + 0.38 * pow(0.5 + 0.5 * sin((3.0 * u - 0.32 * time) * 6.2831853), 5.0);
  float activeDraw = smoothstep(0.002, 0.04, hi) * (1.0 - smoothstep(0.96, 1.0, hi));
  float d = (hi - u) * 70.0;
  float head = exp(-(d * d)) * activeDraw;
  vec3 col = color + vec3(0.4 * head);
  float a = op * warmMul * (vis * ends * flow + 1.6 * head);
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
}
`;

export function createRingCarousel(opts: RingOptions): RingController {
  const { container, reducedMotion, onActiveChange, onSwitchLabelsOpacity, onNeedFrame } = opts;
  const softGl = isSoftwareGl();

  const renderer = new THREE.WebGLRenderer({
    alpha: true,
    antialias: !softGl,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(softGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  scene.environmentIntensity = 0.9;
  pmrem.dispose();

  const keyLight = new THREE.DirectionalLight(0xfff3e4, 1.6);
  keyLight.position.set(-300, 600, 700);
  scene.add(keyLight);

  const camera = new THREE.PerspectiveCamera(24, 1, 10, 10000);

  const carouselGroup = new THREE.Group();
  scene.add(carouselGroup);

  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  // ---- Glowing orbit line ----
  const orbitPts: THREE.Vector3[] = [
    new THREE.Vector3(-1000, 72, -600),
    new THREE.Vector3(-720, 64, -320),
    new THREE.Vector3(-440, 42, -100),
    new THREE.Vector3(-235, 56, 10),
  ];

  const loopEuler = new THREE.Euler(0.98, 0, -0.2);
  const loopOffset = new THREE.Vector3(-30, -112, 0);
  for (let a = -0.62 * Math.PI; a >= -2.56 * Math.PI - 0.001; a -= 0.1) {
    const p = new THREE.Vector3(285 * Math.cos(a), 0, 200 * Math.sin(a));
    p.applyEuler(loopEuler).add(loopOffset);
    orbitPts.push(p);
  }

  orbitPts.push(
    new THREE.Vector3(250, 34, -30),
    new THREE.Vector3(430, -22, -130),
    new THREE.Vector3(660, -120, -390),
    new THREE.Vector3(960, -200, -640),
  );

  const orbitCurve = new THREE.CatmullRomCurve3(orbitPts, false, 'centripetal');
  const sharedLineUniforms = {
    lo: { value: 0 },
    hi: { value: 0 },
    time: { value: 0 },
    warmMul: { value: 0.7 },
  };

  const layerConfigs = [
    { radius: 2.4, color: '#FFF7EC', op: 1.0 },
    { radius: 6.0, color: '#F4BE86', op: 0.45 },
    { radius: 13.0, color: '#E9A867', op: 0.16 },
  ];

  const lineLayers: LineLayer[] = layerConfigs.map((cfg) => {
    const geo = new THREE.TubeGeometry(orbitCurve, 420, cfg.radius, 8, false);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        color: { value: new THREE.Color(cfg.color) },
        op: { value: cfg.op },
        lo: sharedLineUniforms.lo,
        hi: sharedLineUniforms.hi,
        time: sharedLineUniforms.time,
        warmMul: sharedLineUniforms.warmMul,
      },
      vertexShader: ORBIT_VS,
      fragmentShader: ORBIT_FS,
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 3;
    carouselGroup.add(mesh);
    return { mesh, mat, baseOp: cfg.op };
  });

  // ---- Load GLBs (with MeshoptDecoder + procedural fallback) ----
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);

  let items: RingItemRuntime[] = [];
  let destroyed = false;

  const prepareBagTemplate = (raw: THREE.Object3D): { group: THREE.Group; mainMesh: THREE.Mesh | null; size: THREE.Vector3 } => {
    const clone = raw.clone(true);
    const box0 = new THREE.Box3().setFromObject(clone);
    const size0 = box0.getSize(new THREE.Vector3());
    const scale = BAG_HEIGHT / Math.max(0.001, size0.y);
    clone.scale.setScalar(scale);
    clone.updateMatrixWorld(true);

    const box1 = new THREE.Box3().setFromObject(clone);
    const center1 = box1.getCenter(new THREE.Vector3());
    clone.position.x -= center1.x;
    clone.position.z -= center1.z;
    clone.position.y -= box1.min.y;
    clone.updateMatrixWorld(true);

    let mainMesh: THREE.Mesh | null = null;
    let bestVol = -1;
    clone.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const b = new THREE.Box3().setFromObject(obj);
        const s = b.getSize(new THREE.Vector3());
        const vol = s.x * s.y * s.z;
        if (vol > bestVol) {
          bestVol = vol;
          mainMesh = obj;
        }
      }
    });

    const finalBox = new THREE.Box3().setFromObject(clone);
    const finalSize = finalBox.getSize(new THREE.Vector3());
    const group = new THREE.Group();
    group.add(clone);
    return { group, mainMesh, size: finalSize };
  };

  const prepareCupTemplate = (raw: THREE.Object3D): THREE.Group => {
    const clone = raw.clone(true);
    const box0 = new THREE.Box3().setFromObject(clone);
    const size0 = box0.getSize(new THREE.Vector3());
    const scale = CUP_HEIGHT / Math.max(0.001, size0.y);
    clone.scale.setScalar(scale);
    clone.updateMatrixWorld(true);

    const box1 = new THREE.Box3().setFromObject(clone);
    const center1 = box1.getCenter(new THREE.Vector3());
    clone.position.x -= center1.x;
    clone.position.z -= center1.z;
    clone.position.y -= box1.min.y;

    const group = new THREE.Group();
    group.add(clone);
    return group;
  };

  const cloneCupWithMaterials = (
    template: THREE.Group,
    posX: number,
    posZ: number,
    s: number,
    ry: number,
    outMats: THREE.MeshStandardMaterial[],
  ): THREE.Group => {
    const c = template.clone(true);
    c.position.set(posX, 0, posZ);
    c.scale.setScalar(s);
    c.rotation.y = ry;
    c.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const orig = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        const m =
          orig instanceof THREE.MeshStandardMaterial
            ? orig.clone()
            : new THREE.MeshStandardMaterial({ color: 0xddd3c7, roughness: 0.4 });
        m.transparent = true;
        m.opacity = 1;
        obj.material = m;
        outMats.push(m);
      }
    });
    return c;
  };

  const buildItems = (bagSource: THREE.Object3D, cupSource: THREE.Object3D) => {
    if (destroyed) return;
    // Remove any previous items
    for (const it of items) {
      carouselGroup.remove(it.root);
      it.labelTex.dispose();
    }
    items = [];

    const cupTemplate = prepareCupTemplate(cupSource);

    for (let i = 0; i < COUNT; i++) {
      const product = PRODUCTS[i];
      const root = new THREE.Group();
      const bagPivot = new THREE.Group();
      root.add(bagPivot);

      const { group: bagGroup, mainMesh, size: bagSize } = prepareBagTemplate(bagSource);
      const bagMaterials: THREE.MeshStandardMaterial[] = [];

      const tint = new THREE.Color(product.bag).multiplyScalar(1.12);
      bagGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const orig = Array.isArray(obj.material) ? obj.material[0] : obj.material;
          const m =
            orig instanceof THREE.MeshStandardMaterial
              ? orig.clone()
              : new THREE.MeshStandardMaterial();
          m.color.copy(tint);
          m.roughness = 0.78;
          m.transparent = true;
          m.opacity = 1;
          obj.material = m;
          bagMaterials.push(m);
        }
      });

      bagPivot.add(bagGroup);

      // Label decal on front face at 34.5% height
      const labelTex = createLabelCanvasTexture(product, maxAniso);
      let decalMat: THREE.MeshStandardMaterial | null = null;
      if (mainMesh) {
        bagGroup.updateMatrixWorld(true);
        const decalPos = new THREE.Vector3(0, bagSize.y * 0.345, bagSize.z * 0.5);
        const decalOri = new THREE.Euler(0, 0, 0);
        const decalSize = new THREE.Vector3(
          bagSize.x * 0.78,
          bagSize.y * 0.52,
          bagSize.z * 1.4,
        );
        try {
          const decalGeo = new DecalGeometry(mainMesh, decalPos, decalOri, decalSize);
          decalMat = new THREE.MeshStandardMaterial({
            map: labelTex,
            transparent: true,
            roughness: 0.76,
            metalness: 0.0,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -4,
            polygonOffsetUnits: -4,
          });
          const decalMesh = new THREE.Mesh(decalGeo, decalMat);
          decalMesh.renderOrder = 2;
          bagPivot.add(decalMesh);
        } catch {
          // Graceful fallback if DecalGeometry encounters degenerate mesh
          const planeGeo = new THREE.PlaneGeometry(bagSize.x * 0.72, bagSize.y * 0.5);
          decalMat = new THREE.MeshStandardMaterial({
            map: labelTex,
            transparent: true,
            roughness: 0.76,
            depthWrite: false,
          });
          const plane = new THREE.Mesh(planeGeo, decalMat);
          plane.position.set(0, bagSize.y * 0.345, bagSize.z * 0.51);
          plane.renderOrder = 2;
          bagPivot.add(plane);
        }
      }

      // Pair cups (left side)
      const pairGroup = new THREE.Group();
      const pairMaterials: THREE.MeshStandardMaterial[] = [];
      pairGroup.add(cloneCupWithMaterials(cupTemplate, 60, 330, 1.0, 0.3, pairMaterials));
      pairGroup.add(cloneCupWithMaterials(cupTemplate, 225, 270, 1.04, -0.15, pairMaterials));
      root.add(pairGroup);

      // Single cup (right side)
      const singleGroup = new THREE.Group();
      const singleMaterials: THREE.MeshStandardMaterial[] = [];
      singleGroup.add(cloneCupWithMaterials(cupTemplate, 30, 250, 1.06, -0.5, singleMaterials));
      root.add(singleGroup);

      carouselGroup.add(root);
      items.push({
        index: i,
        root,
        bagPivot,
        bagMaterials,
        decalMat,
        pairGroup,
        pairMaterials,
        singleGroup,
        singleMaterials,
        labelTex,
      });
    }

    if (!softGl) {
      renderer.compile(scene, camera);
    }
    onNeedFrame();
  };

  // Load real GLBs; fall back cleanly if either fails
  const loadGlb = (url: string): Promise<THREE.Object3D | null> =>
    new Promise((resolve) => {
      loader.load(
        url,
        (gltf) => resolve(gltf.scene),
        undefined,
        () => resolve(null),
      );
    });

  Promise.all([loadGlb(ASSETS.bagGlb), loadGlb(ASSETS.cupGlb)]).then(([bagObj, cupObj]) => {
    if (destroyed) return;
    buildItems(bagObj || createProceduralFallbackBag(), cupObj || createProceduralFallbackCup());
  });

  // ---- Ring layout & camera ----
  let cssW = window.innerWidth;
  let cssH = window.innerHeight;
  let small = false;
  let RU = 1;
  let OX = 0;
  let OY = 0;

  const resize = (navLinksBottom: number): RingLayoutMetrics => {
    cssW = window.innerWidth;
    cssH = window.innerHeight;
    small = isSmallTier();

    if (small) {
      RU = Math.min(cssW / 620, cssH / 960);
      OX = (cssW - 1440 * RU) * 0.5;
      OY = Math.max(cssH * 0.5 - 440 * RU, navLinksBottom + 14 - 52 * RU);
    } else {
      RU = Math.min(cssW / 1440, cssH / 728);
      OX = (cssW - 1440 * RU) * 0.5;
      OY = (cssH - 728 * RU) * 0.5;
    }

    document.documentElement.style.setProperty('--r', `${RU}px`);
    document.documentElement.style.setProperty('--ox', `${OX}px`);
    document.documentElement.style.setProperty('--oy', `${OY}px`);

    const dpr = softGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(cssW, cssH, false);

    const d = cssH / RU / 2 / Math.tan((12 * Math.PI) / 180);
    const fcx = (cssW * 0.5 - OX) / RU - 720;
    const fcy = 364 - (cssH * 0.5 - OY) / RU;

    camera.aspect = cssW / Math.max(1, cssH);
    camera.fov = 24;
    camera.position.set(fcx, fcy + 40, d);
    camera.lookAt(fcx, fcy, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();

    return { ru: RU, ox: OX, oy: OY, small };
  };

  // ---- Ring offset & switching state ----
  let activeIndex = INITIAL_ACTIVE_INDEX;
  let currentOffset = -activeIndex * STEP_ANGLE;
  let switchFrom = currentOffset;
  let switchTo = currentOffset;
  let switchStartMs = 0;
  let switchDurMs = 600;
  let switchActive = false;
  let switchMidFired = false;
  let switchTargetIndex = activeIndex;
  let switchSteps = 0;
  let queuedSteps: number | null = null;
  let switchLineLo = 0;
  let switchLineHi = 1;
  let switchCenterYaw = 0;

  const beginSwitch = (steps: number) => {
    if (steps === 0) return;
    if (reducedMotion) {
      activeIndex = ((activeIndex + steps) % COUNT + COUNT) % COUNT;
      currentOffset = -activeIndex * STEP_ANGLE;
      switchActive = false;
      switchLineLo = 0;
      switchLineHi = 1;
      switchCenterYaw = 0;
      onActiveChange(activeIndex);
      onSwitchLabelsOpacity(1);
      onNeedFrame();
      return;
    }

    switchSteps = steps;
    switchFrom = currentOffset;
    switchTo = currentOffset - steps * STEP_ANGLE;
    switchTargetIndex = ((activeIndex + steps) % COUNT + COUNT) % COUNT;
    switchDurMs = 600 * Math.pow(Math.abs(steps), 0.5);
    switchStartMs = performance.now();
    switchActive = true;
    switchMidFired = false;
    onNeedFrame();
  };

  const stepBy = (deltaSteps: number) => {
    if (deltaSteps === 0) return;
    if (switchActive) {
      queuedSteps = deltaSteps;
      return;
    }
    beginSwitch(deltaSteps);
  };

  const goToIndex = (targetIndex: number) => {
    const norm = ((targetIndex % COUNT) + COUNT) % COUNT;
    const baseIdx = switchActive ? switchTargetIndex : activeIndex;
    let diff = norm - baseIdx;
    if (diff > COUNT / 2) diff -= COUNT;
    if (diff < -COUNT / 2) diff += COUNT;
    if (diff === 0) return;
    stepBy(diff);
  };

  const tickSwitch = (nowMs: number): boolean => {
    if (!switchActive) return false;
    const k = clamp((nowMs - switchStartMs) / Math.max(1, switchDurMs), 0, 1);
    const e = eio(k);
    currentOffset = lerp(switchFrom, switchTo, e);
    switchCenterYaw = Math.sin(Math.PI * k) * Math.PI * (switchSteps > 0 ? 1 : -1);

    if (!switchMidFired && k >= 0.45) {
      switchMidFired = true;
      activeIndex = switchTargetIndex;
      onActiveChange(activeIndex);
    }

    // Labels fade out 0 -> .3, back in .55 -> .85
    if (k < 0.45) {
      onSwitchLabelsOpacity(1 - smooth(seg(k, 0, 0.3)));
    } else {
      onSwitchLabelsOpacity(smooth(seg(k, 0.55, 0.85)));
    }

    // Line tail runs out then redraws around arriving bag
    if (k < 0.45) {
      switchLineLo = eio(k / 0.45);
      switchLineHi = 1;
    } else {
      switchLineLo = 0;
      switchLineHi = eio((k - 0.45) / 0.55);
    }

    if (k >= 1) {
      currentOffset = -activeIndex * STEP_ANGLE;
      switchActive = false;
      switchLineLo = 0;
      switchLineHi = 1;
      switchCenterYaw = 0;
      onSwitchLabelsOpacity(1);
      if (queuedSteps !== null) {
        const next = queuedSteps;
        queuedSteps = null;
        beginSwitch(next);
      }
      return false;
    }
    return true;
  };

  // Pointer drag & click on left/right third
  let dragStartX = 0;
  let dragging = false;
  let dragMoved = false;

  const onPointerDown = (e: PointerEvent) => {
    dragging = true;
    dragMoved = false;
    dragStartX = e.clientX;
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!dragging || dragMoved) return;
    const dx = e.clientX - dragStartX;
    if (Math.abs(dx) > 60) {
      dragMoved = true;
      stepBy(dx < 0 ? 1 : -1);
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    if (!dragMoved) {
      const rect = renderer.domElement.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      if (relX < 1 / 3) {
        stepBy(-1);
      } else if (relX > 2 / 3) {
        stepBy(1);
      }
    }
  };

  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);

  // ---- Per-frame render ----
  const _proj = new THREE.Vector3();

  const render = (state: RingRenderState) => {
    const { riseY, landingSpin, lineLo, lineHi, lineTime, warm } = state;

    carouselGroup.position.y = riseY;
    renderer.toneMappingExposure = lerp(0.62, 1.0, warm);

    // Effective offset includes landing spin from -60 deg to 0
    const spinExtra = -(1 - landingSpin) * STEP_ANGLE;
    const totalOffset = currentOffset + spinExtra;
    const rx = small ? 520 : 720;
    const rz = 1190;

    // Identify nearest-to-center bag for half-turn yaw during switch
    let nearestIdx = activeIndex;
    let nearestAbs = Infinity;
    for (const item of items) {
      const th = wrapAngle(item.index * STEP_ANGLE + totalOffset);
      if (Math.abs(th) < nearestAbs) {
        nearestAbs = Math.abs(th);
        nearestIdx = item.index;
      }
    }

    for (const item of items) {
      const theta = wrapAngle(item.index * STEP_ANGLE + totalOffset);
      const x = rx * Math.sin(theta);
      const z = rz * (Math.cos(theta) - 1);
      item.root.position.set(x, BASE_Y, z);

      const restYaw = -theta * 0.22;
      let extraYaw = 0;

      // During landing, near-center bags yaw edge-on toward their side
      if (landingSpin > 0 && landingSpin < 1) {
        const near = 1 - smooth((Math.abs(theta) - 0.5) / 0.8);
        const sideSign = theta >= 0 ? 1 : -1;
        extraYaw += Math.sin(Math.PI * landingSpin) * (Math.PI * 0.5) * sideSign * near;
      }

      if (switchActive && item.index === nearestIdx) {
        extraYaw += switchCenterYaw;
      }

      item.bagPivot.rotation.y = restYaw + extraYaw;

      const vis = smooth((Math.cos(theta) + 0.35) / 0.55);
      item.root.visible = vis > 0.004;
      if (!item.root.visible) continue;

      for (const m of item.bagMaterials) {
        m.opacity = vis;
      }
      if (item.decalMat) {
        item.decalMat.opacity = vis;
      }

      const centre = 1 - smooth((Math.abs(theta) - 0.35) / 0.5);
      const side = 1 - centre;
      const onLeft = smooth(seg(-Math.sin(theta), -0.05, 0.25));
      const onRight = smooth(seg(Math.sin(theta), -0.05, 0.25));

      const pairOp = vis * side * onLeft;
      item.pairGroup.visible = pairOp > 0.004;
      for (const m of item.pairMaterials) {
        m.opacity = pairOp;
      }

      const singleOp = vis * side * onRight;
      item.singleGroup.visible = singleOp > 0.004;
      for (const m of item.singleMaterials) {
        m.opacity = singleOp;
      }
    }

    // Update glowing orbit line uniforms
    const effLo = switchActive ? switchLineLo : lineLo;
    const effHi = switchActive ? switchLineHi : lineHi;
    sharedLineUniforms.lo.value = effLo;
    sharedLineUniforms.hi.value = effHi;
    sharedLineUniforms.time.value = lineTime;
    sharedLineUniforms.warmMul.value = lerp(0.7, 1.0, warm);

    for (const layer of lineLayers) {
      layer.mesh.visible = effHi > effLo + 0.001;
    }

    renderer.render(scene, camera);
  };

  const getCenterBagScreen = () => {
    _proj.set(0, BASE_Y + 235 + carouselGroup.position.y, 0);
    _proj.project(camera);
    return {
      x: (_proj.x * 0.5 + 0.5) * cssW,
      y: (-_proj.y * 0.5 + 0.5) * cssH,
    };
  };

  const rebuildLabelsForFonts = () => {
    if (destroyed || items.length === 0) return;
    for (const item of items) {
      const nextTex = createLabelCanvasTexture(PRODUCTS[item.index], maxAniso);
      if (item.decalMat) {
        item.decalMat.map = nextTex;
        item.decalMat.needsUpdate = true;
      }
      item.labelTex.dispose();
      item.labelTex = nextTex;
    }
    onNeedFrame();
  };

  return {
    resize,
    render,
    getCenterBagScreen,
    stepBy,
    goToIndex,
    getActiveIndex: () => activeIndex,
    isSwitching: () => switchActive,
    tickSwitch,
    rebuildLabelsForFonts,
    destroy: () => {
      destroyed = true;
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      for (const layer of lineLayers) {
        layer.mesh.geometry.dispose();
        layer.mat.dispose();
      }
      for (const item of items) {
        item.labelTex.dispose();
      }
      envTex.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
