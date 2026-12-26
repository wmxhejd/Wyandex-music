import {
  useState, useEffect, useRef, useMemo,
  useLayoutEffect, useImperativeHandle, type Ref, type RefObject,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { History as HistoryIcon, Play, Heart, Search, ListMusic, Disc3, User } from "lucide-react";
import TrackList from "./TrackList";
import TrackSearchField from "./TrackSearchField";
import { filterTracks } from "../utils/trackSearch";
import { getCoverUrl } from "../utils/coverUrl";
import { HistoryBlock, HistoryDay, Track } from "../types";

export interface HistoryNavigationState {
  selectedDate: string;
  query: string;
  visibleLimit: number;
  scrollTop: number;
  dateScrollLeft: number;
}

export interface HistoryNavigationHandle {
  capture: () => HistoryNavigationState;
}

interface HistoryViewProps {
  navigationRef: Ref<HistoryNavigationHandle>;
  initialNavigation?: HistoryNavigationState;
  scrollContainerRef: RefObject<HTMLElement | null>;
  onPlayTrack: (track: Track, tracks?: Track[], sourceTitle?: string) => void;
  onArtistClick?: (artistId: number) => void;
  onAlbumClick?: (albumId: number) => void;
}

const HISTORY_PAGE_SIZE = 25;
const HISTORY_CACHE_TTL_MS = 20_000;
let historyCache: { days: HistoryDay[]; fetchedAt: number } | null = null;

let historyCacheGeneration = 0;
let historyInflight: Promise<void> | null = null;

export function clearHistoryCache(): void {
  historyCacheGeneration += 1;
  historyCache = null;
  historyInflight = null;
}

export function preloadHistoryCache(): Promise<void> {
  if (isHistoryCacheFresh()) return Promise.resolve();
  if (historyInflight) return historyInflight;
  const generation = historyCacheGeneration;
  const req = invoke<HistoryDay[]>("get_music_history_grouped")
    .then((serverDays) => {
      if (generation !== historyCacheGeneration || !Array.isArray(serverDays)) return;
      historyCache = { days: serverDays, fetchedAt: Date.now() };
    })
    .catch(() => {})
    .finally(() => {
      if (historyInflight === req) historyInflight = null;
    });
  historyInflight = req;
  return req;
}

function isHistoryCacheFresh(): boolean {
  if (!historyCache) return false;
  const age = Date.now() - historyCache.fetchedAt;
  return age >= 0 && age < HISTORY_CACHE_TTL_MS;
}

function toLocalIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDayChip(dateStr: string): string {
  if (!dateStr) return "Недавно";
  const now = new Date();
  const today = toLocalIsoDate(now);
  const yesterday = toLocalIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const dayBefore = toLocalIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2));

  if (dateStr === today) return "Сегодня";
  if (dateStr === yesterday) return "Вчера";
  if (dateStr === dayBefore) return "Позавчера";

  const parts = dateStr.split("-").map((p) => parseInt(p, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return dateStr;
  }
  const parsed = new Date(parts[0], parts[1] - 1, parts[2]);
  const sameYear = parts[0] === now.getFullYear();
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(parsed);
}

function formatDayHeading(dateStr: string): string {
  if (!dateStr) return "Недавно";
  const parts = dateStr.split("-").map((p) => parseInt(p, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return dateStr;
  }
  const now = new Date();
  const parsed = new Date(parts[0], parts[1] - 1, parts[2]);
  const sameYear = parts[0] === now.getFullYear();
  const fullDate = new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(parsed);

  const today = toLocalIsoDate(now);
  const yesterday = toLocalIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const dayBefore = toLocalIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2));

  if (dateStr === today) return `Сегодня, ${fullDate}`;
  if (dateStr === yesterday) return `Вчера, ${fullDate}`;
  if (dateStr === dayBefore) return `Позавчера, ${fullDate}`;
  return fullDate;
}

function getContextSubtitle(block: HistoryBlock): string {
  switch (block.contextType) {
    case "wave":
      return block.contextId?.startsWith("artist:")
        ? "Волна по исполнителю"
        : block.contextId?.startsWith("track:")
        ? "Волна по треку"
        : "Волна";
    case "artist":
      return "Исполнитель";
    case "playlist":
      return "Плейлист";
    case "album":
      return "Альбом";
    case "search":
      return "Поиск";
    default:
      return "";
  }
}

