import { useState, useEffect, useRef } from "react";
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
  pageSize?: number;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}

export default function TrackList({
  tracks,
  onPlayTrack,
  query = "",
  hideNumbers = false,
  pageSize = 25,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
}: TrackListProps) {
  const { isLiked, toggleLike } = useLikes();
  const { openTrackMenu } = useTrackActions();
  const [visibleCount, setVisibleCount] = useState(pageSize);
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
    <div className="space-y-1 select-none">
      {visibleTracks.map((track, index) => {
        const coverUrl = getCoverUrl(track.coverUri);

        return (
          <div
            key={`${track.id}-${index}`}
            className="track-row flex items-center space-x-2.5 sm:space-x-3.5 px-2.5 sm:px-3.5 py-2 sm:py-2.5 rounded-2xl hover:bg-white/[0.06] transition-colors duration-150 group cursor-pointer"
            onClick={() => onPlayTrack(track, tracks)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openTrackMenu(track, e.clientX, e.clientY);
            }}
          >
            {!hideNumbers && (
              <>
                <div className="w-5 sm:w-7 text-center text-xs sm:text-sm font-semibold text-white/70 group-hover:hidden flex-shrink-0">
                  {index + 1}
                </div>
                <div className="w-5 sm:w-7 items-center justify-center hidden group-hover:flex text-[#ffcc00] flex-shrink-0">
                  <Play className="w-3.5 h-3.5 sm:w-4 sm:h-4 aspect-square shrink-0" fill="currentColor" />
                </div>
              </>
            )}

            <div className="relative w-10 h-10 sm:w-11 sm:h-11 aspect-square rounded-xl overflow-hidden flex-shrink-0 shadow-md bg-white/[0.05]">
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
                <div className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center text-[#ffcc00]">
                  <Play className="w-4 h-4 aspect-square shrink-0" fill="currentColor" />
                </div>
              )}
            </div>

            <div className="flex-1 min-w-0">
              <h3 className="text-xs sm:text-sm font-semibold text-white leading-normal truncate group-hover:text-[#ffcc00] transition-colors duration-150">
                {renderHighlighted(track.title)}
              </h3>
              <p className="text-[11px] sm:text-xs text-white/50 leading-normal truncate">
                {renderHighlighted(track.artists.map((a) => a.name).join(", "))}
              </p>
            </div>

            <button
              className="opacity-0 group-hover:opacity-100 transition-opacity duration-150 text-white/40 hover:text-red-400 p-1 flex-shrink-0"
              onClick={(e) => {
                e.stopPropagation();
                toggleLike(track.id);
              }}
            >
              <Heart
                className={`w-4 h-4 sm:w-4.5 sm:h-4.5 aspect-square shrink-0 ${isLiked(track.id) ? "fill-red-500 text-red-500 !opacity-100" : ""}`}
              />
            </button>

            <span className="text-[11px] sm:text-xs text-white/50 font-mono w-12 sm:w-14 text-right flex-shrink-0">
              {formatDuration(track.durationMs)}
            </span>
          </div>
        );
      })}

      {canShowSentinel && (
        <div ref={sentinelRef} className="h-8 flex items-center justify-center">
          {loadingMore && (
            <div className="w-5 h-5 border-2 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />
          )}
        </div>
      )}
    </div>
  );
}
