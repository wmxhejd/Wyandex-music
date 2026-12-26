import { Play, Pause, SkipBack, SkipForward, Repeat, Repeat1, Shuffle } from "lucide-react";

interface PlaybackControlsProps {
  isPlaying: boolean;
  loading: boolean;
  repeat: boolean;
  shuffle: boolean;
  onPlayPause: () => void;
  onNext: () => void;
  onPrev: () => void;
  onRepeatToggle: () => void;
  onShuffleToggle: () => void;
}

export default function PlaybackControls({
  isPlaying,
  loading,
  repeat,
  shuffle,
  onPlayPause,
  onNext,
  onPrev,
  onRepeatToggle,
  onShuffleToggle,
}: PlaybackControlsProps) {

  return (
    <div className="flex items-center gap-3 sm:gap-4">
      <button
        onClick={onShuffleToggle}
        data-tip={shuffle ? "Перемешать: вкл" : "Перемешать"}
        className={`nx-bare-btn ${shuffle ? "text-white nx-active-dot" : "text-white/62 hover:text-white"}`}
      >
        <Shuffle className="w-[18px] h-[18px] aspect-square shrink-0" />
      </button>

      <button
        onClick={onPrev}
        className="nx-bare-btn text-white/90 hover:text-white"
      >
        <SkipBack className="w-5 h-5 aspect-square shrink-0" fill="currentColor" />
      </button>

      <button
        onClick={onPlayPause}
        className="nx-play-bare w-10 h-10 shrink-0"
      >
        {loading ? (
          <div className="w-5 h-5 border-2 border-[#ffcc00] border-t-transparent rounded-full animate-spin shrink-0" />
        ) : isPlaying ? (
          <Pause className="w-6 h-6 aspect-square shrink-0" fill="currentColor" />
        ) : (
          <Play className="w-6 h-6 aspect-square shrink-0 translate-x-[1px]" fill="currentColor" />
        )}
      </button>

      <button
        onClick={onNext}
        className="nx-bare-btn text-white/90 hover:text-white"
      >
        <SkipForward className="w-5 h-5 aspect-square shrink-0" fill="currentColor" />
      </button>

      <button
        onClick={onRepeatToggle}
        data-tip={repeat ? "Повтор: вкл" : "Повтор"}
        className={`nx-bare-btn ${repeat ? "text-white nx-active-dot" : "text-white/62 hover:text-white"}`}
      >
        {repeat ? <Repeat1 className="w-[18px] h-[18px] aspect-square shrink-0" /> : <Repeat className="w-[18px] h-[18px] aspect-square shrink-0" />}
      </button>
    </div>
  );
}