function ContextAvatar({ block }: { block: HistoryBlock }) {
  const [imgBroken, setImgBroken] = useState(false);
  const isFavoritePlaylist =
    block.contextType === "playlist" &&
    (block.contextId === "3" || block.contextTitle === "Мне нравится");
  const isCircle = block.contextType === "wave" || block.contextType === "artist";
  const shapeClass = isCircle ? "rounded-full" : "rounded-2xl";
  const coverUrl =
    !isFavoritePlaylist && !imgBroken && block.contextCover
      ? getCoverUrl(block.contextCover, 150)
      : undefined;

  if (block.contextType === "wave") {
    return (
      <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-gradient-to-br from-emerald-500 to-green-700 flex items-center justify-center shadow-[0_0_20px_rgba(16,185,129,0.3)] shrink-0">
        <Play className="w-5 h-5 sm:w-6 sm:h-6 text-white translate-x-0.5 aspect-square shrink-0" fill="currentColor" />
      </div>
    );
  }

  if (isFavoritePlaylist) {
    return (
      <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-tr from-rose-600 to-red-500 flex items-center justify-center shadow-[0_0_20px_rgba(244,63,94,0.3)] shrink-0">
        <Heart className="w-5 h-5 sm:w-6 sm:h-6 text-white fill-white aspect-square shrink-0" />
      </div>
    );
  }

  if (coverUrl) {
    return (
      <img
        src={coverUrl}
        alt={block.contextTitle}
        loading="lazy"
        decoding="async"
        onError={() => setImgBroken(true)}
        className={`w-12 h-12 sm:w-14 sm:h-14 ${shapeClass} object-cover shadow-lg border border-white/10 shrink-0`}
      />
    );
  }

  if (block.contextType === "search") {
    return (
      <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-white/[0.08] border border-white/10 flex items-center justify-center shrink-0">
        <Search className="w-5 h-5 sm:w-6 sm:h-6 text-amber-400 aspect-square shrink-0" />
      </div>
    );
  }

  if (block.contextType === "artist") {
    return (
      <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-white/[0.08] border border-white/10 flex items-center justify-center shrink-0">
        <User className="w-5 h-5 sm:w-6 sm:h-6 text-white/60 aspect-square shrink-0" />
      </div>
    );
  }

  if (block.contextType === "album") {
    return (
      <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-white/[0.08] border border-white/10 flex items-center justify-center shrink-0">
        <Disc3 className="w-5 h-5 sm:w-6 sm:h-6 text-white/60 aspect-square shrink-0" />
      </div>
    );
  }

  return (
    <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-white/[0.08] border border-white/10 flex items-center justify-center shrink-0">
      <ListMusic className="w-5 h-5 sm:w-6 sm:h-6 text-white/60 aspect-square shrink-0" />
    </div>
  );
}

