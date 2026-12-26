import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PlaybackClock } from "../../utils/playbackTime";
import { LyricLine } from "../../utils/lrcParser";

interface KaraokeLyricsViewProps {
  lyrics: LyricLine[];
  currentLineIndex: number;
  activeLineRef: React.RefObject<HTMLDivElement | null>;
  onLineClick: (time: number) => void;
  playbackClock?: PlaybackClock;
  isOpen?: boolean;
  isPlaying?: boolean;
}

function IntroCountdownOverlay({
  playbackClock,
  firstTime,
  visible,
  isPlaying,
}: {
  playbackClock: PlaybackClock;
  firstTime: number;
  visible: boolean;
  isPlaying: boolean;
}) {
  const currentTime = useSyncExternalStore(
    playbackClock.subscribe,
    playbackClock.getSnapshot
  );
  const remaining = firstTime - currentTime;
  const enteredDigitsRef = useRef(false);
  if (remaining > 3.25) enteredDigitsRef.current = false;
  if (remaining <= 3.15) enteredDigitsRef.current = true;
  const active = visible && firstTime > 2 && remaining > 0;
  const showNumber = enteredDigitsRef.current;
  const digit = Math.min(3, Math.max(1, Math.ceil(Math.max(0.01, remaining))));

  return (
    <div
      style={{
        opacity: active ? 1 : 0,
        transform: active ? "translate3d(-50%, 0, 0) scale(1)" : "translate3d(-50%, -18px, 0) scale(1.16)",
        transition:
          "opacity 520ms cubic-bezier(0.22, 1, 0.36, 1), transform 520ms cubic-bezier(0.22, 1, 0.36, 1)",
      }}
      className="pointer-events-none select-none absolute left-1/2 bottom-full mb-5 flex items-center justify-center px-6 py-3 overflow-visible"
    >
      {showNumber ? (
        <span
          key={digit}
          style={{ animationPlayState: isPlaying ? "running" : "paused" }} className="nx-digit-pop text-[clamp(2.6rem,4.4vw,3.8rem)] font-bold font-mono text-white leading-none will-change-[transform,opacity]"
        >
          {digit}
        </span>
      ) : (
        <div className="flex items-center gap-3 px-2 py-2 overflow-visible">
          {[0, 1, 2].map((i) => (
            <svg
              key={i}
              width="16"
              height="16"
              viewBox="0 0 16 16"
              style={{
                animationDelay: `${i * 0.22}s`,
                animationPlayState: isPlaying ? "running" : "paused",
              }}
              className="nx-dot-wave block overflow-visible will-change-[transform,opacity]"
            >
              <circle cx="8" cy="8" r="4.5" fill="rgba(255,255,255,0.88)" />
            </svg>
          ))}
        </div>
      )}
    </div>
  );
}

