import ArtistLinks from "./ArtistLinks";
import { useEffect, useRef, useState } from "react";
import { X, Play, Trash2 } from "lucide-react";
import { Track } from "../types";
import { getCoverUrl } from "../utils/coverUrl";
import { useTrackActions } from "../context/TrackActionsContext";

interface QueueDrawerProps {
  isOpen: boolean;
  queue: Track[];
  queueIndex: number;
  currentTrack: Track | null;
  sourceTitle: string | null;
  isWaveMode: boolean;
  onClose: () => void;
  onPlayFromIndex: (index: number) => void;
  onRemoveFromIndex: (index: number) => void;
  onClearUpcoming: () => void;
}

const QUEUE_PAGE_SIZE = 25;

export default function QueueDrawer({
  isOpen,
  queue,
  queueIndex,
  currentTrack,
  sourceTitle,
  isWaveMode,
  onClose,
  onPlayFromIndex,
  onRemoveFromIndex,
  onClearUpcoming,
}: QueueDrawerProps) {
  const { openTrackMenu } = useTrackActions();
  const [visibleUpcoming, setVisibleUpcoming] = useState(QUEUE_PAGE_SIZE);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setVisibleUpcoming(QUEUE_PAGE_SIZE);
  }, [isOpen]);

  const upcoming = queueIndex >= 0 && queueIndex < queue.length ? queue.slice(queueIndex + 1) : [];

  useEffect(() => {
    if (!isOpen) return;
    const node = sentinelRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleUpcoming((c) => Math.min(upcoming.length, c + QUEUE_PAGE_SIZE));
        }
      },
      { root: scrollRef.current, rootMargin: "240px 0px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [isOpen, upcoming.length, visibleUpcoming]);

  if (!isOpen) return null;

  const activeCover = getCoverUrl(currentTrack?.coverUri, 150);
  const shownUpcoming = upcoming.slice(0, visibleUpcoming);

  return (
    <div className="fixed inset-0 z-[70] flex justify-end select-none">
      <div onClick={onClose} className="fixed inset-0 bg-black/62 nx-fade-in" />
      <aside className="relative w-[min(92vw,25rem)] h-full bg-[#07070b] border-l border-white/[0.1] flex flex-col overflow-hidden nx-drawer-in">
        <div className="flex items-start justify-between px-6 pt-5 pb-4 shrink-0">
          <div className="min-w-0">
            <div className="flex items-baseline gap-2.5">
              <h2 className="text-lg font-bold text-white tracking-[-0.02em]">Очередь</h2>
              <span className="text-[11px] font-mono text-white/32">{upcoming.length}</span>
            </div>
            {(sourceTitle || isWaveMode) && (
              <p className="text-xs text-white/38 truncate mt-0.5">{sourceTitle || "Моя волна"}</p>
            )}
          </div>
          <button onClick={onClose} className="nx-bare-btn text-white/45 hover:text-white -mr-1">
            <X className="w-5 h-5 aspect-square shrink-0" />
          </button>
        </div>

        <div ref={scrollRef} className="flex-1 overflow-y-auto px-6 pb-8 space-y-6 smooth-scroll-pane">
          {currentTrack && (
            <div
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openTrackMenu(currentTrack, e.clientX, e.clientY);
              }}
              className="flex items-center gap-3.5 pb-5 border-b border-white/[0.1]"
            >
              {activeCover ? (
                <img src={activeCover} alt={currentTrack.title} className="w-12 h-12 rounded-[4px] object-cover shrink-0" />
              ) : (
                <div className="w-12 h-12 rounded-[4px] bg-white/[0.06] shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-white truncate leading-snug">{currentTrack.title}</p>
                <p className="text-xs text-white/48 truncate leading-snug mt-0.5">
                  <ArtistLinks artists={currentTrack.artists} />
                </p>
              </div>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between pb-2.5 mb-1">
              <span className="text-[10.5px] uppercase tracking-[0.16em] text-white/32 font-semibold">Далее</span>
              {upcoming.length > 0 && (
                <button
                  onClick={onClearUpcoming}
                  className="text-[11px] font-medium text-white/42 hover:text-rose-300 transition-colors flex items-center gap-1.5 cursor-pointer bg-transparent border-none shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5 aspect-square shrink-0" />
                  <span>Очистить</span>
                </button>
              )}
            </div>

            {upcoming.length === 0 ? (
              <div className="py-12 text-center text-xs text-white/28">Очередь пуста</div>
            ) : (
              <div className="divide-y divide-white/[0.045]">
                {shownUpcoming.map((t, idx) => {
                  const realIndex = queueIndex + 1 + idx;
                  const cov = getCoverUrl(t.coverUri, 150);
                  return (
                    <div
                      key={`${t.id}-${realIndex}`}
                      onClick={() => onPlayFromIndex(realIndex)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        openTrackMenu(t, e.clientX, e.clientY);
                      }}
                      className="flex items-center gap-3 py-2.5 hover:translate-x-1 transition-all duration-200 group cursor-pointer"
                    >
                      <span className="w-5 text-[10.5px] font-mono text-white/26 text-left shrink-0 group-hover:hidden">
                        {String(idx + 1).padStart(2, "0")}
                      </span>
                      <span className="w-5 hidden group-hover:flex items-center justify-start text-white shrink-0">
                        <Play className="w-3 h-3 aspect-square shrink-0" fill="currentColor" />
                      </span>
                      <div className="w-9 h-9 rounded-[4px] overflow-hidden bg-white/[0.05] shrink-0">
                        {cov && <img src={cov} alt={t.title} loading="lazy" decoding="async" className="w-full h-full object-cover" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-medium text-white/86 truncate group-hover:text-white leading-snug">{t.title}</p>
                        <p className="text-[11px] text-white/38 truncate leading-snug">
                          <ArtistLinks artists={t.artists} />
                        </p>
                      </div>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveFromIndex(realIndex);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-1 text-white/35 hover:text-rose-300 transition-opacity shrink-0 cursor-pointer bg-transparent border-none"
                      >
                        <X className="w-3.5 h-3.5 aspect-square shrink-0" />
                      </button>
                    </div>
                  );
                })}
                {visibleUpcoming < upcoming.length && <div ref={sentinelRef} className="h-6" />}
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
