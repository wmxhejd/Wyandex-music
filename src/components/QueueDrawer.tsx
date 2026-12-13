import { useEffect, useRef, useState } from "react";
import { X, Play, Trash2, ListMusic } from "lucide-react";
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
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;
    setVisibleUpcoming(QUEUE_PAGE_SIZE);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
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
      <div
        onClick={onClose}
        className="flex-1 bg-black/50 backdrop-blur-[2px]"
      />
      <aside className="w-80 sm:w-96 h-full bg-[#0c0c12]/95 border-l border-white/10 shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.08] shrink-0">
          <div className="flex items-center space-x-2.5 min-w-0">
            <ListMusic className="w-5 h-5 text-[#ffcc00] aspect-square shrink-0" />
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-black text-white truncate">Очередь</h2>
              {(sourceTitle || isWaveMode) && (
                <p className="text-[11px] text-white/45 truncate">
                  {sourceTitle || "Моя волна"}
                </p>
              )}
            </div>
          </div>

          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-white/[0.06] hover:bg-white/[0.14] text-white/70 hover:text-white transition-colors flex items-center justify-center shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4 aspect-square shrink-0" />
          </button>
        </div>

        <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 py-4 space-y-5 smooth-scroll-pane">
          {currentTrack && (
            <div className="space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-white/40 px-2">
                Сейчас играет
              </p>
              <div
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  openTrackMenu(currentTrack, e.clientX, e.clientY);
                }}
                className="flex items-center space-x-3 px-2.5 py-2 rounded-2xl bg-[#ffcc00]/10 border border-[#ffcc00]/25"
              >
                {activeCover ? (
                  <img
                    src={activeCover}
                    alt={currentTrack.title}
                    className="w-10 h-10 rounded-xl object-cover shrink-0"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-xl bg-white/10 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-xs sm:text-sm font-bold text-[#ffcc00] truncate leading-normal py-0.5">
                    {currentTrack.title}
                  </p>
                  <p className="text-[11px] text-white/60 truncate leading-normal">
                    {currentTrack.artists?.map((a) => a.name).join(", ")}
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between px-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-white/40">
                Далее
              </p>
              {upcoming.length > 0 && (
                <button
                  onClick={onClearUpcoming}
                  className="text-[11px] font-semibold text-white/45 hover:text-red-400 transition-colors flex items-center space-x-1 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3 aspect-square shrink-0" />
                  <span>Очистить</span>
                </button>
              )}
            </div>

            {upcoming.length === 0 ? (
              <div className="px-2 py-8 text-center text-xs text-white/35">
                Дальше треков нет. Нажмите правой кнопкой по любому треку и выберите «Играть следующим».
              </div>
            ) : (
              <div className="space-y-1">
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
                      className="flex items-center space-x-2.5 px-2.5 py-2 rounded-xl hover:bg-white/[0.06] transition-colors group cursor-pointer"
                    >
                      <div className="relative w-9 h-9 rounded-lg overflow-hidden bg-white/[0.05] shrink-0">
                        {cov && (
                          <img
                            src={cov}
                            alt={t.title}
                            loading="lazy"
                            decoding="async"
                            className="w-full h-full object-cover"
                          />
                        )}
                        <div className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-[#ffcc00]">
                          <Play className="w-3.5 h-3.5 aspect-square shrink-0" fill="currentColor" />
                        </div>
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-white truncate group-hover:text-[#ffcc00] transition-colors leading-normal">
                          {t.title}
                        </p>
                        <p className="text-[11px] text-white/45 truncate leading-normal">
                          {t.artists?.map((a) => a.name).join(", ")}
                        </p>
                      </div>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveFromIndex(realIndex);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-1 text-white/40 hover:text-red-400 transition-opacity shrink-0 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5 aspect-square shrink-0" />
                      </button>
                    </div>
                  );
                })}
                {visibleUpcoming < upcoming.length && (
                  <div ref={sentinelRef} className="h-6" />
                )}
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