export default function KaraokeLyricsView({
  lyrics,
  currentLineIndex,
  activeLineRef,
  onLineClick,
  playbackClock,
  isOpen = true,
  isPlaying = true,
}: KaraokeLyricsViewProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const firstLineRef = useRef<HTMLDivElement | null>(null);
  const manualRef = useRef(false);
  const [isManual, setIsManual] = useState(false);
  const manualTimerRef = useRef<number | null>(null);
  const rafRef = useRef(0);
  const prevOpenRef = useRef(false);
  const prevFirstTextRef = useRef<string>("");

  const targetAnchorEl = () => {
    return currentLineIndex >= 0 ? activeLineRef.current : firstLineRef.current;
  };

  const computeScrollTop = (scroller: HTMLElement, anchor: HTMLElement) => {
    const sr = scroller.getBoundingClientRect();
    const ar = anchor.getBoundingClientRect();
    const raw = scroller.scrollTop + (ar.top - sr.top) - sr.height * 0.44 + ar.height * 0.5;
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    return Math.max(0, Math.min(max, raw));
  };

  useEffect(() => {
    const scroller = wrapperRef.current?.parentElement;
    if (!scroller) return;

    const markManual = () => {
      manualRef.current = true;
      setIsManual(true);
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      if (manualTimerRef.current) window.clearTimeout(manualTimerRef.current);
      manualTimerRef.current = window.setTimeout(() => {
        manualRef.current = false;
        setIsManual(false);
      }, 2600);
    };

    scroller.addEventListener("wheel", markManual, { passive: true });
    scroller.addEventListener("pointerdown", markManual, { passive: true });
    return () => {
      scroller.removeEventListener("wheel", markManual);
      scroller.removeEventListener("pointerdown", markManual);
      if (manualTimerRef.current) window.clearTimeout(manualTimerRef.current);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  useLayoutEffect(() => {
    const scroller = wrapperRef.current?.parentElement;
    const anchor = targetAnchorEl();
    const firstKey = lyrics[0]?.text ?? "";
    const justOpened = isOpen && !prevOpenRef.current;
    const trackChanged = firstKey !== prevFirstTextRef.current;

    if (scroller && anchor && isOpen && (justOpened || trackChanged)) {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      manualRef.current = false;
      setIsManual(false);
      scroller.scrollTop = computeScrollTop(scroller, anchor);
    }

    prevOpenRef.current = isOpen;
    prevFirstTextRef.current = firstKey;
  }, [isOpen, lyrics, currentLineIndex]);

  useEffect(() => {
    if (!isOpen || manualRef.current) return;
    const scroller = wrapperRef.current?.parentElement;
    const anchor = targetAnchorEl();
    if (!scroller || !anchor) return;

    let current = scroller.scrollTop;
    let last = performance.now();

    if (rafRef.current) cancelAnimationFrame(rafRef.current);

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const el = targetAnchorEl();
      if (!el) {
        rafRef.current = 0;
        return;
      }
      const target = computeScrollTop(scroller, el);
      const diff = target - current;
      if (Math.abs(diff) < 0.45) {
        scroller.scrollTop = target;
        rafRef.current = 0;
        return;
      }
      current += diff * (1 - Math.exp(-dt * 8.2));
      scroller.scrollTop = current;
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [isOpen, currentLineIndex, lyrics.length]);

  const firstTime = lyrics[0]?.time ?? 0;

  return (
    <div
      ref={wrapperRef}
      className="w-full max-w-[44rem] mx-auto py-[44vh] px-4 sm:px-6 select-none text-center flex flex-col items-center gap-6 sm:gap-7"
    >
      {lyrics.map((line, idx) => {
        const isIntro = currentLineIndex < 0;
        const isActive = !isIntro && idx === currentLineIndex;
        const delta = isIntro ? idx : idx - currentLineIndex;

        let opacity = 0;
        if (isManual) {
          opacity = isActive ? 1 : idx === 0 && isIntro ? 0.85 : 0.56;
        } else if (isIntro) {
          if (idx === 0) opacity = 0.62;
          else if (idx === 1) opacity = 0.3;
          else if (idx === 2) opacity = 0.16;
          else if (idx === 3) opacity = 0.09;
          else opacity = 0.04;
        } else if (isActive) {
          opacity = 1;
        } else if (delta === -1) {
          opacity = 0.24;
        } else if (delta === -2) {
          opacity = 0.14;
        } else if (delta === -3) {
          opacity = 0.08;
        } else if (delta === -4) {
          opacity = 0.04;
        } else if (delta < -4) {
          opacity = 0;
        } else if (delta === 1) {
          opacity = 0.38;
        } else if (delta === 2) {
          opacity = 0.24;
        } else if (delta === 3) {
          opacity = 0.14;
        } else if (delta === 4) {
          opacity = 0.08;
        } else {
          opacity = 0.045;
        }

        const scale = isActive ? 1.04 : 1;
        const shiftY = !isManual && delta < -4 ? -10 : 0;

        return (
          <div
            key={`${idx}-${line.time}`}
            ref={(node) => {
              if (idx === 0) firstLineRef.current = node;
              if (isActive && activeLineRef) {
                (activeLineRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
              }
            }}
            onClick={() => {
              manualRef.current = false;
              setIsManual(false);
              onLineClick(line.time);
            }}
            style={{
              opacity,
              transform: `translate3d(0, ${shiftY}px, 0) scale(${scale})`,
              transformOrigin: "center center",
              transition:
                "opacity 560ms cubic-bezier(0.22, 1, 0.36, 1), transform 560ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
            className="relative w-full cursor-pointer text-[clamp(1.25rem,2.1vw,2.05rem)] font-bold leading-[1.32] tracking-[-0.018em] text-white will-change-transform hover:!opacity-95"
          >
            {idx === 0 && playbackClock && firstTime > 2 && (
              <IntroCountdownOverlay
                playbackClock={playbackClock}
                firstTime={firstTime}
                visible={isIntro}
                isPlaying={isPlaying}
              />
            )}
            {line.text}
          </div>
        );
      })}
    </div>
  );
}