export default function HistoryView({
  onPlayTrack, onArtistClick, onAlbumClick,
  navigationRef, initialNavigation, scrollContainerRef,
}: HistoryViewProps) {
  const [initial] = useState(() => initialNavigation);
  const [days, setDays] = useState<HistoryDay[]>(() => historyCache?.days ?? []);
  const [selectedDate, setSelectedDate] = useState(
    () => initial?.selectedDate ?? "all"
  );
  const [loading, setLoading] = useState(() => !historyCache);
  const [error, setError] = useState("");
  const [query, setQuery] = useState(() => initial?.query ?? "");
  const [visibleLimit, setVisibleLimit] = useState(
    () => Math.max(HISTORY_PAGE_SIZE, initial?.visibleLimit ?? HISTORY_PAGE_SIZE)
  );
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const dateStripRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollRef = useRef<number | null>(initial?.scrollTop ?? 0);
  const pendingDateLeftRef = useRef<number | null>(initial?.dateScrollLeft ?? 0);
  const previousFilterRef = useRef({ query, selectedDate });

  useImperativeHandle(navigationRef, () => ({
    capture: () => ({
      selectedDate,
      query,
      visibleLimit,
      scrollTop: Math.max(
        0, pendingScrollRef.current ?? scrollContainerRef.current?.scrollTop ?? 0
      ),
      dateScrollLeft: Math.max(
        0, pendingDateLeftRef.current ?? dateStripRef.current?.scrollLeft ?? 0
      ),
    }),
  }), [selectedDate, query, visibleLimit, scrollContainerRef]);

  useEffect(() => {
    if (isHistoryCacheFresh()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const generation = historyCacheGeneration;
    if (!historyCache) {
      setLoading(true);
    }
    setError("");
    queueMicrotask(async () => {
      if (cancelled) return;
      try {
        const serverDays = await invoke<HistoryDay[]>("get_music_history_grouped");
        if (cancelled || generation !== historyCacheGeneration) return;
        if (!Array.isArray(serverDays)) throw new Error("Некорректная история");
        historyCache = { days: serverDays, fetchedAt: Date.now() };
        setDays(serverDays);
      } catch (err) {
        if (!cancelled && generation === historyCacheGeneration && !historyCache) {
          setError(String(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useLayoutEffect(() => {
    const previous = previousFilterRef.current;
    if (previous.query === query && previous.selectedDate === selectedDate) return;
    previousFilterRef.current = { query, selectedDate };
    pendingScrollRef.current = null;
    pendingDateLeftRef.current = null;
    setVisibleLimit(HISTORY_PAGE_SIZE);
  }, [query, selectedDate]);

  useLayoutEffect(() => {
    if (loading || error) return;
    if (selectedDate !== "all" && !days.some((d) => d.date === selectedDate)) {
      pendingScrollRef.current = 0;
      pendingDateLeftRef.current = 0;
      previousFilterRef.current = { query, selectedDate: "all" };
      setSelectedDate("all");
      setVisibleLimit(HISTORY_PAGE_SIZE);
      return;
    }
    const strip = dateStripRef.current;
    if (pendingDateLeftRef.current !== null) {
      if (strip) strip.scrollLeft = Math.max(0, pendingDateLeftRef.current);
      pendingDateLeftRef.current = null;
    }
    const container = scrollContainerRef.current;
    const target = pendingScrollRef.current;
    if (!container || target === null) return;
    pendingScrollRef.current = null;
    container.scrollTo({
      top: Math.min(Math.max(0, target), Math.max(0, container.scrollHeight - container.clientHeight)),
      behavior: "instant",
    });
  }, [loading, days, selectedDate, query, error, scrollContainerRef]);

  const scopedDays = useMemo(() => {
    if (selectedDate === "all") return days;
    return days.filter((d) => d.date === selectedDate);
  }, [days, selectedDate]);

  const filteredDays = useMemo(() => {
    return scopedDays
      .map((day) => ({
        date: day.date,
        blocks: day.blocks
          .map((block) => ({
            ...block,
            tracks: filterTracks(block.tracks, query),
          }))
          .filter((block) => block.tracks.length > 0),
      }))
      .filter((day) => day.blocks.length > 0);
  }, [scopedDays, query]);

  const allFilteredTracks = useMemo(
    () => filteredDays.flatMap((d) => d.blocks.flatMap((b) => b.tracks)),
    [filteredDays]
  );

  const totalUnfilteredCount = useMemo(
    () => days.reduce((acc, d) => acc + d.blocks.reduce((bAcc, b) => bAcc + b.tracks.length, 0), 0),
    [days]
  );

  const visibleDays = useMemo(() => {
    let remaining = visibleLimit;
    const sliced: HistoryDay[] = [];
    for (const day of filteredDays) {
      if (remaining <= 0) break;
      const slicedBlocks: HistoryBlock[] = [];
      for (const block of day.blocks) {
        if (remaining <= 0) break;
        const take = block.tracks.slice(0, remaining);
        if (take.length > 0) {
          slicedBlocks.push({ ...block, tracks: take });
          remaining -= take.length;
        }
      }
      if (slicedBlocks.length > 0) {
        sliced.push({ date: day.date, blocks: slicedBlocks });
      }
    }
    return sliced;
  }, [filteredDays, visibleLimit]);

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || loading) return;
    let cancelled = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!cancelled && entries.some((e) => e.isIntersecting)) {
          setVisibleLimit((c) => Math.min(allFilteredTracks.length, c + HISTORY_PAGE_SIZE));
        }
      },
      { rootMargin: "320px 0px" }
    );
    observer.observe(node);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [visibleLimit, allFilteredTracks.length, loading, selectedDate, query]);

  const handleContextClick = (block: HistoryBlock) => {
    if (block.contextType === "artist" && block.contextId && onArtistClick) {
      const id = parseInt(block.contextId, 10);
      if (Number.isFinite(id)) onArtistClick(id);
    } else if (block.contextType === "album" && block.contextId && onAlbumClick) {
      const id = parseInt(block.contextId, 10);
      if (Number.isFinite(id)) onAlbumClick(id);
    }
  };

  if (loading && (days.length === 0 || initial !== undefined)) {
    return (
      <div className="flex items-center justify-center py-32">
        <div className="w-10 h-10 border-4 border-cyan-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6 sm:space-y-8 select-none max-w-5xl pb-14">
      <div className="nx-hero flex items-center space-x-4 sm:space-x-5">
        <div className="w-12 h-12 sm:w-16 sm:h-16 aspect-square rounded-2xl sm:rounded-3xl bg-gradient-to-tr from-cyan-500 to-blue-600 flex items-center justify-center shadow-[0_0_35px_rgba(6,182,212,0.45)] shrink-0">
          <HistoryIcon className="w-6 h-6 sm:w-8 sm:h-8 aspect-square text-white shrink-0" />
        </div>
        <div>
          <h1 className="text-2xl sm:text-4xl font-black text-white tracking-tight">История прослушиваний</h1>
        </div>
      </div>

      {error && <p className="text-xs sm:text-sm text-red-400 break-words">{error}</p>}

      {totalUnfilteredCount > 0 ? (
        <div className="space-y-6">
          {days.length > 1 && (
            <div ref={dateStripRef} className="nx-tabs flex items-center space-x-6 border-b border-white/10 overflow-x-auto">
              <button
                onClick={() => setSelectedDate("all")}
                className={`relative pb-2.5 text-xs sm:text-sm font-bold transition-colors shrink-0 cursor-pointer ${
                  selectedDate === "all" ? "text-[#ffcc00]" : "text-white/45 hover:text-white"
                }`}
              >
                <span>Все</span>
                {selectedDate === "all" && (
                  <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#ffcc00] shadow-[0_0_12px_rgba(255,204,0,0.8)]" />
                )}
              </button>
              {days.map((day) => {
                const isSelected = selectedDate === day.date;
                return (
                  <button
                    key={day.date || "unknown"}
                    onClick={() => setSelectedDate(isSelected ? "all" : day.date)}
                    className={`relative pb-2.5 text-xs sm:text-sm font-bold transition-colors shrink-0 cursor-pointer ${
                      isSelected ? "text-[#ffcc00]" : "text-white/45 hover:text-white"
                    }`}
                  >
                    <span>{formatDayChip(day.date)}</span>
                    {isSelected && (
                      <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#ffcc00] shadow-[0_0_12px_rgba(255,204,0,0.8)]" />
                    )}
                  </button>
                );
              })}
            </div>
          )}

          <TrackSearchField
            value={query}
            onChange={setQuery}
            resultCount={allFilteredTracks.length}
            totalCount={totalUnfilteredCount}
          />

          {allFilteredTracks.length === 0 ? (
            <div className="text-center py-16 sm:py-24 text-white/30 text-xs sm:text-sm">
              Ничего не найдено по запросу «{query}».
            </div>
          ) : (
            <div className="space-y-12">
              {visibleDays.map((day) => (
                <div key={day.date || "unknown"} className="pt-4 space-y-7">
                  <div className="pb-3 border-b border-white/[0.08] px-1">
                    <h2 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
                      {formatDayHeading(day.date)}
                    </h2>
                  </div>

                  <div className="space-y-10">
                    {day.blocks.map((block, bIdx) => {
                      const subtitle = getContextSubtitle(block);
                      const isClickable =
                        (block.contextType === "artist" && Boolean(onArtistClick) && Boolean(block.contextId)) ||
                        (block.contextType === "album" && Boolean(onAlbumClick) && Boolean(block.contextId));

                      return (
                        <div
                          key={`${day.date}-${block.contextType}-${bIdx}`}
                          className={`space-y-4 ${bIdx > 0 ? "pt-7 border-t border-white/[0.08]" : "pt-1"}`}
                        >
                          <div
                            onClick={() => isClickable && handleContextClick(block)}
                            className={`flex items-center space-x-4 px-1 ${
                              isClickable ? "cursor-pointer group" : ""
                            }`}
                          >
                            <ContextAvatar block={block} />
                            <div className="min-w-0">
                              {subtitle && (
                                <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-widest text-[#ffcc00]/80 mb-0.5">
                                  {subtitle}
                                </p>
                              )}
                              <h3
                                className={`text-lg sm:text-xl font-black text-white truncate ${
                                  isClickable ? "group-hover:text-[#ffcc00] transition-colors" : ""
                                }`}
                              >
                                {block.contextTitle}
                              </h3>
                            </div>
                          </div>

                          <div className="ml-6 sm:ml-7 pl-3 sm:pl-4 border-l border-white/[0.10]">
                            <TrackList
                              tracks={block.tracks}
                              hideNumbers={true}
                              pageSize={block.tracks.length}
                              onPlayTrack={(t) => onPlayTrack(t, allFilteredTracks, "История")}
                              query={query}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}

              {visibleLimit < allFilteredTracks.length && (
                <div ref={sentinelRef} className="h-8" />
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="text-center py-24 sm:py-32 text-white/30 text-xs sm:text-sm">
          История пуста. Включите любой трек, чтобы он появился здесь.
        </div>
      )}
    </div>
  );
}
