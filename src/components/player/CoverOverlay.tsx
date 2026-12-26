import type { Artist } from "../../types";
import { SkipBack, SkipForward, Play, Pause, Heart, Repeat, Repeat1, MoreHorizontal } from "lucide-react";
import { useState } from "react";
import YandexLyricsIcon from "./YandexLyricsIcon";
import MoreMenu, { ProviderItem } from "./MoreMenu";

interface CoverOverlayProps {
  isPlaying: boolean;
  repeat: boolean;
  trackIsLiked: boolean;
  hasLyrics: boolean;
  showLyricsColumn: boolean;
  title: string;
  artistNames: string;
  artists: Artist[];
  onPrev: () => void;
  onPlayPause: () => void;
  onNext: () => void;
  onLikeClick: (e: React.MouseEvent) => void;
  onRepeatToggle: () => void;
  onToggleLyricsColumn: () => void;
  onArtistClick?: (artistId: number) => void;
  lyricsMode: "karaoke" | "plain";
  onSetLyricsMode: (mode: "karaoke" | "plain") => void;
  hasSynced: boolean;
  hasPlain: boolean;
  providers: ProviderItem[];
  currentProvider: string;
  onSelectProvider: (source: string) => void;
}

export default function CoverOverlay({
  isPlaying,
  repeat,
  trackIsLiked,
  hasLyrics,
  showLyricsColumn,
  title,
  artistNames,
  artists,
  onPrev,
  onPlayPause,
  onNext,
  onLikeClick,
  onRepeatToggle,
  onToggleLyricsColumn,
  onArtistClick,
  lyricsMode,
  onSetLyricsMode,
  hasSynced,
  hasPlain,
  providers,
  currentProvider,
  onSelectProvider,
}: CoverOverlayProps) {
  const [showMoreMenu, setShowMoreMenu] = useState(false);

  return (
    <div
      onMouseLeave={() => setShowMoreMenu(false)}
      className={`absolute inset-0 select-none transition-opacity duration-250 ${
        showMoreMenu
          ? "bg-black/78 backdrop-blur-xl opacity-100"
          : "p-4 flex flex-col justify-between bg-gradient-to-t from-black/80 via-black/42 to-black/58 opacity-0 group-hover:opacity-100"
      }`}
    >
      {showMoreMenu ? (
        <MoreMenu
          title={title}
          artistNames={artistNames}
          artists={artists}
          onArtistClick={onArtistClick}
          lyricsMode={lyricsMode}
          onSetLyricsMode={onSetLyricsMode}
          hasSynced={hasSynced}
          hasPlain={hasPlain}
          providers={providers}
          currentProvider={currentProvider}
          onSelectProvider={onSelectProvider}
          onClose={() => setShowMoreMenu(false)}
        />
      ) : (
        <>
          <div className="flex justify-end">
            <button onClick={() => setShowMoreMenu(true)} className="nx-bare-btn text-white/85 hover:text-white">
              <MoreHorizontal className="w-5 h-5 aspect-square shrink-0" />
            </button>
          </div>

          <div className="flex items-center justify-center gap-6">
            <button onClick={onPrev} className="nx-bare-btn text-white/85 hover:text-white">
              <SkipBack className="w-5 h-5 aspect-square shrink-0" fill="currentColor" />
            </button>
            <button onClick={onPlayPause} className="nx-play-bare w-12 h-12">
              {isPlaying ? (
                <Pause className="w-9 h-9 aspect-square shrink-0" fill="currentColor" />
              ) : (
                <Play className="w-9 h-9 aspect-square shrink-0 translate-x-[1.5px]" fill="currentColor" />
              )}
            </button>
            <button onClick={onNext} className="nx-bare-btn text-white/85 hover:text-white">
              <SkipForward className="w-5 h-5 aspect-square shrink-0" fill="currentColor" />
            </button>
          </div>

          <div className="flex items-center justify-between">
            <button
              onClick={onLikeClick}
              data-tip={trackIsLiked ? "Убрать лайк" : "Нравится"}
              className="nx-bare-btn nx-tip-left text-white/80 hover:text-white"
            >
              <Heart className={`w-5 h-5 aspect-square shrink-0 ${trackIsLiked ? "fill-rose-400 text-rose-400" : ""}`} />
            </button>

            <button
              disabled={!hasLyrics && !showLyricsColumn}
              onClick={onToggleLyricsColumn}
              data-tip={showLyricsColumn ? "Скрыть текст" : "Текст"}
              className={`nx-bare-btn ${showLyricsColumn ? "text-white nx-active-dot" : "text-white/60 hover:text-white"}`}
            >
              <YandexLyricsIcon className="w-5 h-5 aspect-square shrink-0" />
            </button>

            <button
              onClick={onRepeatToggle}
              data-tip={repeat ? "Повтор вкл" : "Повтор"}
              className={`nx-bare-btn nx-tip-right ${repeat ? "text-white nx-active-dot" : "text-white/55 hover:text-white"}`}
            >
              {repeat ? (
                <Repeat1 className="w-5 h-5 aspect-square shrink-0" />
              ) : (
                <Repeat className="w-5 h-5 aspect-square shrink-0" />
              )}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
