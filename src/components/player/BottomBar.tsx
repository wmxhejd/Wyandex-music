import ArtistLinks from "../ArtistLinks";
import type { Artist } from "../../types";
import type { PlaybackClock } from "../../utils/playbackTime";
import { useSyncExternalStore } from "react";
import { Heart, Maximize2, FileText, Mic2, ListMusic } from "lucide-react";
import PlaybackControls from "./PlaybackControls";
import VolumeSlider from "./VolumeSlider";
import { formatTime } from "../../utils/formatTime";

interface BottomBarProps {
  title: string;
  artistNames: string;
  artists: Artist[];
  coverUrl?: string;
  trackIsLiked: boolean;
  isPlaying: boolean;
  loading: boolean;
  repeat: boolean;
  shuffle: boolean;
  playbackClock: PlaybackClock;
  duration: number;
  volume: number;
  hasPlain: boolean;
  hasSynced: boolean;
  isDraggingRef: React.MutableRefObject<boolean>;
  onExpand: () => void;
  onArtistClick?: (artistId: number) => void;
  onLikeClick: (e: React.MouseEvent) => void;
  onShuffleToggle: () => void;
  onPrev: () => void;
  onPlayPause: () => void;
  onNext: () => void;
  onRepeatToggle: () => void;
  onSeek: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onOpenPlainLyrics: () => void;
  onOpenKaraokeLyrics: () => void;
  onVolumeChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onOpenQueue?: () => void;
  onTrackContextMenu?: (e: React.MouseEvent) => void;
}

function DockScrubBar({
  playbackClock,
  duration,
  onSeek,
}: {
  playbackClock: PlaybackClock;
  duration: number;
  onSeek: (e: React.ChangeEvent<HTMLInputElement>) => void;
}) {
  const currentTime = useSyncExternalStore(playbackClock.subscribe, playbackClock.getSnapshot);
  const pct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;

  return (
    <div className="relative w-full h-[3px] hover:h-[5px] transition-all duration-150 bg-white/[0.16] cursor-pointer">
      <div className="absolute inset-y-0 left-0 bg-[#ffcc00] pointer-events-none" style={{ width: `${pct}%` }} />
      <input
        type="range"
        min="0"
        max={duration || 0}
        step="0.1"
        value={currentTime}
        onChange={onSeek}
        className="absolute -top-2 -bottom-2 left-0 right-0 w-full opacity-0 cursor-pointer"
      />
    </div>
  );
}

function DockTimeLabel({ playbackClock, duration }: { playbackClock: PlaybackClock; duration: number }) {
  const currentTime = useSyncExternalStore(playbackClock.subscribe, playbackClock.getSnapshot);
  return (
    <span className="hidden md:inline text-[12px] font-mono font-medium text-white/78 shrink-0">
      {formatTime(currentTime)} / {formatTime(duration)}
    </span>
  );
}

export default function BottomBar({
  title,
  artistNames,
  artists,
  coverUrl,
  trackIsLiked,
  isPlaying,
  loading,
  repeat,
  shuffle,
  playbackClock,
  duration,
  volume,
  hasPlain,
  hasSynced,
  isDraggingRef,
  onExpand,
  onArtistClick,
  onLikeClick,
  onShuffleToggle,
  onPrev,
  onPlayPause,
  onNext,
  onRepeatToggle,
  onSeek,
  onOpenPlainLyrics,
  onOpenKaraokeLyrics,
  onVolumeChange,
  onOpenQueue,
  onTrackContextMenu,
}: BottomBarProps) {

  return (
    <div className="fixed bottom-0 left-0 right-0 z-40 nx-dock select-none">
      <DockScrubBar playbackClock={playbackClock} duration={duration} onSeek={onSeek} />
      <div className="h-[64px] px-3 sm:px-5 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 sm:gap-4">
        <div onContextMenu={onTrackContextMenu} className="flex items-center gap-2.5 min-w-0">
          <div onClick={onExpand} className="relative group cursor-pointer shrink-0">
            {coverUrl ? (
              <img src={coverUrl} alt={title} className="w-10 h-10 aspect-square rounded-lg object-cover shrink-0" />
            ) : (
              <div className="w-10 h-10 aspect-square bg-white/[0.06] rounded-lg shrink-0" />
            )}
            <div className="absolute inset-0 bg-black/50 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
              <Maximize2 className="w-3.5 h-3.5 text-white aspect-square shrink-0" />
            </div>
          </div>

          <div className="min-w-0 flex-1">
            <h3 onClick={onExpand} className="text-white/95 font-medium text-[12.5px] sm:text-[13px] leading-tight truncate cursor-pointer hover:text-[#ffcc00] transition">
              {title}
            </h3>
            <p className="text-[11.5px] text-white/64 leading-tight truncate mt-0.5">
              <ArtistLinks artists={artists} fallback={artistNames} onArtistClick={onArtistClick} />
            </p>
          </div>

          <button
            onClick={onLikeClick}
            className={`hidden sm:inline-flex nx-btn-icon p-1.5 rounded-lg shrink-0 cursor-pointer ${
              trackIsLiked ? "text-rose-400" : "text-white/65 hover:text-white"
            }`}
          >
            <Heart className={`w-4 h-4 aspect-square shrink-0 ${trackIsLiked ? "fill-rose-400 text-rose-400" : ""}`} />
          </button>
        </div>

        <div className="flex items-center justify-center shrink-0">
          <PlaybackControls
            isPlaying={isPlaying}
            loading={loading}
            repeat={repeat}
            shuffle={shuffle}
            onPlayPause={onPlayPause}
            onNext={onNext}
            onPrev={onPrev}
            onRepeatToggle={onRepeatToggle}
            onShuffleToggle={onShuffleToggle}
          />
        </div>

        <div className="flex items-center gap-1 sm:gap-2 justify-end min-w-0">
          <DockTimeLabel playbackClock={playbackClock} duration={duration} />

          <button
            disabled={!hasPlain}
            onClick={onOpenPlainLyrics}
            data-tip="Текст" className={`hidden sm:inline-flex nx-bare-btn shrink-0 ${
              hasPlain ? "text-white/72 hover:text-white cursor-pointer" : "text-white/26 cursor-not-allowed"
            }`}
          >
            <FileText className="w-4 h-4 aspect-square shrink-0" />
          </button>

          <button
            disabled={!hasSynced}
            onClick={onOpenKaraokeLyrics}
            data-tip="Караоке" className={`hidden sm:inline-flex nx-bare-btn shrink-0 ${
              hasSynced ? "text-white/72 hover:text-white cursor-pointer" : "text-white/26 cursor-not-allowed"
            }`}
          >
            <Mic2 className="w-4 h-4 aspect-square shrink-0" />
          </button>

          {onOpenQueue && (
            <button
              onClick={onOpenQueue}
              data-tip="Очередь" className="nx-bare-btn text-white/72 hover:text-white shrink-0"
            >
              <ListMusic className="w-4 h-4 aspect-square shrink-0" />
            </button>
          )}

          <div className="hidden lg:flex items-center shrink-0 pl-1">
            <VolumeSlider volume={volume} onVolumeChange={onVolumeChange} isDraggingRef={isDraggingRef} />
          </div>
        </div>
      </div>
    </div>
  );
}
