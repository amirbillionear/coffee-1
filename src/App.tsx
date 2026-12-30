import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  BEAN_DEFS,
  CIRCLE_RADIUS_KNOTS,
  INITIAL_ACTIVE_INDEX,
  POUR_BEANS_URL,
  POUR_H,
  POUR_W,
  PRODUCTS,
  REEL_TO_FILM_KNOTS,
  clamp,
  eio,
  eout,
  evalKnots,
  isReducedMotion,
  lerp,
  seg,
  smooth,
} from './oatConfig';
import { startSplash } from './splash';
import { createFilmEngine, type FilmController } from './filmEngine';
import {
  createRingCarousel,
  type RingController,
  type RingLayoutMetrics,
} from './ringCarousel';

type ModalKind = 'taste' | 'search' | 'bell' | 'signin' | 'process' | 'roastery' | 'about' | null;

function splitLabelLines(notes: string): [string, string] {
  const idx = notes.indexOf(' / ');
  if (idx !== -1) {
    return [notes.slice(0, idx), notes.slice(idx + 3)];
  }
  return [notes, ''];
}

function mixHexColor(warm: number): string {
  const r = Math.round(lerp(217, 242, warm));
  const g = Math.round(lerp(206, 236, warm));
  const b = Math.round(lerp(193, 228, warm));
  return `rgb(${r}, ${g}, ${b})`;
}

