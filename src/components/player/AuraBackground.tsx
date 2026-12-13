import { useMemo } from "react";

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
}

const COSMOS_STARS = [
  { x: 3, y: 8, size: 1.5, opacity: 0.6 },
  { x: 8, y: 22, size: 2, opacity: 0.7 },
  { x: 12, y: 64, size: 1, opacity: 0.4 },
  { x: 15, y: 42, size: 2, opacity: 0.8 },
  { x: 18, y: 88, size: 1.5, opacity: 0.5 },
  { x: 22, y: 14, size: 1, opacity: 0.4 },
  { x: 25, y: 55, size: 2.5, opacity: 0.9 },
  { x: 28, y: 31, size: 1.5, opacity: 0.6 },
  { x: 32, y: 76, size: 1, opacity: 0.5 },
  { x: 35, y: 19, size: 2, opacity: 0.7 },
  { x: 38, y: 92, size: 1.5, opacity: 0.6 },
  { x: 42, y: 48, size: 1, opacity: 0.4 },
  { x: 45, y: 5, size: 2.5, opacity: 0.8 },
  { x: 48, y: 68, size: 1.5, opacity: 0.5 },
  { x: 52, y: 27, size: 2, opacity: 0.7 },
  { x: 55, y: 84, size: 1.6, opacity: 0.4 },
  { x: 58, y: 12, size: 1.5, opacity: 0.6 },
  { x: 62, y: 59, size: 2, opacity: 0.8 },
  { x: 65, y: 38, size: 1, opacity: 0.5 },
  { x: 68, y: 95, size: 2.5, opacity: 0.9 },
  { x: 72, y: 16, size: 1.5, opacity: 0.6 },
  { x: 75, y: 72, size: 2, opacity: 0.7 },
  { x: 78, y: 45, size: 1, opacity: 0.4 },
  { x: 82, y: 83, size: 2, opacity: 0.8 },
  { x: 85, y: 24, size: 1.5, opacity: 0.5 },
  { x: 88, y: 61, size: 1, opacity: 0.4 },
  { x: 92, y: 9, size: 2.5, opacity: 0.9 },
  { x: 95, y: 52, size: 1.5, opacity: 0.6 },
  { x: 97, y: 89, size: 2, opacity: 0.7 },
  { x: 6, y: 35, size: 1.5, opacity: 0.5 },
  { x: 14, y: 78, size: 2, opacity: 0.8 },
  { x: 20, y: 49, size: 1, opacity: 0.4 },
  { x: 29, y: 6, size: 1.5, opacity: 0.6 },
  { x: 36, y: 63, size: 2, opacity: 0.7 },
  { x: 44, y: 34, size: 1, opacity: 0.4 },
  { x: 51, y: 91, size: 2.5, opacity: 0.9 },
  { x: 59, y: 46, size: 1.5, opacity: 0.5 },
  { x: 66, y: 74, size: 2, opacity: 0.8 },
  { x: 73, y: 3, size: 1, opacity: 0.4 },
  { x: 81, y: 57, size: 1.5, opacity: 0.6 },
  { x: 89, y: 39, size: 2, opacity: 0.7 },
  { x: 96, y: 79, size: 1, opacity: 0.5 },
  { x: 11, y: 93, size: 2.5, opacity: 0.8 },
  { x: 24, y: 25, size: 1.5, opacity: 0.6 },
  { x: 33, y: 82, size: 2, opacity: 0.7 },
  { x: 47, y: 56, size: 1, opacity: 0.4 },
  { x: 56, y: 18, size: 2, opacity: 0.8 },
  { x: 69, y: 65, size: 1.5, opacity: 0.5 },
  { x: 77, y: 87, size: 2, opacity: 0.7 },
  { x: 84, y: 11, size: 1, opacity: 0.4 },
  { x: 93, y: 71, size: 2.5, opacity: 0.9 },
  { x: 2, y: 58, size: 1.5, opacity: 0.6 },
  { x: 16, y: 5, size: 2, opacity: 0.7 },
  { x: 26, y: 44, size: 1, opacity: 0.4 },
  { x: 39, y: 73, size: 1.5, opacity: 0.5 },
  { x: 54, y: 79, size: 2, opacity: 0.8 },
  { x: 63, y: 29, size: 1, opacity: 0.4 },
  { x: 71, y: 51, size: 2.5, opacity: 0.9 },
  { x: 87, y: 96, size: 1.5, opacity: 0.6 },
  { x: 98, y: 30, size: 2, opacity: 0.7 },
];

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
}: AuraBackgroundProps) {
  const factor = (brightness / 100) * 1.4;
  const centerPercent = position === "left" ? "35%" : "55%";
  const shouldShowAura = glowEnabled && brightness > 0 && !isIdle && isPlaying;
  const shouldShowCosmos = cosmosEnabled && !shouldShowAura;

  const duration1 = 18 / Math.max(0.2, animSpeed);
  const duration2 = 22 / Math.max(0.2, animSpeed);
  const duration3 = 14 / Math.max(0.2, animSpeed);

  const starsLayer = useMemo(
    () =>
      COSMOS_STARS.map((star, i) => (
        <div
          key={i}
          className="absolute bg-white rounded-full"
          style={{
            width: `${star.size}px`,
            height: `${star.size}px`,
            left: `${star.x}%`,
            top: `${star.y}%`,
            opacity: star.opacity,
          }}
        />
      )),
    []
  );

  return (
    <div className="fixed inset-0 w-screen h-screen pointer-events-none z-0 overflow-hidden select-none bg-[#07070a]">
      <div
        className="absolute inset-0 w-full h-full pointer-events-none"
        style={{
          opacity: shouldShowCosmos ? 1 : 0,
          transition: shouldShowAura
            ? "opacity 1s ease-out"
            : glowEnabled
            ? "opacity 2s ease-out 1.2s"
            : "opacity 1s ease-out",
          transform: "translate3d(0, 0, 0)",
        }}
      >
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(circle at 25% 25%, rgba(255, 204, 0, 0.06) 0%, transparent 45%), radial-gradient(circle at 75% 75%, rgba(88, 28, 135, 0.16) 0%, transparent 50%), linear-gradient(135deg, #030305 0%, #080712 50%, #030305 100%)",
          }}
        />
        <div className="absolute inset-0 opacity-60">{starsLayer}</div>
      </div>

      <div
        className="absolute inset-0 w-full h-full pointer-events-none"
        style={{
          opacity: shouldShowAura ? Math.min(1, factor) : 0,
          transition: `opacity ${transitionDuration}s ease-out`,
          transform: "translate3d(0, 0, 0)",
        }}
      >
        <div
          className="absolute inset-0 w-full h-full"
          style={{
            background: `radial-gradient(ellipse 85% 75% at ${centerPercent} 50%, ${colors.c1} 0%, ${colors.c2} 38%, transparent 74%)`,
            opacity: 0.42,
            transition: "background 0.6s ease-out",
          }}
        />

        <div
          className="absolute will-change-transform rounded-full"
          style={{
            width: "75vw",
            height: "75vw",
            maxWidth: "1150px",
            maxHeight: "1150px",
            top: "50%",
            left: centerPercent,
            background: `radial-gradient(circle, ${colors.c1} 0%, transparent 68%)`,
            animation: `aura-morph-1 ${duration1}s ease-in-out infinite`,
            animationPlayState: isPlaying ? "running" : "paused",
            opacity: 0.55,
          }}
        />

        <div
          className="absolute will-change-transform rounded-full"
          style={{
            width: "65vw",
            height: "65vw",
            maxWidth: "980px",
            maxHeight: "980px",
            top: "50%",
            left: centerPercent,
            background: `radial-gradient(circle, ${colors.c2} 0%, transparent 68%)`,
            animation: `aura-morph-2 ${duration2}s ease-in-out infinite`,
            animationPlayState: isPlaying ? "running" : "paused",
            opacity: 0.5,
          }}
        />

        <div
          className="absolute will-change-transform rounded-full"
          style={{
            width: "52vw",
            height: "52vw",
            maxWidth: "800px",
            maxHeight: "800px",
            top: "50%",
            left: centerPercent,
            background: `radial-gradient(circle, ${colors.c3} 0%, transparent 68%)`,
            animation: `aura-morph-3 ${duration3}s ease-in-out infinite`,
            animationPlayState: isPlaying ? "running" : "paused",
            opacity: 0.45,
          }}
        />
      </div>
    </div>
  );
}
