import { useEffect, useMemo, useRef } from "react";
import { useBgSettings, type BgSettings } from "../../utils/bgSettings";

interface AuraBackgroundProps {
  colors: { c1: string; c2: string; c3: string };
  isPlaying: boolean;
  position?: "center" | "left";
  brightness?: number;
  glowEnabled?: boolean;
  cosmosEnabled?: boolean;
  isIdle?: boolean;
  transitionDuration?: number;
  animSpeed?: number;
  overlay?: boolean;
}

let overlayAuraCount = 0;
const overlayAuraListeners = new Set<() => void>();
function notifyOverlayAuraListeners() {
  overlayAuraListeners.forEach((fn) => fn());
}

type RGB = [number, number, number];

interface StarItem {
  x: number;
  y: number;
  depth: number;
  size: number;
  alpha: number;
  phase: number;
  twinkle: number;
  rgb: string;
  hero: boolean;
}

interface MeteorItem {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  len: number;
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = ln - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

function parseColor(input: string): RGB {
  const raw = input.trim();
  if (raw.startsWith("#")) {
    const hex = raw.slice(1);
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
      ];
    }
    if (hex.length >= 6) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ];
    }
  }
  const hslMatch = raw.match(/hsl\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%/i);
  if (hslMatch) {
    return hslToRgb(
      ((parseFloat(hslMatch[1]) % 360) + 360) % 360,
      parseFloat(hslMatch[2]),
      parseFloat(hslMatch[3])
    );
  }
  const rgbMatch = raw.match(/rgb\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgbMatch) {
    return [
      Math.round(parseFloat(rgbMatch[1])),
      Math.round(parseFloat(rgbMatch[2])),
      Math.round(parseFloat(rgbMatch[3])),
    ];
  }
  return [100, 110, 180];
}

function applySaturation(rgb: RGB, satFactor: number): RGB {
  const l = rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114;
  return [
    Math.max(0, Math.min(255, Math.round(l + (rgb[0] - l) * satFactor))),
    Math.max(0, Math.min(255, Math.round(l + (rgb[1] - l) * satFactor))),
    Math.max(0, Math.min(255, Math.round(l + (rgb[2] - l) * satFactor))),
  ];
}

