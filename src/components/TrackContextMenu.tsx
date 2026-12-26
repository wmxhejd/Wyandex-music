import { validArtistId } from "./ArtistLinks";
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
  }, [x, y, track]);

  useEffect(() => {
    const handlePointer = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      onClose();
    };

    window.addEventListener("mousedown", handlePointer);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("mousedown", handlePointer);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [onClose]);

  const artistNames = track.artists?.map((a) => a.name).join(", ") || "";
  const containerClass = "fixed z-[100] w-56 max-h-[calc(100vh-16px)] overflow-y-auto overscroll-contain nx-menu nx-pop-in py-1.5 select-none";
  const rowClass = "w-full flex items-center gap-3 px-4 py-2 hover:translate-x-1 text-[12.5px] text-white/82 hover:text-white font-medium transition-all duration-150 text-left cursor-pointer bg-transparent border-none";

  return (
    <div
      ref={menuRef}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      className={containerClass}
    >
      <button onClick={() => { onPlayNext(track); onClose(); }} className={rowClass}>
        <CornerDownRight className="w-4 h-4 text-white/55 aspect-square shrink-0" />
        <span className="truncate">Играть следующим</span>
      </button>

      <button onClick={() => { onAddToQueue(track); onClose(); }} className={rowClass}>
        <ListEnd className="w-4 h-4 text-white/55 aspect-square shrink-0" />
        <span className="truncate">Добавить в очередь</span>
      </button>

      <button onClick={() => { onStartTrackWave(track); onClose(); }} className={rowClass}>
        <Radio className="w-4 h-4 text-white/55 aspect-square shrink-0" />
        <span className="truncate">Моя волна по треку</span>
      </button>

      <div className="my-1.5 mx-4 border-t border-white/[0.08]" />

      <button onClick={() => { toggleLike(track.id); onClose(); }} className={rowClass}>
        <Heart className={`w-4 h-4 aspect-square shrink-0 ${liked ? "fill-rose-400 text-rose-400" : "text-white/55"}`} />
        <span className="truncate">{liked ? "Убрать из любимых" : "Нравится"}</span>
      </button>

      {onArtistClick && track.artists?.map((artist, index) => {
        const id = validArtistId(artist.id);
        if (id === null) return null;
        return (
          <button
            key={`${id}-${index}`}
            type="button"
            title={artist.name}
            onClick={() => { onClose(); onArtistClick(id); }}
            className={rowClass}
          >
            <User className="w-4 h-4 text-white/55 aspect-square shrink-0" />
            <span className="truncate">{track.artists.length === 1 ? "К исполнителю" : artist.name}</span>
          </button>
        );
      })}

      <button
        onClick={() => {
          const text = artistNames ? `${artistNames} - ${track.title}` : track.title;
          navigator.clipboard.writeText(text).catch(() => {});
          onClose();
        }}
        className={rowClass}
      >
        <Copy className="w-4 h-4 text-white/55 aspect-square shrink-0" />
        <span className="truncate">Копировать название</span>
      </button>
    </div>
  );
}
