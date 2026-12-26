import { validArtistId } from "../ArtistLinks";
import type { Artist } from "../../types";
import { User, Copy, Check, X } from "lucide-react";
import { useState } from "react";

export interface ProviderItem {
  source: string;
  name: string;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

interface MoreMenuProps {
  title: string;
  artistNames: string;
  artists: Artist[];
  onArtistClick?: (artistId: number) => void;
  lyricsMode: "karaoke" | "plain";
  onSetLyricsMode: (mode: "karaoke" | "plain") => void;
  hasSynced: boolean;
  hasPlain: boolean;
  providers: ProviderItem[];
  currentProvider: string;
  onSelectProvider: (source: string) => void;
  onClose: () => void;
}

export default function MoreMenu({
  title,
  artistNames,
  artists,
  onArtistClick,
  lyricsMode,
  onSetLyricsMode,
  hasSynced,
  hasPlain,
  providers,
  currentProvider,
  onSelectProvider,
  onClose,
}: MoreMenuProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(`${artistNames} - ${title}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="w-full h-full flex flex-col justify-between p-4 select-none text-white nx-fade-in">
      <div className="flex items-start justify-between gap-3 shrink-0">
        <div className="min-w-0 text-left">
          <p className="text-[13px] font-semibold text-white truncate leading-snug">{title}</p>
          <p className="text-[11px] text-white/48 truncate leading-snug mt-0.5">{artistNames}</p>
        </div>
        <button
          onClick={onClose}
          className="nx-bare-btn text-white/75 hover:text-white -mt-1 -mr-1 shrink-0"
        >
          <X className="w-5 h-5 aspect-square shrink-0" />
        </button>
      </div>

      <div className="flex-1 min-h-0 flex flex-col justify-center gap-5 py-3 overflow-y-auto">
        {(hasSynced || hasPlain) && (
          <div className="flex items-center justify-center gap-6">
            <button
              disabled={!hasSynced}
              onClick={() => onSetLyricsMode("karaoke")}
              className={`relative pb-1.5 text-[13px] font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed bg-transparent border-none ${
                !hasSynced
                  ? "text-white/20"
                  : lyricsMode === "karaoke"
                  ? "text-white"
                  : "text-white/45 hover:text-white/85"
              }`}
              style={{
                borderBottom:
                  hasSynced && lyricsMode === "karaoke"
                    ? "2px solid #ffffff"
                    : "2px solid transparent",
              }}
            >
              <span>Караоке</span>
            </button>
            <button
              disabled={!hasPlain}
              onClick={() => onSetLyricsMode("plain")}
              className={`relative pb-1.5 text-[13px] font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed bg-transparent border-none ${
                !hasPlain
                  ? "text-white/20"
                  : lyricsMode === "plain"
                  ? "text-white"
                  : "text-white/45 hover:text-white/85"
              }`}
              style={{
                borderBottom:
                  hasPlain && lyricsMode === "plain"
                    ? "2px solid #ffffff"
                    : "2px solid transparent",
              }}
            >
              <span>Текст</span>
            </button>
          </div>
        )}

        {providers.length > 0 && (
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 px-1">
            {providers.map((p) => {
              const isSelected = currentProvider === p.source;
              return (
                <button
                  key={p.source}
                  onClick={() => onSelectProvider(p.source)}
                  className={`flex items-center gap-1.5 text-xs transition-colors cursor-pointer bg-transparent border-none ${
                    isSelected
                      ? "text-white font-semibold"
                      : "text-white/42 hover:text-white/82 font-medium"
                  }`}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0 transition-opacity"
                    style={{ backgroundColor: "#ffffff", opacity: isSelected ? 1 : 0 }}
                  />
                  <span className="truncate max-w-[10rem]">{p.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1 pt-3 border-t border-white/[0.12] shrink-0">
        {onArtistClick && artists?.map((artist, index) => {
          const id = validArtistId(artist.id);
          if (id === null) return null;
          return (
            <button
              key={`${id}-${index}`}
              type="button"
              title={artist.name}
              onClick={() => {
                onClose();
                onArtistClick(id);
              }}
              className="w-full flex items-center justify-center gap-2 py-1.5 text-xs font-medium text-white/75 hover:text-white hover:translate-x-0.5 transition-all cursor-pointer bg-transparent border-none"
            >
              <User className="w-3.5 h-3.5 aspect-square shrink-0 opacity-70" />
              <span className="truncate">{artists.length === 1 ? "К исполнителю" : artist.name}</span>
            </button>
          );
        })}
        <button
          onClick={handleCopy}
          className="w-full flex items-center justify-center gap-2 py-1.5 text-xs font-medium text-white/75 hover:text-white hover:translate-x-0.5 transition-all cursor-pointer bg-transparent border-none"
        >
          {copied ? (
            <Check className="w-3.5 h-3.5 aspect-square text-emerald-400 shrink-0" />
          ) : (
            <Copy className="w-3.5 h-3.5 aspect-square shrink-0 opacity-70" />
          )}
          <span className="truncate">{copied ? "Скопировано" : "Копировать название"}</span>
        </button>
      </div>
    </div>
  );
}
