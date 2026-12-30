import ArtistLinks, { validArtistId } from "./ArtistLinks";
import { useSyncExternalStore } from "react";
import type { PlaybackClock } from "../utils/playbackTime";
import { useState, useEffect, useRef } from "react";
import { Play, Pause, SkipBack, SkipForward, Heart, ThumbsDown, Disc3, Volume2, VolumeX, MoreHorizontal, User, Repeat, Repeat1, Shuffle, FileText, Check, Copy, ListMusic } from "lucide-react";
import { Track } from "../types";
import { useLikes } from "../context/LikesContext";
import { formatTime } from "../utils/formatTime";
import { getCoverUrl as coverUrlOf } from "../utils/coverUrl";
import SmoothCover from "./SmoothCover";

interface WaveViewProps {
  queue: Track[];
  currentTrack: Track | null;
  isPlaying: boolean;
  playbackClock: PlaybackClock;
  duration: number;
  volume: number;
  repeat: boolean;
  shuffle: boolean;
  sourceTitle?: string | null;
  isWaveMode?: boolean;
  canGoPrev?: boolean;
  onDropToWave?: () => void;
  onPlayTrack: (track: Track, tracks: Track[]) => void;
  onPlayPause: () => void;
  onNextTrack: () => void;
  onPrevTrack: () => void;
  onDislikeTrack?: () => void;
  onSeek: (seconds: number) => void;
  onVolumeChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onIsDraggingVol: (dragging: boolean) => void;
  onRepeatToggle: () => void;
  onShuffleToggle: () => void;
  onOpenLyrics: () => void;
  onOpenQueue?: () => void;
  onTrackContextMenu?: (e: React.MouseEvent) => void;
  onOpenExpanded: () => void;
  isLoading: boolean;
  error: string;
  onRetry: () => void;
  onArtistClick?: (artistId: number) => void;
  onStartWaveSession?: () => void;
  hasLyrics?: boolean;
}

function WaveInlineScrub({
  playbackClock,
  duration,
  enabled,
  onSeek,
}: {
  playbackClock: PlaybackClock;
  duration: number;
  enabled: boolean;
  onSeek: (seconds: number) => void;
}) {
  const currentTime = useSyncExternalStore(playbackClock.subscribe, playbackClock.getSnapshot);
  const pct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;

  return (
    <div className="w-full flex items-center gap-2.5">
      <span className="text-[11px] font-mono text-white/40 w-9 text-right shrink-0">
        {formatTime(currentTime)}
      </span>
      <div className="relative flex-1 h-4 flex items-center group">
        <div className="w-full h-[3px] rounded-full bg-white/[0.14] overflow-hidden">
          <div className="h-full bg-white" style={{ width: `${pct}%` }} />
        </div>
        {enabled && (
          <>
            <span
              className="w-2.5 h-2.5 rounded-full bg-white absolute -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none"
              style={{ left: `${pct}%` }}
            />
            <input
              type="range"
              min="0"
              max={duration || 0}
              step="0.1"
              value={currentTime}
              onChange={(e) => onSeek(parseFloat(e.target.value))}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
          </>
        )}
      </div>
      <span className="text-[11px] font-mono text-white/40 w-9 shrink-0">
        {formatTime(duration)}
      </span>
    </div>
  );
}