function seededRand(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function buildStars(count: number): StarItem[] {
  const list: StarItem[] = [];
  for (let i = 0; i < count; i++) {
    const r1 = seededRand(i * 3.17 + 1.1);
    const r2 = seededRand(i * 7.31 + 2.9);
    const r3 = seededRand(i * 11.13 + 5.7);
    const r4 = seededRand(i * 17.41 + 9.3);
    const depth = r3 < 0.58 ? 0.35 : r3 < 0.9 ? 0.7 : 1;
    const hero = depth === 1 && r4 > 0.72;
    const rgb =
      i % 11 === 0
        ? "255,228,196"
        : i % 7 === 0
        ? "198,222,255"
        : i % 19 === 0
        ? "255,214,232"
        : "255,255,255";
    list.push({
      x: r1,
      y: r2,
      depth,
      size: hero ? 1.85 + r4 * 0.85 : 0.45 + depth * 0.95 + r4 * 0.35,
      alpha: hero ? 0.95 : 0.16 + depth * 0.42 + r4 * 0.22,
      phase: r1 * Math.PI * 2,
      twinkle: 0.45 + r2 * 1.15,
      rgb,
      hero,
    });
  }
  return list;
}

function ReworkBackdrop({
  colors,
  isPlaying,
  position,
  brightness,
  glowEnabled,
  cosmosEnabled,
  isIdle,
  transitionDuration,
  animSpeed,
  bg,
  overlay,
}: {
  colors: { c1: string; c2: string; c3: string };
  isPlaying: boolean;
  position: "center" | "left";
  brightness: number;
  glowEnabled: boolean;
  cosmosEnabled: boolean;
  isIdle: boolean;
  transitionDuration: number;
  animSpeed: number;
  bg: BgSettings;
  overlay: boolean;
}) {
  const meshRef = useRef<HTMLCanvasElement | null>(null);
  const starRef = useRef<HTMLCanvasElement | null>(null);
  const grainRef = useRef<HTMLDivElement | null>(null);
  const starsDataRef = useRef<StarItem[]>(buildStars(bg.cosmosDensity));
  const meteorsRef = useRef<MeteorItem[]>([]);
  const nextMeteorRef = useRef<number>(4 + Math.random() * 5);
  const overlayRef = useRef(overlay);

  const liveRef = useRef({
    c1: parseColor(colors.c1),
    c2: parseColor(colors.c2),
    c3: parseColor(colors.c3),
    t1: parseColor(colors.c1),
    t2: parseColor(colors.c2),
    t3: parseColor(colors.c3),
    energy: glowEnabled && brightness > 0 && !isIdle ? (isPlaying ? 1 : bg.auraPauseDim / 100) : 0,
    cx: position === "left" ? 0.32 : 0.52,
    phase: 0,
    isPlaying,
    position,
    brightness,
    glowEnabled,
    cosmosEnabled,
    isIdle,
    transitionDuration,
    animSpeed,
    bg,
  });

  useEffect(() => {
    starsDataRef.current = buildStars(bg.cosmosDensity);
  }, [bg.cosmosDensity]);

  useEffect(() => {
    if (!overlay) return;
    overlayAuraCount += 1;
    notifyOverlayAuraListeners();
    return () => {
      overlayAuraCount = Math.max(0, overlayAuraCount - 1);
      notifyOverlayAuraListeners();
    };
  }, [overlay]);

  const sat = bg.auraSaturation / 100;
  liveRef.current.t1 = applySaturation(parseColor(colors.c1), sat);
  liveRef.current.t2 = applySaturation(parseColor(colors.c2), sat);
  liveRef.current.t3 = applySaturation(parseColor(colors.c3), sat);
  liveRef.current.isPlaying = isPlaying;
  liveRef.current.position = position;
  liveRef.current.brightness = brightness;
  liveRef.current.glowEnabled = glowEnabled;
  liveRef.current.cosmosEnabled = cosmosEnabled;
  liveRef.current.isIdle = isIdle;
  liveRef.current.transitionDuration = transitionDuration;
  liveRef.current.animSpeed = animSpeed;
  liveRef.current.bg = bg;
  overlayRef.current = overlay;

  const grainUrl = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = 96;
    c.height = 96;
    const ctx = c.getContext("2d");
    if (!ctx) return "";
    const img = ctx.createImageData(96, 96);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.floor(Math.random() * 255);
      img.data[i] = v;
      img.data[i + 1] = v;
      img.data[i + 2] = v;
      img.data[i + 3] = 16;
    }
    ctx.putImageData(img, 0, 0);
    return c.toDataURL("image/png");
  }, []);

  useEffect(() => {
    const mesh = meshRef.current;
    const stars = starRef.current;
    if (!mesh || !stars) return;

    const mctx = mesh.getContext("2d", { alpha: false });
    const sctx = stars.getContext("2d");
    if (!mctx || !sctx) return;

    const MW = 128;
    const MH = 76;
    mesh.width = MW;
    mesh.height = MH;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      stars.width = Math.max(1, Math.floor(window.innerWidth * dpr));
      stars.height = Math.max(1, Math.floor(window.innerHeight * dpr));
    };
    resize();
    window.addEventListener("resize", resize);

    const drawBlob = (x: number, y: number, r: number, rgb: RGB, alpha: number) => {
      if (alpha <= 0.002) return;
      const g = mctx.createRadialGradient(x, y, 0, x, y, r);
      const rs = Math.round(rgb[0]);
      const gs = Math.round(rgb[1]);
      const bs = Math.round(rgb[2]);
      g.addColorStop(0, `rgba(${rs},${gs},${bs},${alpha.toFixed(4)})`);
      g.addColorStop(0.45, `rgba(${rs},${gs},${bs},${(alpha * 0.44).toFixed(4)})`);
      g.addColorStop(1, `rgba(${rs},${gs},${bs},0)`);
      mctx.fillStyle = g;
      mctx.fillRect(0, 0, MW, MH);
    };

    let raf = 0;
    let last = performance.now();
    let lastDraw = 0;
    let focused = document.hasFocus();
    let stopped = false;

    const isPaused = () =>
      document.hidden || (!overlayRef.current && overlayAuraCount > 0);

    const stopLoop = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };

    const startLoop = () => {
      if (stopped || raf || isPaused()) return;
      last = performance.now();
      raf = requestAnimationFrame(loop);
    };

    const loop = (now: number) => {
      raf = 0;
      if (stopped || isPaused()) return;

      const minInterval = focused ? 33 : 83;
      const shouldDraw = lastDraw === 0 || now - lastDraw >= minInterval;
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      if (shouldDraw) {
        last = now;
        lastDraw = now;
      }

      if (shouldDraw && !document.body.classList.contains("is-resizing")) {
        const s = liveRef.current;
        const cfg = s.bg;

        const cRate = 1 - Math.exp(-dt * (2.6 / Math.max(0.35, s.transitionDuration)));
        for (let i = 0; i < 3; i++) {
          s.c1[i] += (s.t1[i] - s.c1[i]) * cRate;
          s.c2[i] += (s.t2[i] - s.c2[i]) * cRate;
          s.c3[i] += (s.t3[i] - s.c3[i]) * cRate;
        }

        const auraActive = s.glowEnabled && s.brightness > 0 && !s.isIdle;
        const targetEnergy = auraActive
          ? (s.isPlaying ? 1 : cfg.auraPauseDim / 100) * (s.brightness / 100)
          : 0;
        s.energy += (targetEnergy - s.energy) * (1 - Math.exp(-dt * 2.8));

        const targetCx = s.position === "left" ? 0.31 : 0.52;
        s.cx += (targetCx - s.cx) * (1 - Math.exp(-dt * 3.2));

        const flowSpeed = (s.isPlaying ? 0.44 : 0.14) * Math.max(0.2, s.animSpeed);
        s.phase += dt * flowSpeed;
        const p = s.phase;
        const e = s.energy;

        mctx.globalCompositeOperation = "source-over";
        mctx.fillStyle = "#050508";
        mctx.fillRect(0, 0, MW, MH);

        if (s.cosmosEnabled && cfg.cosmosNebula) {
          const nebAlpha = Math.max(0.03, 0.11 * (1 - Math.min(0.7, e * 0.65)));
          const band = mctx.createLinearGradient(0, MH * 0.9, MW, MH * 0.1);
          band.addColorStop(0, "rgba(18,22,38,0)");
          band.addColorStop(0.38, `rgba(110,126,168,${(nebAlpha * 0.45).toFixed(4)})`);
          band.addColorStop(0.5, `rgba(165,178,210,${(nebAlpha * 0.62).toFixed(4)})`);
          band.addColorStop(0.64, `rgba(104,116,154,${(nebAlpha * 0.36).toFixed(4)})`);
          band.addColorStop(1, "rgba(18,22,38,0)");
          mctx.fillStyle = band;
          mctx.fillRect(0, 0, MW, MH);
        }

        if (e > 0.004) {
          mctx.globalCompositeOperation = "screen";
          const cx = s.cx * MW;

          if (cfg.auraStyle === "silk") {
            drawBlob(
              cx + Math.sin(p * 0.85) * MW * 0.11,
              MH * (0.48 + Math.cos(p * 0.62) * 0.14),
              MW * 0.66,
              s.c1,
              0.46 * e
            );
            drawBlob(
              cx + MW * 0.14 + Math.cos(p * 0.68) * MW * 0.12,
              MH * (0.58 + Math.sin(p * 0.54) * 0.15),
              MW * 0.58,
              s.c2,
              0.36 * e
            );
            drawBlob(
              cx - MW * 0.13 + Math.sin(p * 0.5 + 1.8) * MW * 0.1,
              MH * (0.34 + Math.cos(p * 0.78 + 0.8) * 0.12),
              MW * 0.5,
              s.c3,
              0.28 * e
            );
          } else if (cfg.auraStyle === "horizon") {
            drawBlob(
              cx + Math.sin(p * 0.55) * MW * 0.09,
              MH * 1.04,
              MW * 0.78,
              s.c1,
              0.56 * e
            );
            drawBlob(
              cx + MW * 0.16 + Math.cos(p * 0.48) * MW * 0.1,
              MH * 0.96,
              MW * 0.54,
              s.c2,
              0.38 * e
            );
            drawBlob(
              cx - MW * 0.18 + Math.sin(p * 0.42 + 1.2) * MW * 0.08,
              MH * 0.92,
              MW * 0.48,
              s.c3,
              0.3 * e
            );
          } else if (cfg.auraStyle === "corona") {
            const breathe = 1 + Math.sin(p * 1.15) * 0.08;
            drawBlob(cx, MH * 0.5, MW * 0.48 * breathe, s.c1, 0.52 * e);
            drawBlob(
              cx + Math.cos(p * 0.9) * MW * 0.06,
              MH * (0.5 + Math.sin(p * 0.9) * 0.06),
              MW * 0.34 * breathe,
              s.c2,
              0.34 * e
            );
            drawBlob(
              cx - Math.cos(p * 0.75) * MW * 0.07,
              MH * (0.48 - Math.sin(p * 0.7) * 0.05),
              MW * 0.28,
              s.c3,
              0.24 * e
            );
          } else {
            drawBlob(
              cx + Math.sin(p * 0.45) * MW * 0.06,
              MH * 0.5,
              MW * 0.62,
              s.c1,
              0.24 * e
            );
            drawBlob(
              cx + Math.cos(p * 0.35) * MW * 0.08,
              MH * 0.6,
              MW * 0.52,
              s.c2,
              0.16 * e
            );
          }

          mctx.globalCompositeOperation = "source-over";
        }

        sctx.clearRect(0, 0, stars.width, stars.height);
        if (s.cosmosEnabled) {
          const sw = stars.width;
          const sh = stars.height;
          const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
          const starBright = cfg.cosmosBrightness / 100;
          const auraAtten = 1 - Math.min(1, e) * (1 - cfg.starOverAura / 100);
          const globalStar = starBright * auraAtten;
          const t = now * 0.001;
          const drift = cfg.cosmosDrift;
          const list = starsDataRef.current;

          for (let i = 0; i < list.length; i++) {
            const st = list[i];
            const tw = 0.62 + 0.38 * Math.sin(t * st.twinkle + st.phase);
            const a = Math.min(1, st.alpha * tw * globalStar);
            if (a < 0.025) continue;

            const ox = ((st.x + t * 0.0022 * st.depth * drift) % 1 + 1) % 1;
            const oy = ((st.y - t * 0.0008 * st.depth * drift) % 1 + 1) % 1;
            const px = ox * sw;
            const py = oy * sh;
            const rad = st.size * dpr;

            sctx.fillStyle = `rgba(${st.rgb},${a.toFixed(3)})`;
            sctx.beginPath();
            sctx.arc(px, py, rad, 0, Math.PI * 2);
            sctx.fill();

            if (st.hero && a > 0.22) {
              const arm = rad * 4.2;
              sctx.strokeStyle = `rgba(${st.rgb},${(a * 0.42).toFixed(3)})`;
              sctx.lineWidth = Math.max(0.8, dpr * 0.7);
              sctx.beginPath();
              sctx.moveTo(px - arm, py);
              sctx.lineTo(px + arm, py);
              sctx.moveTo(px, py - arm);
              sctx.lineTo(px, py + arm);
              sctx.stroke();
            }
          }

          if (cfg.cosmosMeteors) {
            nextMeteorRef.current -= dt;
            if (nextMeteorRef.current <= 0) {
              nextMeteorRef.current = 5.5 + Math.random() * 8.5;
              const startX = (0.15 + Math.random() * 0.8) * sw;
              const startY = Math.random() * 0.38 * sh;
              const speed = (0.48 + Math.random() * 0.28) * Math.max(sw, sh);
              const angle = Math.PI * (0.74 + Math.random() * 0.1);
              meteorsRef.current.push({
                x: startX,
                y: startY,
                vx: Math.cos(angle) * speed,
                vy: Math.sin(angle) * speed,
                life: 0,
                maxLife: 0.65 + Math.random() * 0.35,
                len: (90 + Math.random() * 90) * dpr,
              });
            }

            const active: MeteorItem[] = [];
            for (const m of meteorsRef.current) {
              m.life += dt;
              if (m.life >= m.maxLife) continue;
              m.x += m.vx * dt;
              m.y += m.vy * dt;
              const prog = m.life / m.maxLife;
              const ma = Math.sin(prog * Math.PI) * 0.72 * Math.max(0.35, globalStar);
              const mag = Math.hypot(m.vx, m.vy) || 1;
              const tx = m.x - (m.vx / mag) * m.len;
              const ty = m.y - (m.vy / mag) * m.len;
              const grad = sctx.createLinearGradient(m.x, m.y, tx, ty);
              grad.addColorStop(0, `rgba(255,255,255,${ma.toFixed(3)})`);
              grad.addColorStop(0.35, `rgba(210,228,255,${(ma * 0.45).toFixed(3)})`);
              grad.addColorStop(1, "rgba(255,255,255,0)");
              sctx.strokeStyle = grad;
              sctx.lineWidth = Math.max(1, 1.3 * dpr);
              sctx.beginPath();
              sctx.moveTo(m.x, m.y);
              sctx.lineTo(tx, ty);
              sctx.stroke();
              active.push(m);
            }
            meteorsRef.current = active;
          } else {
            meteorsRef.current = [];
          }
        }
      }

      raf = requestAnimationFrame(loop);
    };

    const onVisibility = () => {
      if (isPaused()) {
        stopLoop();
      } else {
        startLoop();
      }
    };
    const onFocus = () => {
      focused = true;
      startLoop();
    };
    const onBlur = () => {
      focused = false;
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    overlayAuraListeners.add(onVisibility);

    startLoop();
    return () => {
      stopped = true;
      stopLoop();
      overlayAuraListeners.delete(onVisibility);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return (
    <div className="fixed inset-0 w-screen h-screen pointer-events-none z-0 overflow-hidden select-none bg-[#050508]">
      <canvas ref={meshRef} className="w-full h-full block" />
      <canvas ref={starRef} className="absolute inset-0 w-full h-full block pointer-events-none" />
      {bg.cosmosGrain && grainUrl && (
        <div
          ref={grainRef}
          className="absolute inset-0 pointer-events-none opacity-45"
          style={{ backgroundImage: `url(${grainUrl})`, backgroundRepeat: "repeat" }}
        />
      )}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(ellipse 88% 88% at 50% 48%, transparent 38%, rgba(3,3,6,0.72) 100%)",
        }}
      />
    </div>
  );
}

export default function AuraBackground({
  colors,
  isPlaying,
  position = "center",
  brightness = 100,
  glowEnabled = true,
  cosmosEnabled = true,
  isIdle = false,
  transitionDuration = 1.5,
  animSpeed = 1.0,
  overlay = false,
}: AuraBackgroundProps) {
  const bg = useBgSettings();

  useEffect(() => {
    const reworkAuraOn =
      Boolean(glowEnabled) && brightness > 0 && !isIdle && (isPlaying || bg.auraPauseDim > 0);
    document.documentElement.dataset.aura = reworkAuraOn ? "on" : "off";
  }, [glowEnabled, brightness, isIdle, isPlaying, bg.auraPauseDim]);


  return (
    <ReworkBackdrop
      colors={colors}
      isPlaying={isPlaying}
      position={position}
      brightness={brightness}
      glowEnabled={glowEnabled}
      cosmosEnabled={cosmosEnabled}
      isIdle={isIdle}
      transitionDuration={transitionDuration}
      animSpeed={animSpeed}
      bg={bg}
      overlay={overlay}
    />
  );
}