export default function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [activeIndex, setActiveIndex] = useState(INITIAL_ACTIVE_INDEX);
  const [layout, setLayout] = useState<RingLayoutMetrics>({
    ru: 1,
    ox: 0,
    oy: 0,
    small: false,
  });
  const [modal, setModal] = useState<ModalKind>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [signInEmail, setSignInEmail] = useState('');
  const [signInSent, setSignInSent] = useState(false);

  const navRef = useRef<HTMLElement | null>(null);
  const navLinksRef = useRef<HTMLElement | null>(null);
  const splashRef = useRef<HTMLCanvasElement | null>(null);
  const streamCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const filmSectionRef = useRef<HTMLElement | null>(null);
  const filmCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cremaRef = useRef<HTMLDivElement | null>(null);
  const headlineRef = useRef<HTMLDivElement | null>(null);
  const ribCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ringElRef = useRef<HTMLDivElement | null>(null);
  const ringMountRef = useRef<HTMLDivElement | null>(null);
  const beansRef = useRef<(HTMLDivElement | null)[]>([]);
  const arcLabelsRef = useRef<SVGSVGElement | null>(null);
  const pagerRef = useRef<HTMLDivElement | null>(null);
  const ctaRef = useRef<HTMLButtonElement | null>(null);

  const ringApiRef = useRef<RingController | null>(null);
  const modalOpenRef = useRef(false);

  useEffect(() => {
    modalOpenRef.current = modal !== null;
  }, [modal]);

  useEffect(() => {
    const reduced = isReducedMotion();
    const filmCanvas = filmCanvasRef.current;
    const streamCanvas = streamCanvasRef.current;
    const ribCanvas = ribCanvasRef.current;
    const filmSection = filmSectionRef.current;
    const ringEl = ringElRef.current;
    const ringMount = ringMountRef.current;
    const navEl = navRef.current;
    const navLinksEl = navLinksRef.current;
    const cremaEl = cremaRef.current;
    const headlineEl = headlineRef.current;
    const arcLabelsEl = arcLabelsRef.current;
    const pagerEl = pagerRef.current;
    const ctaEl = ctaRef.current;

    if (
      !filmCanvas ||
      !streamCanvas ||
      !ribCanvas ||
      !filmSection ||
      !ringEl ||
      !ringMount ||
      !navEl ||
      !navLinksEl ||
      !cremaEl ||
      !headlineEl ||
      !arcLabelsEl ||
      !pagerEl ||
      !ctaEl
    ) {
      return;
    }

    let destroyed = false;
    let rafId = 0;
    let lastFrameMs = performance.now();
    let landingL = reduced ? 1.53 : 0;
    let lineTime = 0;
    let switchLabelsOp = 1;
    let lastQ = 0;
    let entrancePlayed = false;

    // Style write caches to eliminate redundant layout/style recalcs
    let prevHeadOp = '';
    let prevCremaOp = '';
    let prevCremaTransform = '';
    let prevNavOp = '';
    let prevNavPointer = '';
    let prevRingBg = '';
    let prevBeanOp = '';
    let prevArcOp = '';
    let prevPagerOp = '';
    let prevPagerPointer = '';
    let prevCtaOp = '';
    let prevCtaFill = '';
    let prevCtaPointer = '';
    let prevClipPath = '';

    const scheduleFrame = () => {
      if (destroyed || rafId) return;
      rafId = requestAnimationFrame(loop);
    };

    const film: FilmController = createFilmEngine({
      filmCanvas,
      streamCanvas,
      ribCanvas,
      reducedMotion: reduced,
      onFrameCached: scheduleFrame,
    });

    const ring: RingController = createRingCarousel({
      container: ringMount,
      reducedMotion: reduced,
      onActiveChange: (idx) => setActiveIndex(idx),
      onSwitchLabelsOpacity: (op) => {
        switchLabelsOp = op;
      },
      onNeedFrame: scheduleFrame,
    });
    ringApiRef.current = ring;

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (!destroyed) ring.rebuildLabelsForFonts();
      });
    }

    const doResize = () => {
      const navH = navEl.offsetHeight || 120;
      const linksRect = navLinksEl.getBoundingClientRect();
      film.resize(navH);
      const metrics = ring.resize(linksRect.bottom);
      setLayout(metrics);
      prevClipPath = '';
      scheduleFrame();
    };

    const updateScene = (dtSec: number, nowMs: number): boolean => {
      const w = window.innerWidth;
      const vh = window.innerHeight;
      const sc = -filmSection.getBoundingClientRect().top;
      const p = clamp(sc / (3 * vh), 0, 1);
      const reelT = 3.94 + 3.0 * p;
      const q = clamp((sc - 3 * vh) / vh, 0, 1);
      lastQ = q;

      const tr =
        q < 0.3 ? 6.94 + (1.36 * q) / 0.3 : 8.3 + (0.7 * (q - 0.3)) / 0.7;

      const ft =
        sc <= 2 ? film.getIntroTime() : evalKnots(reelT, REEL_TO_FILM_KNOTS);

      // Section 1 film & typography
      film.drawFilm(ft, q);
      const dv = q > 0 ? smooth(seg(tr, 6.94, 8.3)) : 0;
      film.applyDiveStyle(dv);

      const headOp = 1 - smooth(seg(reelT, 4.55, 4.9));
      const headOpStr = headOp.toFixed(3);
      if (headOpStr !== prevHeadOp) {
        prevHeadOp = headOpStr;
        headlineEl.style.opacity = headOpStr;
        headlineEl.style.visibility = headOp > 0.004 ? 'visible' : 'hidden';
      }

      const cremaOp =
        smooth(seg(reelT, 4.57, 4.9)) * (1 - smooth(seg(reelT, 5.8, 6.0)));
      const cremaOpStr = cremaOp.toFixed(3);
      if (cremaOpStr !== prevCremaOp) {
        prevCremaOp = cremaOpStr;
        cremaEl.style.opacity = cremaOpStr;
      }
      if (cremaOp > 0.002) {
        const cremaScale = 1 + 0.07 * seg(reelT, 4.57, 5.38);
        const trStr = `scale(${cremaScale.toFixed(4)})`;
        if (trStr !== prevCremaTransform) {
          prevCremaTransform = trStr;
          cremaEl.style.transform = trStr;
        }
      }

      // 3D spoke tags
      film.updateTags(q > 0 ? tr : reelT);

      // Landing progress L in [0, 1.53]
      let landingMoving = false;
      if (reduced) {
        landingL = q >= 0.995 ? 1.53 : 0;
      } else {
        const dir = q >= 0.995 ? 1 : -4.12;
        const nextL = clamp(landingL + dir * dtSec, 0, 1.53);
        if (Math.abs(nextL - landingL) > 0.0001) {
          landingL = nextL;
          landingMoving = true;
        }
      }

      const spin = reduced && q >= 0.995 ? 1 : eio(seg(landingL, 0, 0.6));
      const labelsVal = reduced && q >= 0.995 ? 1 : smooth(seg(landingL, 0.4, 0.7));
      const navLanding = reduced && q >= 0.995 ? 1 : smooth(seg(landingL, 0.6, 0.8));
      const ctaLine = reduced && q >= 0.995 ? 1 : smooth(seg(landingL, 0.7, 0.83));
      const warm = reduced && q >= 0.995 ? 1 : eio(seg(landingL, 1.17, 1.53));

      // Nav opacity & pointer events
      const navOp =
        q > 0 ? navLanding : 1 - smooth(seg(reelT, 5.85, 6.15));
      const navOpStr = navOp.toFixed(3);
      if (navOpStr !== prevNavOp) {
        prevNavOp = navOpStr;
        navEl.style.opacity = navOpStr;
      }
      const interactiveNav = navOp > 0.5 ? 'auto' : 'none';
      if (interactiveNav !== prevNavPointer) {
        prevNavPointer = interactiveNav;
        navEl.style.pointerEvents = 'none';
        const navChildren = navEl.children;
        for (let i = 0; i < navChildren.length; i++) {
          (navChildren[i] as HTMLElement).style.pointerEvents = interactiveNav;
        }
      }

      // Section 2 stage warmth, beans, labels, pager, CTA
      const bgStr = mixHexColor(warm);
      if (bgStr !== prevRingBg) {
        prevRingBg = bgStr;
        ringEl.style.backgroundColor = bgStr;
      }
      const beanOpStr = lerp(0.55, 1, warm).toFixed(3);
      if (beanOpStr !== prevBeanOp) {
        prevBeanOp = beanOpStr;
        for (const bEl of beansRef.current) {
          if (bEl) bEl.style.opacity = beanOpStr;
        }
      }

      const arcOpStr = (labelsVal * switchLabelsOp).toFixed(3);
      if (arcOpStr !== prevArcOp) {
        prevArcOp = arcOpStr;
        arcLabelsEl.style.opacity = arcOpStr;
      }

      const pagerOpStr = labelsVal.toFixed(3);
      if (pagerOpStr !== prevPagerOp) {
        prevPagerOp = pagerOpStr;
        pagerEl.style.opacity = pagerOpStr;
      }
      const pagerPtr = labelsVal > 0.35 ? 'auto' : 'none';
      if (pagerPtr !== prevPagerPointer) {
        prevPagerPointer = pagerPtr;
        pagerEl.style.pointerEvents = pagerPtr;
      }

      const ctaOpStr = ctaLine.toFixed(3);
      if (ctaOpStr !== prevCtaOp) {
        prevCtaOp = ctaOpStr;
        ctaEl.style.opacity = ctaOpStr;
      }
      const ctaFillStr = warm.toFixed(3);
      if (ctaFillStr !== prevCtaFill) {
        prevCtaFill = ctaFillStr;
        ctaEl.style.setProperty('--fill', ctaFillStr);
      }
      const ctaPtr = ctaLine > 0.35 ? 'auto' : 'none';
      if (ctaPtr !== prevCtaPointer) {
        prevCtaPointer = ctaPtr;
        ctaEl.style.pointerEvents = ctaPtr;
      }

      // Switching physics
      const switching = ring.tickSwitch(nowMs);

      // Line draw-on
      const section2Visible = tr >= 8.3 || q >= 0.995;
      if (section2Visible && !reduced) {
        lineTime += dtSec;
      }

      const lineHi = reduced
        ? 1
        : q < 0.995
          ? 0.3 * smooth(seg(tr, 8.7, 9.0))
          : lerp(0.3, 1, eio(seg(landingL, 0, 0.55)));

      const riseY = reduced ? 0 : -560 * (1 - eout(seg(tr, 8.3, 8.66)));

      // Render Three.js ring carousel whenever clip is opening or open
      if (tr >= 8.2 || q >= 0.995) {
        ring.render({
          riseY,
          landingSpin: spin,
          lineLo: 0,
          lineHi,
          lineTime,
          warm,
        });
      }

      // Circle reveal clip-path
      let clipStr: string;
      if (q >= 0.995 || (reduced && q > 0.5)) {
        clipStr = 'none';
      } else if (tr < 8.3) {
        clipStr = 'circle(0px at 50% 50%)';
      } else {
        const full = Math.hypot(w, vh) * 0.5 + 40;
        const rPx =
          tr >= 9.0 ? full : Math.max(0, evalKnots(tr, CIRCLE_RADIUS_KNOTS) * w);
        const center = ring.getCenterBagScreen();
        clipStr = `circle(${rPx.toFixed(1)}px at ${center.x.toFixed(1)}px ${center.y.toFixed(1)}px)`;
      }
      if (clipStr !== prevClipPath) {
        prevClipPath = clipStr;
        ringEl.style.clipPath = clipStr;
      }

      // Keep looping only while something moves
      return landingMoving || switching || (section2Visible && !reduced);
    };

    const loop = (nowMs: number) => {
      rafId = 0;
      if (destroyed) return;
      const dtSec = Math.min(0.05, Math.max(0, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;

      const keepRunning = updateScene(dtSec, nowMs);
      if (keepRunning) {
        scheduleFrame();
      }
    };

    const runEntrance = () => {
      if (entrancePlayed || destroyed) return;
      entrancePlayed = true;
      document.documentElement.classList.add('in');

      if (!reduced) {
        const optsAnim: KeyframeAnimationOptions = {
          duration: 1000,
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
          fill: 'backwards',
        };

        const navKids = Array.from(navEl.children) as HTMLElement[];
        navKids.forEach((el, i) => {
          el.animate(
            [
              { opacity: 0, transform: 'translateY(-10px)' },
              { opacity: 1, transform: 'translateY(0px)' },
            ],
            { ...optsAnim, delay: i * 80 },
          );
        });

        const hSpans = headlineEl.querySelectorAll('h1 span');
        const spec = headlineEl.querySelector('.oe-spec');
        const targets: HTMLElement[] = [
          ...(Array.from(hSpans) as HTMLElement[]),
          ...(spec ? [spec as HTMLElement] : []),
        ];
        const delays = [220, 340, 460];
        targets.forEach((el, idx) => {
          el.animate(
            [
              { opacity: 0, transform: 'translateY(18px)' },
              { opacity: 1, transform: 'translateY(0px)' },
            ],
            { ...optsAnim, delay: delays[idx] ?? 220 + idx * 120 },
          );
        });

        film.startIntro();
      }
      scheduleFrame();
    };

    doResize();
    updateScene(0, performance.now());

    // Splash decision
    const skipSplash = reduced || window.scrollY > 20;
    let splashCtrl: { destroy: () => void } | null = null;
    if (skipSplash || !splashRef.current) {
      setShowSplash(false);
      runEntrance();
    } else {
      splashCtrl = startSplash(
        splashRef.current,
        () => {
          runEntrance();
        },
        () => {
          setShowSplash(false);
        },
      );
    }

    const onScroll = () => {
      scheduleFrame();
    };
    const onResize = () => {
      doResize();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModal(null);
        return;
      }
      if (modalOpenRef.current || lastQ < 0.995) return;
      if (e.key === 'ArrowLeft') {
        ring.stepBy(-1);
      } else if (e.key === 'ArrowRight') {
        ring.stepBy(1);
      }
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('keydown', onKeyDown);

    return () => {
      destroyed = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
      splashCtrl?.destroy();
      film.destroy();
      ring.destroy();
      ringApiRef.current = null;
    };
  }, []);

  const prevProduct = PRODUCTS[(activeIndex - 1 + PRODUCTS.length) % PRODUCTS.length];
  const activeProduct = PRODUCTS[activeIndex];
  const nextProduct = PRODUCTS[(activeIndex + 1) % PRODUCTS.length];

  const [leftL1, leftL2] = splitLabelLines(prevProduct.notes);
  const [rightL1, rightL2] = splitLabelLines(nextProduct.notes);

  const { ru, ox, oy, small } = layout;
  const pt = (fx: number, fy: number) => `${(ox + fx * ru).toFixed(1)},${(oy + fy * ru).toFixed(1)}`;
  const leftArcD = small
    ? `M ${pt(440, 150)} Q ${pt(530, 92)} ${pt(700, 84)}`
    : `M ${pt(394, 352)} Q ${pt(484, 288)} ${pt(612, 278)}`;
  const rightArcD = small
    ? `M ${pt(745, 84)} Q ${pt(905, 92)} ${pt(1010, 150)}`
    : `M ${pt(892, 306)} Q ${pt(1012, 310)} ${pt(1106, 398)}`;
  const arcFontSize = small ? Math.max(12, 24 * ru) : Math.max(12, 22 * ru);

  const scrollToY = (y: number) => {
    window.scrollTo({ top: y, behavior: isReducedMotion() ? 'auto' : 'smooth' });
  };

  const filteredProducts = PRODUCTS.filter((p) =>
    `${p.name} ${p.notes} ${p.origin} ${p.process}`
      .toLowerCase()
      .includes(searchQuery.trim().toLowerCase()),
  );

  const handleJumpToProduct = (index: number) => {
    setModal(null);
    setSearchQuery('');
    scrollToY(window.innerHeight * 4.0);
    window.setTimeout(() => {
      ringApiRef.current?.goToIndex(index);
    }, 350);
  };

  return (
    <>
      {showSplash && <canvas id="splash" ref={splashRef} aria-hidden="true" />}

      <header className="oe-nav" ref={navRef}>
        <a
          href="#top"
          className="oe-nav-logo"
          onClick={(e) => {
            e.preventDefault();
            scrollToY(0);
          }}
        >
          اوت و
          <br />
          امبر
        </a>

        <nav className="oe-nav-links" ref={navLinksRef} aria-label="منوی اصلی">
          <a
            href="#top"
            className="active"
            onClick={(e) => {
              e.preventDefault();
              scrollToY(0);
            }}
          >
            خانه
          </a>
          <a
            href="#process"
            onClick={(e) => {
              e.preventDefault();
              scrollToY(window.innerHeight * 2.1);
            }}
          >
            فرآیند
          </a>
          <a
            href="#products"
            onClick={(e) => {
              e.preventDefault();
              scrollToY(window.innerHeight * 4.0);
            }}
          >
            محصولات
          </a>
          <a
            href="#roastery"
            onClick={(e) => {
              e.preventDefault();
              setModal('roastery');
            }}
          >
            برشته‌کاری
          </a>
          <a
            href="#about"
            onClick={(e) => {
              e.preventDefault();
              setModal('about');
            }}
          >
            درباره ما
          </a>
        </nav>

        <div className="oe-nav-tools">
          <button
            type="button"
            className="oe-icon-btn"
            aria-label="اعلان‌های برشت تازه"
            onClick={() => setModal('bell')}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 10a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 15 6 10Z" />
              <path d="M10 19.5a2.2 2.2 0 0 0 4 0" />
            </svg>
          </button>

          <button
            type="button"
            className="oe-icon-btn"
            aria-label="جستجوی قهوه‌های تک‌خاستگاه"
            onClick={() => setModal('search')}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m15.5 15.5 5 5" />
            </svg>
          </button>

          <button
            type="button"
            className="oe-signin"
            onClick={() => {
              setSignInSent(false);
              setModal('signin');
            }}
          >
            ورود
          </button>
        </div>
      </header>

      <canvas id="streamCanvas" ref={streamCanvasRef} aria-hidden="true" />

      <main id="top">
        <section className="film" ref={filmSectionRef} aria-label="فیلم عصاره‌گیری اسپرسو">
          <div className="film-stage">
            <canvas id="filmCanvas" ref={filmCanvasRef} aria-hidden="true" />
            <div className="oe-crema" ref={cremaRef} aria-hidden="true">
              کرما
            </div>
            <div className="oe-headline" ref={headlineRef}>
              <h1>
                <span>ریزش در</span>
                <span>مارپیچ.</span>
              </h1>
              <p className="oe-spec">۹۳° · ۹ بار · ۲۸ ثانیه</p>
            </div>
            <canvas id="ribCanvas" ref={ribCanvasRef} aria-hidden="true" />
          </div>
        </section>

        <section className="ringwrap" id="products" aria-label="چرخ‌وفلک قهوه‌های تک‌خاستگاه">
          <div className="ring" ref={ringElRef}>
            <div className="oe-beans" aria-hidden="true">
              {BEAN_DEFS.map((b, idx) => {
                const [cx, cy, cw, ch] = b.crop;
                const wPx = b.w * ru;
                const s = wPx / cw;
                const hPx = ch * s;
                return (
                  <div
                    key={b.id}
                    ref={(el) => {
                      beansRef.current[idx] = el;
                    }}
                    className={`oe-bean ${b.blur ? 'oe-bean-3' : ''}`}
                    style={{
                      left: `${ox + b.x * ru}px`,
                      top: `${oy + b.y * ru}px`,
                      width: `${wPx}px`,
                      height: `${hPx}px`,
                      backgroundImage: `url("${POUR_BEANS_URL}")`,
                      backgroundSize: `${POUR_W * s}px ${POUR_H * s}px`,
                      backgroundPosition: `${-cx * s}px ${-cy * s}px`,
                    }}
                  />
                );
              })}
            </div>

            <div className="ring-stage-canvas" ref={ringMountRef} />

            <svg className="oe-arc-labels" ref={arcLabelsRef} aria-hidden="true">
              <defs>
                <path id="oe-left-arc" d={leftArcD} fill="none" />
                <path id="oe-right-arc" d={rightArcD} fill="none" />
              </defs>
              <text fontSize={arcFontSize}>
                <textPath href="#oe-left-arc" startOffset="0%">
                  <tspan dy="-12">{leftL1}</tspan>
                </textPath>
              </text>
              {leftL2 && (
                <text fontSize={arcFontSize}>
                  <textPath href="#oe-left-arc" startOffset={`${(46 * ru).toFixed(1)}`}>
                    <tspan dy="16">{leftL2}</tspan>
                  </textPath>
                </text>
              )}
              <text fontSize={arcFontSize}>
                <textPath href="#oe-right-arc" startOffset="0%">
                  <tspan dy="-10">{rightL1}</tspan>
                </textPath>
              </text>
              {rightL2 && (
                <text fontSize={arcFontSize}>
                  <textPath href="#oe-right-arc" startOffset={`${(40 * ru).toFixed(1)}`}>
                    <tspan dy="16">{rightL2}</tspan>
                  </textPath>
                </text>
              )}
            </svg>

            <div className="oe-pager" ref={pagerRef} role="tablist" aria-label="انتخاب قهوه">
              {PRODUCTS.map((p, idx) => (
                <button
                  key={p.name}
                  type="button"
                  role="tab"
                  aria-selected={idx === activeIndex}
                  aria-current={idx === activeIndex ? 'true' : undefined}
                  aria-label={`مشاهده ${p.name}`}
                  onClick={() => ringApiRef.current?.goToIndex(idx)}
                />
              ))}
            </div>

            <button
              type="button"
              className="oe-cta"
              ref={ctaRef}
              onClick={() => setModal('taste')}
            >
              چشیدن مارپیچ
            </button>
          </div>
        </section>
      </main>

      {modal && (
        <div
          className="oe-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setModal(null)}
        >
          <div className="oe-modal" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="oe-modal-close"
              aria-label="بستن"
              onClick={() => setModal(null)}
            >
              <X size={18} />
            </button>

            {modal === 'taste' && (
              <>
                <h2 className="oe-modal-title">{activeProduct.name}</h2>
                <p className="oe-modal-sub">{activeProduct.notes}</p>
                <div className="oe-modal-body space-y-2">
                  <p>
                    <strong>خاستگاه:</strong> {activeProduct.origin}
                  </p>
                  <p>
                    <strong>ارتفاع:</strong> {activeProduct.elevation}
                  </p>
                  <p>
                    <strong>فرآوری:</strong> {activeProduct.process}
                  </p>
                  <p>
                    <strong>درجه برشت:</strong> {activeProduct.roast}
                  </p>
                  <p className="pt-2 text-xs opacity-75">
                    عصاره‌گیری‌شده در دمای ۹۳° · فشار ۹ بار · زمان ۲۸ ثانیه. ارسال ظرف ۴۸ ساعت پس از برشت.
                  </p>
                </div>
                <button
                  type="button"
                  className="oe-modal-btn"
                  onClick={() => setModal(null)}
                >
                  بازگشت به مجموعه
                </button>
              </>
            )}

            {modal === 'search' && (
              <>
                <h2 className="oe-modal-title">قهوه‌های تک‌خاستگاه</h2>
                <p className="oe-modal-sub">مستقیماً به هر دانه روی حلقه بروید.</p>
                <input
                  type="text"
                  className="oe-modal-input"
                  placeholder="جستجوی خاستگاه، یادداشت طعمی یا فرآوری..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  autoFocus
                />
                <div className="mt-4 space-y-1">
                  {filteredProducts.map((p) => {
                    const idx = PRODUCTS.indexOf(p);
                    return (
                      <button
                        key={p.name}
                        type="button"
                        className="w-full text-right px-3 py-2 rounded-lg hover:bg-black/5 flex items-center justify-between text-sm"
                        onClick={() => handleJumpToProduct(idx)}
                      >
                        <span className="font-semibold">{p.name}</span>
                        <span className="opacity-70">{p.notes.split(' · ')[1]}</span>
                      </button>
                    );
                  })}
                  {filteredProducts.length === 0 && (
                    <p className="text-sm opacity-65 py-2">موردی پیدا نشد.</p>
                  )}
                </div>
              </>
            )}

            {modal === 'bell' && (
              <>
                <h2 className="oe-modal-title">عرضه برشت تازه</h2>
                <p className="oe-modal-sub">ارسال دسته‌های کوچک هر سه‌شنبه و جمعه.</p>
                <div className="oe-modal-body space-y-3">
                  <p>
                    <strong>آنتیوکیا — پارت ۰۴ اورائو:</strong> ۴۸ ساعت استراحت داده شده، با شیرینی تافی در اسپرسو.
                  </p>
                  <p>
                    <strong>یرگاچف — طبیعی گدب:</strong> با عطر ترنج، بازگشت به موجودی صبح جمعه.
                  </p>
                </div>
              </>
            )}

            {modal === 'signin' && (
              <>
                <h2 className="oe-modal-title">حساب برشته‌کاری</h2>
                <p className="oe-modal-sub">مدیریت اشتراک چشایی و یادداشت‌های برشت.</p>
                {signInSent ? (
                  <p className="oe-modal-body">
                    لینک ورود به نشانی <strong>{signInEmail}</strong> ارسال شد.
                  </p>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (signInEmail.trim()) setSignInSent(true);
                    }}
                  >
                    <label className="block text-sm font-medium">
                      نشانی ایمیل
                      <input
                        type="email"
                        required
                        className="oe-modal-input"
                        placeholder="you@example.com"
                        dir="ltr"
                        value={signInEmail}
                        onChange={(e) => setSignInEmail(e.target.value)}
                      />
                    </label>
                    <button type="submit" className="oe-modal-btn">
                      ارسال لینک ورود
                    </button>
                  </form>
                )}
              </>
            )}

            {modal === 'roastery' && (
              <>
                <h2 className="oe-modal-title">برشته‌کاری</h2>
                <p className="oe-modal-sub">پروفایل‌های درام کوچک برای کرمایی متعادل.</p>
                <p className="oe-modal-body">
                  هر تک‌خاستگاه به سفارش روی درام‌های چدنی برشته می‌شود، ۴۸ ساعت برای تثبیت عطرها استراحت می‌کند و با استاندارد عصاره‌گیری ۹۳ درجه و ۹ بار تنظیم می‌گردد.
                </p>
              </>
            )}

            {modal === 'about' && (
              <>
                <h2 className="oe-modal-title">درباره اوت و امبر</h2>
                <p className="oe-modal-sub">ساخته‌شده برای ریزش‌های آرام و شیرینی شفاف.</p>
                <p className="oe-modal-body">
                  اوت و امبر شش میکرو‌لات فصلی را از برزیل، اتیوپی، کلمبیا و کاستاریکا تأمین می‌کند تا یادداشت‌های طعمی شفاف و بافتی مخملی را در هر مارپیچ عصاره‌گیری به نمایش بگذارد.
                </p>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
