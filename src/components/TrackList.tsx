import ArtistLinks from "./ArtistLinks";
import { useState, useEffect, useRef, useLayoutEffect } from "react";
import { Play, Heart } from "lucide-react";
import { Track } from "../types";
import { useLikes } from "../context/LikesContext";
import { useTrackActions } from "../context/TrackActionsContext";
import { highlightParts } from "../utils/trackSearch";
import { getCoverUrl as coverUrlOf } from "../utils/coverUrl";

interface TrackListProps {
  tracks: Track[];
  onPlayTrack: (track: Track, tracks?: Track[]) => void;
  query?: string;
  hideNumbers?: boolean;
  showEmptyHearts?: boolean;
  pageSize?: number;
  initialVisibleCount?: number;
  onVisibleCountChange?: (count: number) => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}

export default function TrackList({
  tracks,
  onPlayTrack,
  query = "",
  hideNumbers = false,
  showEmptyHearts = false,
  pageSize = 25,
  initialVisibleCount,
  onVisibleCountChange,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
}: TrackListProps) {
  const { isLiked, toggleLike } = useLikes();
  const { openTrackMenu } = useTrackActions();
  const [visibleCount, setVisibleCount] = useState(() => {
    if (initialVisibleCount === undefined || !Number.isSafeInteger(initialVisibleCount)) {
      return pageSize;
    }

    return Math.max(pageSize, Math.min(initialVisibleCount, tracks.length));
  });

  useLayoutEffect(() => {
    onVisibleCountChange?.(visibleCount);
  }, [visibleCount, onVisibleCountChange]);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const prevFirstIdRef = useRef<string | undefined>(tracks[0]?.id ? String(tracks[0].id) : undefined);
  const prevQueryRef = useRef(query);

  useEffect(() => {
    const firstId = tracks[0]?.id ? String(tracks[0].id) : undefined;
    const queryChanged = prevQueryRef.current !== query;
    const listReplaced = tracks.length === 0 || (firstId !== undefined && firstId !== prevFirstIdRef.current);

    if (queryChanged || listReplaced) {
      setVisibleCount(pageSize);
    }

    prevFirstIdRef.current = firstId;
    prevQueryRef.current = query;
  }, [tracks, query, pageSize]);

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (visibleCount < tracks.length) {
          setVisibleCount((prev) => Math.min(tracks.length, prev + pageSize));
        } else if (hasMore && !loadingMore && onLoadMore) {
          onLoadMore();
        }
      },
      { rootMargin: "320px 0px" }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [visibleCount, tracks.length, pageSize, hasMore, loadingMore, onLoadMore]);

  const renderHighlighted = (text: string) => {
    if (!query.trim()) return text;
    return highlightParts(text, query).map((part, i) =>
      part.match ? (
        <mark key={i} className="bg-[#ffcc00]/25 text-[#ffcc00] rounded-[2px]">
          {part.text}
        </mark>
      ) : (
        <span key={i}>{part.text}</span>
      )
    );
  };

  const formatDuration = (ms: number) => {
    const minutes = Math.floor(ms / 60000);
    const seconds = Math.floor((ms % 60000) / 1000);
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
  };

  const getCoverUrl = (coverUri?: string) => {
    if (!coverUri) return undefined;
    return coverUrlOf(coverUri, 150);
  };

  const visibleTracks = tracks.slice(0, visibleCount);
  const canShowSentinel = visibleCount < tracks.length || hasMore;

  return (
    <div className="divide-y divide-white/[0.05] select-none">
      {visibleTracks.map((track, index) => {
        const coverUrl = getCoverUrl(track.coverUri);
        const liked = isLiked(track.id);

        return (
          <div
            key={`${track.id}-${index}`}
            className="track-row flex items-center gap-3 px-2.5 sm:px-3 py-2.5 hover:bg-transparent transition-colors duration-150 group cursor-pointer"
            onClick={() => onPlayTrack(track, tracks)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openTrackMenu(track, e.clientX, e.clientY);
            }}
          >
            {!hideNumbers && (
              <>
                <div className="w-6 text-center text-xs font-mono text-white/30 group-hover:hidden flex-shrink-0">
                  {String(index + 1).padStart(2, "0")}
                </div>
                <div className="w-6 items-center justify-center hidden group-hover:flex text-white flex-shrink-0">
                  <Play className="w-3.5 h-3.5 aspect-square shrink-0" fill="currentColor" />
                </div>
              </>
            )}

            <div className="relative w-10 h-10 aspect-square rounded-lg overflow-hidden flex-shrink-0 bg-white/[0.05]">
              {coverUrl && (
                <img
                  src={coverUrl}
                  alt={track.title}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover"
                />
              )}
              {hideNumbers && (
                <div className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-[#ffcc00]">
                  <Play className="w-4 h-4 aspect-square shrink-0" fill="currentColor" />
                </div>
              )}
            </div>

            <div className="flex-1 min-w-0">
              <h3 className="text-[13.5px] font-medium text-white/95 leading-snug truncate group-hover:text-white transition-colors">
                {renderHighlighted(track.title)}
              </h3>
              <p className="text-xs text-white/44 leading-snug truncate mt-0.5">
                <ArtistLinks artists={track.artists} renderName={renderHighlighted} />
              </p>
            </div>

            <button
              className={`p-1.5 rounded-lg transition-opacity flex-shrink-0 cursor-pointer ${
                liked
                  ? "opacity-100 text-rose-400"
                  : showEmptyHearts
                    ? "opacity-100 text-white/35 hover:text-white"
                    : "opacity-0 group-hover:opacity-100 text-white/35 hover:text-white"
              }`}
              onClick={(e) => {
                e.stopPropagation();
                toggleLike(track.id);
              }}
            >
              <Heart className={`w-4 h-4 aspect-square shrink-0 ${liked ? "fill-rose-400 text-rose-400" : ""}`} />
            </button>

            <span className="text-[11px] text-white/38 font-mono w-11 text-right flex-shrink-0">
              {formatDuration(track.durationMs)}
            </span>
          </div>
        );
      })}

      {canShowSentinel && (
        <div ref={sentinelRef} className="h-8 flex items-center justify-center">
          {loadingMore && (
            <div className="w-4 h-4 border-2 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />
          )}
        </div>
      )}
    </div>
  );
}
