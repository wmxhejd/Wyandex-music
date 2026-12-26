import { useSyncExternalStore } from "react";
import type { PlaybackClock } from "../../utils/playbackTime";
import { useEffect, useRef, useState } from "react";
import { formatTime } from "../../utils/formatTime";

interface ProgressBarProps {
  playbackClock: PlaybackClock;
  duration: number;
  onSeek: (e: React.ChangeEvent<HTMLInputElement>) => void;
  maxWidth?: string;
}

export default function ProgressBar({ playbackClock, duration, onSeek, maxWidth = "max-w-2xl" }: ProgressBarProps) {
  const currentTime = useSyncExternalStore(playbackClock.subscribe, playbackClock.getSnapshot);
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const isScrubbingRef = useRef(false);
  const latestScrubRef = useRef<number | null>(null);
  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;

  useEffect(() => {
    const finishScrub = () => {
      if (!isScrubbingRef.current) return;
      isScrubbingRef.current = false;
      const val = latestScrubRef.current;
      latestScrubRef.current = null;
      setScrubValue(null);
      if (val !== null) {
        onSeekRef.current({
          target: { value: String(val) },
          currentTarget: { value: String(val) },
        } as unknown as React.ChangeEvent<HTMLInputElement>);
      }
    };

    window.addEventListener("mouseup", finishScrub);
    window.addEventListener("touchend", finishScrub);
    return () => {
      window.removeEventListener("mouseup", finishScrub);
      window.removeEventListener("touchend", finishScrub);
    };
  }, []);

  const displayedTime = scrubValue !== null ? scrubValue : currentTime;
  const pct = duration > 0 ? Math.max(0, Math.min(100, (displayedTime / duration) * 100)) : 0;

  return (
    <div className={`flex items-center gap-2.5 w-full ${maxWidth}`}>
      <span className="text-[10.5px] text-white/44 w-9 text-right font-mono shrink-0">
        {formatTime(displayedTime)}
      </span>
      <div className="relative flex-1 h-4 flex items-center group">
        <div className="w-full h-[3px] rounded-full bg-white/[0.14] overflow-hidden">
          <div className="h-full bg-[#ffcc00]" style={{ width: `${pct}%` }} />
        </div>
        <div
          className="w-2.5 h-2.5 rounded-full bg-[#ffcc00] absolute -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none"
          style={{ left: `${pct}%` }}
        />
        <input
          type="range"
          min="0"
          max={duration || 0}
          step="0.1"
          value={displayedTime}
          onMouseDown={() => { isScrubbingRef.current = true; }}
          onTouchStart={() => { isScrubbingRef.current = true; }}
          onChange={(e) => {
            const val = parseFloat(e.target.value);
            if (isScrubbingRef.current) {
              latestScrubRef.current = val;
              setScrubValue(val);
            } else {
              onSeek(e);
            }
          }}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
      </div>
      <span className="text-[10.5px] text-white/44 w-9 font-mono shrink-0">
        {formatTime(duration)}
      </span>
    </div>
  );
}
