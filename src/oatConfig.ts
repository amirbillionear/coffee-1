export const ASSETS = {
  filmMp4:
    'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20261219_061652_a83848ad-f985-4d9f-a404-dc7ef760ee03.mp4',
  filmStartStillRaw:
    'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20261219_061538_39776c38-ded0-41e8-b47f-e588d8ae75c7.png',
  pourStillRaw:
    'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20261218_120031_f4dd9b2e-b4fd-4cba-a27c-e4a0f8d06a8d.png',
  bagGlb:
    'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20261218_120239_17ad1acc-d78b-4287-98fd-188bfa9ebae9.glb',
  cupGlb:
    'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20261218_120230_977684e2-676f-4546-83a1-e86991b59fcf.glb',
} as const;

export function wrapImageUrl(rawUrl: string, width: number): string {
  return `https://images.higgs.ai/?default=1&output=webp&url=${encodeURIComponent(rawUrl)}&w=${width}&q=85`;
}

export const STILL_START_URL = wrapImageUrl(ASSETS.filmStartStillRaw, 1920);
export const POUR_SPLASH_URL = wrapImageUrl(ASSETS.pourStillRaw, 1280);
export const POUR_BEANS_URL = wrapImageUrl(ASSETS.pourStillRaw, 2688);

export const POUR_W = 2688;
export const POUR_H = 1520;

export const SMALL_MQ = '(max-width: 819px), (orientation: portrait) and (max-width: 1024px)';

export function isSmallTier(): boolean {
  return window.matchMedia(SMALL_MQ).matches;
}

export function isReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function clamp(x: number, min = 0, max = 1): number {
  return x < min ? min : x > max ? max : x;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function seg(t: number, a: number, b: number): number {
  return clamp((t - a) / (b - a), 0, 1);
}

export function smooth(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

export function eout(t: number): number {
  const x = clamp(t, 0, 1);
  return 1 - Math.pow(1 - x, 3);
}

export function eio(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export type Knot = readonly [number, number];

export function evalKnots(t: number, knots: readonly Knot[]): number {
  if (t <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) {
    const [t1, v1] = knots[i];
    if (t <= t1) {
      const [t0, v0] = knots[i - 1];
      return lerp(v0, v1, (t - t0) / (t1 - t0));
    }
  }
  return knots[knots.length - 1][1];
}

export const SPLASH_DURATION = 2.05;

export const SPLASH_RING_KNOTS: readonly Knot[] = [
  [1.16, 0.157],
  [1.24, 0.383],
  [1.32, 0.436],
  [1.40, 0.523],
  [1.48, 0.575],
  [1.56, 0.784],
  [1.64, 0.871],
  [1.80, 1.08],
  [2.05, 1.40],
];

export const REEL_TO_FILM_KNOTS: readonly Knot[] = [
  [3.94, 0.84],
  [4.50, 1.10],
  [5.30, 2.10],
  [5.60, 2.55],
  [5.80, 2.95],
  [6.05, 3.25],
  [6.94, 5.16],
];

export const CIRCLE_RADIUS_KNOTS: readonly Knot[] = [
  [8.30, 0],
  [8.38, 0.09],
  [8.50, 0.12],
  [8.62, 0.20],
  [8.74, 0.32],
  [8.86, 0.45],
];

export interface TagBarDef {
  text: string | null;
  a: number;
  rf: number;
  rn: number;
  dn: number;
  w: number;
}

export const TAG_BARS: readonly TagBarDef[] = [
  { text: 'کرمای راه‌راه', a: 17.7, rf: 113, rn: 226, dn: -400, w: 42 },
  { text: 'تک‌خاستگاه', a: 4.0, rf: 239, rn: 370, dn: -350, w: 36 },
  { text: 'فرآوری طبیعی', a: -170.4, rf: 198, rn: 351, dn: -380, w: 40 },
  { text: 'تازه‌برشت ۴۸ ساعته', a: -27.0, rf: 171, rn: 346, dn: -360, w: 40 },
  { text: null, a: 154, rf: 199, rn: 370, dn: -250, w: 9 },
  { text: null, a: -10, rf: 60, rn: 120, dn: -250, w: 8 },
  { text: null, a: 75, rf: 70, rn: 150, dn: -250, w: 7 },
];

export interface ProductDef {
  name: string;
  notes: string;
  bag: string;
  label: string;
  ink: string;
  labelInk: string;
  origin: string;
  elevation: string;
  process: string;
  roast: string;
}

export const PRODUCTS: readonly ProductDef[] = [
  {
    name: 'سرادو',
    notes: 'سرادو · کاکائو / فندق',
    bag: '#4A3427',
    label: '#C9A27E',
    ink: '#F2E6D6',
    labelInk: '#2F2219',
    origin: 'میناس گرایس، برزیل',
    elevation: '۱٬۱۵۰ متر',
    process: 'پالپد نچرال',
    roast: 'مدیوم دارک',
  },
  {
    name: 'سیدامو',
    notes: 'سیدامو · هلو / یاسمن',
    bag: '#6B4A35',
    label: '#A8613A',
    ink: '#F2E4D2',
    labelInk: '#F6EADB',
    origin: 'سیداما، اتیوپی',
    elevation: '۱٬۹۵۰ متر',
    process: 'شسته',
    roast: 'لایت مدیوم',
  },
  {
    name: 'آنتیوکیا',
    notes: 'آنتیوکیا · تافی',
    bag: '#EDE3D3',
    label: '#5C5B42',
    ink: '#2F2219',
    labelInk: '#EFE7DA',
    origin: 'اورائو، کلمبیا',
    elevation: '۱٬۸۰۰ متر',
    process: 'شسته',
    roast: 'مدیوم',
  },
  {
    name: 'هویلا',
    notes: 'هویلا · کارامل',
    bag: '#D9C6B2',
    label: '#9A5A35',
    ink: '#2F2219',
    labelInk: '#F3E6D6',
    origin: 'سن آگوستین، کلمبیا',
    elevation: '۱٬۷۲۰ متر',
    process: 'عسلی',
    roast: 'مدیوم',
  },
  {
    name: 'تارازو',
    notes: 'تارازو · عسل / مرکبات',
    bag: '#B9946F',
    label: '#4F3424',
    ink: '#2F2219',
    labelInk: '#F2E4D2',
    origin: 'سن مارکوس، کاستاریکا',
    elevation: '۱٬۶۵۰ متر',
    process: 'بلک هانی',
    roast: 'لایت مدیوم',
  },
  {
    name: 'یرگاچف',
    notes: 'یرگاچف · ترنج',
    bag: '#E3D3BF',
    label: '#7A4B30',
    ink: '#2F2219',
    labelInk: '#F3E6D6',
    origin: 'گدب، اتیوپی',
    elevation: '۲٬۱۰۰ متر',
    process: 'طبیعی',
    roast: 'لایت',
  },
];

export const INITIAL_ACTIVE_INDEX = 2; // آنتیوکیا

export interface BeanDef {
  id: string;
  x: number;
  y: number;
  w: number;
  crop: readonly [number, number, number, number];
  blur?: boolean;
}

export const BEAN_DEFS: readonly BeanDef[] = [
  { id: 'b1', x: 310, y: 122, w: 76, crop: [71, 120, 186, 168] },
  { id: 'b2', x: 962, y: 170, w: 64, crop: [2333, 898, 246, 184] },
  { id: 'b3', x: 900, y: 612, w: 138, crop: [71, 120, 186, 168], blur: true },
];