export default function WaveView({
  queue,
  currentTrack,
  isPlaying,
  playbackClock,
  duration,
  volume,
  repeat,
  shuffle,
  sourceTitle,
  isWaveMode = false,
  canGoPrev = true,
  onDropToWave,
  onPlayTrack,
  onPlayPause,
  onNextTrack,
  onPrevTrack,
  onDislikeTrack,
  onSeek,
  onVolumeChange,
  onIsDraggingVol,
  onRepeatToggle,
  onShuffleToggle,
  onOpenLyrics,
  onOpenQueue,
  onTrackContextMenu,
  onOpenExpanded,
  isLoading,
  error,
  onRetry,
  onArtistClick,
  onStartWaveSession,
  hasLyrics = true,
}: WaveViewProps) {
  const { isLiked, toggleLike } = useLikes();
  const [showVolume, setShowVolume] = useState(false);
  const volCloseTimerRef = useRef<number | null>(null);
  const openVolumePopover = () => {
    if (volCloseTimerRef.current !== null) {
      window.clearTimeout(volCloseTimerRef.current);
      volCloseTimerRef.current = null;
    }
    setShowVolume(true);
  };
  const scheduleCloseVolumePopover = () => {
    if (isVolDraggingRef.current) return;
    if (volCloseTimerRef.current !== null) {
      window.clearTimeout(volCloseTimerRef.current);
    }
    volCloseTimerRef.current = window.setTimeout(() => {
      volCloseTimerRef.current = null;
      if (!isVolDraggingRef.current) setShowVolume(false);
    }, 140);
  };
  useEffect(() => {
    return () => {
      if (volCloseTimerRef.current !== null) {
        window.clearTimeout(volCloseTimerRef.current);
      }
    };
  }, []);
  const prevWaveVolRef = useRef(volume > 0 ? volume : 80);
  useEffect(() => {
    if (volume > 0) prevWaveVolRef.current = volume;
  }, [volume]);
  const handleToggleWaveMute = () => {
    const next = volume > 0 ? 0 : (prevWaveVolRef.current > 0 ? prevWaveVolRef.current : 80);
    if (volume > 0) prevWaveVolRef.current = volume;
    onVolumeChange({ target: { value: String(next) }, currentTarget: { value: String(next) } } as unknown as React.ChangeEvent<HTMLInputElement>);
  };
  const [showMenu, setShowMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const [overflowOffset, setOverflowOffset] = useState<number>(0);
  const [coverBrightness, setCoverBrightness] = useState<number>(() => {
    const saved = localStorage.getItem("wyandexmusic_cover_brightness");
    return saved !== null ? parseInt(saved, 10) : 100;
  });

  useEffect(() => {
    const updateCoverBrightness = () => {
      const saved = localStorage.getItem("wyandexmusic_cover_brightness");
      if (saved !== null) setCoverBrightness(parseInt(saved, 10));
    };
    window.addEventListener("cover-settings-updated", updateCoverBrightness);
    return () => window.removeEventListener("cover-settings-updated", updateCoverBrightness);
  }, []);

  const isVolDraggingRef = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const textContainerRef = useRef<HTMLDivElement>(null);
  const textSpanRef = useRef<HTMLSpanElement>(null);

  const activeTrack = currentTrack || queue[0] || null;
  const isWaveStarted = Boolean(activeTrack);
  const trackIsLiked = activeTrack ? isLiked(activeTrack.id) : false;

  const coverUrl = coverUrlOf(activeTrack?.coverUri, 600);
  const artistName = isWaveStarted ? (activeTrack?.artists?.map((a) => a.name).join(", ") || "Моя волна") : "Моя волна";
  const trackTitle = isWaveStarted ? (activeTrack?.title || "Моя волна") : "Нажмите Play для старта";
  const effectiveDuration = duration > 0 ? duration : (activeTrack?.durationMs ? activeTrack.durationMs / 1000 : 0);

  useEffect(() => {
    const measure = () => {
      if (textContainerRef.current && textSpanRef.current) {
        const diff = textSpanRef.current.scrollWidth - textContainerRef.current.clientWidth;
        setOverflowOffset(diff > 4 ? diff + 12 : 0);
      }
    };
    const raf = requestAnimationFrame(measure);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(measure).catch(() => {});
    }
    let ro: ResizeObserver | null = null;
    if (textContainerRef.current && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measure);
      ro.observe(textContainerRef.current);
    }
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [trackTitle]);

  useEffect(() => {
    if (!showMenu) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setShowMenu(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowMenu(false);
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [showMenu]);

  const handleCopy = () => {
    if (!activeTrack) return;
    navigator.clipboard.writeText(`${artistName} - ${trackTitle}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const canRestartTrack = useSyncExternalStore(
    playbackClock.subscribe,
    () => !canGoPrev && playbackClock.getSnapshot() > 3
  );

  if (error && isWaveStarted) {
    return (
      <div className="flex items-center justify-center h-full p-4">
      <div className="nx-menu rounded-xl p-6 text-center max-w-sm">
      <p className="text-red-400 text-sm mb-4">{error}</p>
      <button
      onClick={onRetry}
      className="px-5 py-2 bg-white text-black rounded-lg font-semibold text-sm hover:opacity-90 transition cursor-pointer"
      >
      <span>Повторить</span>
      </button>
      </div>
      </div>
    );
  }

  const handleVolDragStart = () => {
    isVolDraggingRef.current = true;
    onIsDraggingVol(true);
    const finish = () => {
      if (isVolDraggingRef.current) {
        isVolDraggingRef.current = false;
        onIsDraggingVol(false);
      }
      window.removeEventListener("mouseup", finish);
      window.removeEventListener("touchend", finish);
    };
    window.addEventListener("mouseup", finish);
    window.addEventListener("touchend", finish);
  };

  const handleMainPlayClick = () => {
    if (currentTrack) {
      onPlayPause();
    } else if (isWaveMode && activeTrack) {
      onPlayTrack(activeTrack, queue);
    } else {
      onStartWaveSession?.();
    }
  };

  return (
    <div className="relative w-full h-full min-h-0 flex flex-col items-center justify-center overflow-y-auto px-4 py-6 select-none">
      <div ref={menuRef} className="w-full max-w-[32rem] flex flex-col items-center text-center">
        <div className="h-9 mb-3 flex items-center justify-center shrink-0">
          {sourceTitle && (
            <button
              type="button"
              onClick={() => onDropToWave?.()}
              className="group px-4 py-1.5 inline-flex items-center gap-2.5 text-sm font-medium text-white/72 hover:text-white transition-all duration-200 bg-transparent border-none cursor-pointer nx-fade-in"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-white/65 group-hover:bg-rose-400 transition-colors shrink-0" />
              <span className="max-w-[18rem] truncate group-hover:line-through decoration-white/35">{sourceTitle}</span>
            </button>
          )}
        </div>

        <div
          onClick={() => isWaveStarted && onOpenExpanded()}
          className={`relative rounded-2xl overflow-hidden border border-white/[0.11] aspect-square w-[clamp(200px,min(52vh,46vw),460px)] nx-cover-glow transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isWaveStarted ? "cursor-pointer hover:scale-[1.015]" : ""
          }`}
        >
          {coverUrl ? (
            <SmoothCover
              src={coverUrl}
              fetchPriority="high"
              alt={activeTrack?.title || "Cover"}
              className="w-full h-full object-cover transition-[filter] duration-300"
              style={{ filter: `brightness(${coverBrightness}%)` }}
            />
          ) : (
            <div className="w-full h-full bg-white/[0.03] flex items-center justify-center">
              <Disc3 className={`w-14 h-14 text-white/20 aspect-square shrink-0 ${isLoading ? "animate-spin" : ""}`} strokeWidth={1.3} />
            </div>
          )}
        </div>

        <div key={activeTrack?.id || "empty-meta"} onContextMenu={onTrackContextMenu} className="w-full mt-5 px-2 nx-text-swap">
          <div ref={textContainerRef} className="overflow-hidden w-full flex justify-center">
            <h1 className="w-full text-lg sm:text-2xl font-semibold text-white tracking-[-0.02em] leading-snug">
              <span
                ref={textSpanRef}
                style={{
                  animation: overflowOffset > 0 ? "marquee-pingpong 8s ease-in-out infinite alternate" : "none",
                  "--scroll-dist": `-${overflowOffset}px`,
                } as React.CSSProperties}
                className="whitespace-nowrap inline-block"
              >
                {isWaveStarted ? trackTitle : "Моя волна"}
              </span>
            </h1>
          </div>
          {isWaveStarted && (
            <p className="text-xs sm:text-sm text-white/46 font-medium truncate mt-0.5">
              <ArtistLinks artists={activeTrack?.artists} fallback={artistName} onArtistClick={onArtistClick} />
            </p>
          )}
        </div>

        <div className="w-full mt-4 px-1">
          <WaveInlineScrub
            playbackClock={playbackClock}
            duration={isWaveStarted ? effectiveDuration : 0}
            enabled={isWaveStarted}
            onSeek={onSeek}
          />
        </div>

        <div className="flex items-center justify-center gap-6 mt-5">
          <button
            disabled={!isWaveStarted || !(canGoPrev || canRestartTrack)}
            onClick={onPrevTrack}
            className="nx-bare-btn text-white/70 hover:text-white"
          >
            <SkipBack className="w-5 h-5 aspect-square shrink-0" fill="currentColor" />
          </button>

          <button
            onClick={handleMainPlayClick}
            className="nx-play-bare w-11 h-11"
          >
            {isLoading && !activeTrack ? (
              <div className="w-7 h-7 border-2 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />
            ) : isPlaying ? (
              <Pause className="w-9 h-9 aspect-square shrink-0" fill="currentColor" />
            ) : (
              <Play className="w-9 h-9 aspect-square shrink-0 translate-x-[1.5px]" fill="currentColor" />
            )}
          </button>

          <button
            disabled={!isWaveStarted}
            onClick={onNextTrack}
            className="nx-bare-btn text-white/70 hover:text-white"
          >
            <SkipForward className="w-5 h-5 aspect-square shrink-0" fill="currentColor" />
          </button>
        </div>

        <div className="flex items-center justify-center gap-3 sm:gap-4 mt-4 flex-wrap">
          <button
            disabled={!isWaveStarted}
            onClick={onShuffleToggle}
            data-tip={shuffle ? "Перемешать: вкл" : "Перемешать"}
            className={`nx-bare-btn ${shuffle ? "text-white nx-active-dot" : "text-white/38 hover:text-white"}`}
          >
            <Shuffle className="w-5 h-5 aspect-square shrink-0" />
          </button>

          <button
            disabled={!isWaveStarted}
            onClick={() => {
              if (onDislikeTrack) onDislikeTrack();
              else onNextTrack();
            }}
            data-tip="Не нравится"
            className="nx-bare-btn text-white/42 hover:text-white"
          >
            <ThumbsDown className="w-5 h-5 aspect-square shrink-0" />
          </button>

          <button
            disabled={!isWaveStarted}
            onClick={() => activeTrack && toggleLike(activeTrack.id)}
            data-tip={trackIsLiked ? "Убрать лайк" : "Нравится"}
            className="nx-bare-btn text-white/42 hover:text-white"
          >
            <Heart className={`w-5 h-5 aspect-square shrink-0 ${trackIsLiked ? "fill-rose-400 text-rose-400" : ""}`} />
          </button>

          <button
            disabled={!isWaveStarted || !hasLyrics}
            onClick={onOpenLyrics}
            data-tip="Текст"
            className="nx-bare-btn text-white/42 hover:text-white"
          >
            <FileText className="w-5 h-5 aspect-square shrink-0" />
          </button>

          {onOpenQueue && (
            <button
              onClick={onOpenQueue}
              data-tip="Очередь"
              className="nx-bare-btn text-white/42 hover:text-white"
            >
              <ListMusic className="w-5 h-5 aspect-square shrink-0" />
            </button>
          )}

          <div
            className="relative"
            data-wheel-range="1"
            onMouseEnter={openVolumePopover}
            onMouseLeave={scheduleCloseVolumePopover}
          >
            <button type="button" onClick={handleToggleWaveMute} aria-label={volume <= 0 ? "Включить звук" : "Выключить звук"} className="nx-bare-btn text-white/42 hover:text-white">
              {volume <= 0 ? <VolumeX className="w-5 h-5 aspect-square shrink-0" /> : <Volume2 className="w-5 h-5 aspect-square shrink-0" />}
            </button>
            {showVolume && (
              <div
                className="absolute left-1/2 -translate-x-1/2 top-full pt-2.5 z-50"
                onMouseEnter={openVolumePopover}
                onMouseLeave={scheduleCloseVolumePopover}
              >
                <div className="nx-pop-in origin-top flex items-center gap-2.5 w-[152px] drop-shadow-[0_2px_10px_rgba(0,0,0,0.85)]">
                  <div className="relative flex-1 h-7 flex items-center group">
                    <div className="w-full h-[5px] rounded-full bg-white/[0.18] overflow-hidden pointer-events-none">
                      <div
                        className="h-full rounded-full bg-white/90 transition-[background-color] duration-150 group-hover:bg-white"
                        style={{ width: String(Math.max(0, Math.min(100, volume))) + "%" }}
                      />
                    </div>
                    <div
                      className="w-3.5 h-3.5 rounded-full bg-white shadow-[0_1px_8px_rgba(0,0,0,0.55)] absolute -translate-x-1/2 pointer-events-none transition-transform duration-150 group-hover:scale-110"
                      style={{ left: String(Math.max(0, Math.min(100, volume))) + "%" }}
                    />
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      value={volume}
                      onMouseDown={handleVolDragStart}
                      onTouchStart={handleVolDragStart}
                      onChange={onVolumeChange}
                      aria-label={"Громкость: " + String(Math.round(volume)) + "%"}
                      className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    />
                  </div>
                  <span className="text-[11px] font-mono tabular-nums text-white/80 w-8 text-right shrink-0 select-none">
                    {Math.round(volume)}%
                  </span>
                </div>
              </div>
            )}
          </div>

          <button
            disabled={!isWaveStarted}
            onClick={onRepeatToggle}
            data-tip={repeat ? "Повтор: вкл" : "Повтор"}
            className={`nx-bare-btn ${repeat ? "text-white nx-active-dot" : "text-white/38 hover:text-white"}`}
          >
            {repeat ? <Repeat1 className="w-5 h-5 aspect-square shrink-0" /> : <Repeat className="w-5 h-5 aspect-square shrink-0" />}
          </button>

          <div className="relative">
            <button
              disabled={!isWaveStarted}
              onClick={() => setShowMenu(!showMenu)}
              className={`nx-bare-btn ${showMenu ? "text-white" : "text-white/42 hover:text-white"}`}
            >
              <MoreHorizontal className="w-5 h-5 aspect-square shrink-0" />
            </button>


          </div>
        </div>

        <div
          style={{
            maxHeight: showMenu && isWaveStarted ? "64px" : "0px",
            opacity: showMenu && isWaveStarted ? 1 : 0,
            transform: showMenu && isWaveStarted ? "translate3d(0, 0, 0)" : "translate3d(0, -6px, 0)",
            transition:
              "max-height 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease, transform 260ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
          className="w-full overflow-hidden mt-3 flex items-center justify-center"
        >
          <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 border-t border-white/[0.08] pt-3 px-2">
            {onArtistClick && activeTrack?.artists?.map((artist, index) => {
              const id = validArtistId(artist.id);
              if (id === null) return null;
              return (
                <button
                  key={`${id}-${index}`}
                  type="button"
                  onClick={() => {
                    setShowMenu(false);
                    onArtistClick(id);
                  }}
                  className="flex items-center gap-2 text-xs font-medium text-white/58 hover:text-white transition-colors cursor-pointer bg-transparent border-none"
                >
                  <User className="w-3.5 h-3.5 aspect-square shrink-0" />
                  <span className="max-w-[10rem] truncate">{activeTrack.artists.length === 1 ? "К исполнителю" : artist.name}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={handleCopy}
              className="flex items-center gap-2 text-xs font-medium text-white/58 hover:text-white transition-colors cursor-pointer bg-transparent border-none"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400 aspect-square shrink-0" /> : <Copy className="w-3.5 h-3.5 aspect-square shrink-0" />}
              <span>{copied ? "Скопировано" : "Копировать название"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
