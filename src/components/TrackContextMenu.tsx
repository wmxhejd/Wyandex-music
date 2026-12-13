import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CornerDownRight, ListEnd, Radio, Heart, User, Copy } from "lucide-react";
import { Track } from "../types";
import { useLikes } from "../context/LikesContext";

interface TrackContextMenuProps {
  track: Track;
  x: number;
  y: number;
  onClose: () => void;
  onPlayNext: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  onStartTrackWave: (track: Track) => void;
  onArtistClick?: (artistId: number) => void;
}

export default function TrackContextMenu({
  track,
  x,
  y,
  onClose,
  onPlayNext,
  onAddToQueue,
  onStartTrackWave,
  onArtistClick,
}: TrackContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const { isLiked, toggleLike } = useLikes();
  const liked = isLiked(track.id);
  const primaryArtist = track.artists?.[0];

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    setPos({
      left: Math.min(Math.max(pad, x), maxLeft),
      top: Math.min(Math.max(pad, y), maxTop),
    });
  }, [x, y]);

  useEffect(() => {
    const handlePointer = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const handleScroll = () => onClose();

    window.addEventListener("mousedown", handlePointer);
    window.addEventListener("keydown", handleKey);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("mousedown", handlePointer);
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [onClose]);

  const artistNames = track.artists?.map((a) => a.name).join(", ") || "";

  return (
    <div
      ref={menuRef}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      className="fixed z-[100] w-60 bg-[#121218]/95 backdrop-blur-2xl border border-white/15 rounded-2xl p-1.5 shadow-[0_18px_45px_rgba(0,0,0,0.75)] select-none"
    >
      <button
        onClick={() => {
          onPlayNext(track);
          onClose();
        }}
        className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl hover:bg-white/10 text-xs sm:text-sm text-white font-medium transition-colors text-left cursor-pointer"
      >
        <CornerDownRight className="w-4 h-4 text-[#ffcc00] aspect-square shrink-0" />
        <span className="truncate">Играть следующим</span>
      </button>

      <button
        onClick={() => {
          onAddToQueue(track);
          onClose();
        }}
        className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl hover:bg-white/10 text-xs sm:text-sm text-white font-medium transition-colors text-left cursor-pointer"
      >
        <ListEnd className="w-4 h-4 text-white/70 aspect-square shrink-0" />
        <span className="truncate">Добавить в очередь</span>
      </button>

      <button
        onClick={() => {
          onStartTrackWave(track);
          onClose();
        }}
        className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl hover:bg-white/10 text-xs sm:text-sm text-white font-medium transition-colors text-left cursor-pointer"
      >
        <Radio className="w-4 h-4 text-[#ffcc00] aspect-square shrink-0" />
        <span className="truncate">Моя волна по треку</span>
      </button>

      <div className="my-1 border-t border-white/10" />

      <button
        onClick={() => {
          toggleLike(track.id);
          onClose();
        }}
        className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl hover:bg-white/10 text-xs sm:text-sm text-white font-medium transition-colors text-left cursor-pointer"
      >
        <Heart
          className={`w-4 h-4 aspect-square shrink-0 ${
            liked ? "fill-red-500 text-red-500" : "text-white/70"
          }`}
        />
        <span className="truncate">{liked ? "Убрать из любимых" : "Нравится"}</span>
      </button>

      {primaryArtist?.id ? (
        <button
          onClick={() => {
            onArtistClick?.(primaryArtist.id);
            onClose();
          }}
          className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl hover:bg-white/10 text-xs sm:text-sm text-white font-medium transition-colors text-left cursor-pointer"
        >
          <User className="w-4 h-4 text-white/70 aspect-square shrink-0" />
          <span className="truncate">К исполнителю</span>
        </button>
      ) : null}

      <button
        onClick={() => {
          const text = artistNames ? `${artistNames} - ${track.title}` : track.title;
          navigator.clipboard.writeText(text).catch(() => {});
          onClose();
        }}
        className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl hover:bg-white/10 text-xs sm:text-sm text-white font-medium transition-colors text-left cursor-pointer"
      >
        <Copy className="w-4 h-4 text-white/70 aspect-square shrink-0" />
        <span className="truncate">Копировать название</span>
      </button>
    </div>
  );
}
