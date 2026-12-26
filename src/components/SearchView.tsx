import ArtistLinks from "./ArtistLinks";
import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useLayoutEffect,
  useImperativeHandle,
  type Ref,
  type RefObject,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { Search, Music2, Disc3, X } from "lucide-react";
import TrackList from "./TrackList";
import { Track } from "../types";
import { getCoverUrl as coverUrlOf } from "../utils/coverUrl";

export interface SearchNavigationState {
  query: string;
  searchType: SearchType;
  visibleGridCount: number;
  visibleTrackCount: number;
  scrollTop: number;
  artistScrollLeft: number;
}

export interface SearchNavigationHandle {
  capture: () => SearchNavigationState;
}

interface SearchResults {
  tracks: Track[];
  artists: Artist[];
  albums: SearchAlbum[];
}

export interface SearchCacheEntry {
  query: string;
  searchType: SearchType;
  fetchedAt: number;
  results: SearchResults;
  page?: number;
  hasMore?: boolean;
}

const SEARCH_CACHE_TTL_MS = 120_000;
const SEARCH_GRID_SIZE = 24;
const SEARCH_TRACK_SIZE = 25;
const SEARCH_PAGE_MIN_FOR_MORE = 10;
const SEARCH_MAX_PAGE = 15;

function readSearchCacheEntry(
  cache: SearchCacheEntry | null,
  query: string,
  searchType: SearchType
): SearchCacheEntry | null {
  if (!cache || cache.query !== query || cache.searchType !== searchType) {
    return null;
  }

  const age = Date.now() - cache.fetchedAt;
  return age >= 0 && age < SEARCH_CACHE_TTL_MS ? cache : null;
}

function mergeUniqueById<T extends { id: string | number }>(
  existing: T[],
  incoming: T[]
): { merged: T[]; added: number } {
  const seen = new Set(existing.map((item) => String(item.id)));
  const merged = existing.slice();
  let added = 0;
  for (const item of incoming) {
    const key = String(item.id);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
    added += 1;
  }
  return { merged, added };
}

interface SearchViewProps {
  navigationRef?: Ref<SearchNavigationHandle>;
  initialNavigation?: SearchNavigationState;
  scrollContainerRef: RefObject<HTMLElement | null>;
  searchCacheRef: RefObject<SearchCacheEntry | null>;
  query: string;
  onQueryChange: (q: string) => void;
  onPlayTrack: (track: Track, tracks?: Track[]) => void;
  onArtistClick?: (artistId: number) => void;
  onAlbumClick?: (albumId: number) => void;
}

type SearchType = "top" | "track" | "artist" | "album";

interface Artist {
  id: number;
  name: string;
  cover?: {
    uri?: string;
  };
}

interface SearchAlbum {
  id: number;
  title: string;
  year?: number;
  coverUri?: string;
  artists: { id: number; name: string }[];
  trackCount?: number;
}

export default function SearchView({
  query,
  onQueryChange,
  onPlayTrack,
  onArtistClick,
  onAlbumClick,
  navigationRef,
  initialNavigation,
  scrollContainerRef,
  searchCacheRef,
}: SearchViewProps) {
  const [initial] = useState(() =>
    initialNavigation?.query === query ? initialNavigation : undefined
  );

  const [searchType, setSearchType] = useState<SearchType>(
    initial?.searchType ?? "top"
  );

  const [initialEntry] = useState(() => readSearchCacheEntry(searchCacheRef.current, query, initial?.searchType ?? "top"));
  const [results, setResults] = useState<SearchResults | null>(() => initialEntry?.results ?? null);
  const [hasMore, setHasMore] = useState<boolean>(() => initialEntry?.hasMore ?? false);
  const [loadingMore, setLoadingMore] = useState(false);

  const [error, setError] = useState("");
  const [visibleGridCount, setVisibleGridCount] = useState(
    initial?.visibleGridCount ?? SEARCH_GRID_SIZE
  );

  const requestIdRef = useRef(0);
  const pageRef = useRef(initialEntry?.page ?? 0);
  const loadingMoreRef = useRef(false);
  const gridSentinelRef = useRef<HTMLDivElement | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const artistStripRef = useRef<HTMLDivElement | null>(null);
  const visibleTrackCountRef = useRef(
    initial?.visibleTrackCount ?? SEARCH_TRACK_SIZE
  );
  const pendingScrollRef = useRef<number | null>(initial?.scrollTop ?? 0);
  const pendingArtistScrollRef = useRef(initial?.artistScrollLeft ?? 0);
  const previousSearchRef = useRef({ query, searchType });

  const tracks = results?.tracks ?? [];
  const artists = results?.artists ?? [];
  const albums = results?.albums ?? [];
  const loading = Boolean(query.trim()) && results === null && !error;

  const handleVisibleTrackCount = useCallback((count: number) => {
    visibleTrackCountRef.current = count;
  }, []);

  useImperativeHandle(navigationRef, () => ({
    capture: () => ({
      query,
      searchType,
      visibleGridCount,
      visibleTrackCount: visibleTrackCountRef.current,
      scrollTop: Math.max(
        0,
        pendingScrollRef.current ?? scrollContainerRef.current?.scrollTop ?? 0
      ),
      artistScrollLeft: Math.max(
        0,
        artistStripRef.current?.scrollLeft ?? pendingArtistScrollRef.current
      ),
    }),
  }), [query, searchType, visibleGridCount, scrollContainerRef]);

  useLayoutEffect(() => {
    const previous = previousSearchRef.current;

    if (previous.query === query && previous.searchType === searchType) {
      return;
    }

    previousSearchRef.current = { query, searchType };
    requestIdRef.current += 1;
    pendingScrollRef.current = 0;
    pendingArtistScrollRef.current = 0;
    visibleTrackCountRef.current = SEARCH_TRACK_SIZE;
    setVisibleGridCount(SEARCH_GRID_SIZE);
    setError("");

    const cachedEntry = query.trim()
      ? readSearchCacheEntry(searchCacheRef.current, query, searchType)
      : null;
    pageRef.current = cachedEntry?.page ?? 0;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setHasMore(cachedEntry?.hasMore ?? false);
    setResults(cachedEntry?.results ?? null);

    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "instant" });
  }, [query, searchType, searchCacheRef, scrollContainerRef]);

  useEffect(() => {
    if (!query.trim() || results !== null || error) return;

    const requestId = ++requestIdRef.current;
    let cancelled = false;

    const isStale = () =>
      cancelled || requestId !== requestIdRef.current;

    const searchContent = async () => {
      try {
        let next: SearchResults;
        let nextHasMore = false;

        if (searchType === "top" || searchType === "artist") {
          const data = await invoke<{ tracks: Track[]; artists: Artist[] }>(
            "search_all",
            { query, page: 0 }
          );

          if (isStale()) return;

          const nextArtists = data.artists || [];
          next = {
            tracks: searchType === "top"
              ? data.tracks || []
              : data.tracks?.slice(0, 10) || [],
            artists: nextArtists,
            albums: [],
          };
          nextHasMore = searchType === "artist" && nextArtists.length >= SEARCH_PAGE_MIN_FOR_MORE;
        } else if (searchType === "track") {
          const data = await invoke<Track[]>(
            "search_tracks",
            { query, searchType: "track", page: 0 }
          );

          if (isStale()) return;
          next = { tracks: data, artists: [], albums: [] };
          nextHasMore = data.length >= SEARCH_PAGE_MIN_FOR_MORE;
        } else {
          const data = await invoke<SearchAlbum[]>(
            "search_albums",
            { query, page: 0 }
          );

          if (isStale()) return;
          next = { tracks: [], artists: [], albums: data };
          nextHasMore = data.length >= SEARCH_PAGE_MIN_FOR_MORE;
        }

        if (isStale()) return;

        pageRef.current = 0;
        setHasMore(nextHasMore);
        searchCacheRef.current = {
          query,
          searchType,
          fetchedAt: Date.now(),
          results: next,
          page: 0,
          hasMore: nextHasMore,
        };

        setResults(next);
      } catch (err) {
        if (!isStale()) setError(String(err) || "Ошибка поиска");
      }
    };

    const timer = window.setTimeout(() => {
      if (!isStale()) void searchContent();
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, searchType, results, error, searchCacheRef]);

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    const target = pendingScrollRef.current;

    if (!container || target === null || loading || error) return;

    const maxScroll = Math.max(
      0,
      container.scrollHeight - container.clientHeight
    );

    container.scrollTo({
      top: Math.min(target, maxScroll),
      behavior: "instant",
    });

    if (artistStripRef.current) {
      artistStripRef.current.scrollLeft = pendingArtistScrollRef.current;
    }

    pendingScrollRef.current = null;
    pendingArtistScrollRef.current = 0;
  }, [loading, error, results, scrollContainerRef]);

  useEffect(() => {
    const node = gridSentinelRef.current;
    if (!node || loading) return;
    if (searchType !== "album" && searchType !== "artist") return;

    const total = searchType === "album" ? albums.length : artists.length;
    let active = true;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!active || !entries.some((entry) => entry.isIntersecting)) return;
        setVisibleGridCount((count) => Math.min(total, count + SEARCH_GRID_SIZE));
      },
      { rootMargin: "320px 0px" }
    );

    observer.observe(node);

    return () => {
      active = false;
      observer.disconnect();
    };
  }, [searchType, albums.length, artists.length, visibleGridCount, loading, results]);

  const loadMore = useCallback(async () => {
    if (loading || loadingMoreRef.current || !hasMore || !results || !query.trim() || searchType === "top") return;
    const nextPage = pageRef.current + 1;
    if (nextPage > SEARCH_MAX_PAGE) {
      setHasMore(false);
      return;
    }

    const reqId = requestIdRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      let nextResults: SearchResults;
      let addedCount = 0;
      let fetchedCount = 0;

      if (searchType === "track") {
        const data = await invoke<Track[]>("search_tracks", { query, searchType: "track", page: nextPage });
        if (reqId !== requestIdRef.current) return;
        fetchedCount = data.length;
        const { merged, added } = mergeUniqueById(results.tracks, data);
        addedCount = added;
        nextResults = { ...results, tracks: merged };
      } else if (searchType === "artist") {
        const data = await invoke<{ tracks: Track[]; artists: Artist[] }>("search_all", { query, page: nextPage });
        if (reqId !== requestIdRef.current) return;
        const incoming = data.artists || [];
        fetchedCount = incoming.length;
        const { merged, added } = mergeUniqueById(results.artists, incoming);
        addedCount = added;
        nextResults = { ...results, artists: merged };
        if (added > 0) setVisibleGridCount((c) => Math.max(c, merged.length));
      } else {
        const data = await invoke<SearchAlbum[]>("search_albums", { query, page: nextPage });
        if (reqId !== requestIdRef.current) return;
        fetchedCount = data.length;
        const { merged, added } = mergeUniqueById(results.albums, data);
        addedCount = added;
        nextResults = { ...results, albums: merged };
        if (added > 0) setVisibleGridCount((c) => Math.max(c, merged.length));
      }

      const moreAvailable = addedCount > 0 && fetchedCount >= SEARCH_PAGE_MIN_FOR_MORE && nextPage < SEARCH_MAX_PAGE;
      pageRef.current = nextPage;
      setHasMore(moreAvailable);
      setResults(nextResults);
      searchCacheRef.current = {
        query,
        searchType,
        fetchedAt: Date.now(),
        results: nextResults,
        page: nextPage,
        hasMore: moreAvailable,
      };
    } catch (err) {
      if (reqId === requestIdRef.current) {
        console.error(err);
        setHasMore(false);
      }
    } finally {
      if (reqId === requestIdRef.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [loading, hasMore, results, query, searchType, searchCacheRef]);

  useEffect(() => {
    const node = loadMoreSentinelRef.current;
    if (!node || loading || loadingMore || !hasMore || searchType === "top") return;
    let active = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!active || !entries.some((entry) => entry.isIntersecting)) return;
        void loadMore();
      },
      { rootMargin: "320px 0px" }
    );
    observer.observe(node);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [searchType, hasMore, loading, loadingMore, results, loadMore]);

  const filters: { type: SearchType; label: string }[] = [
    { type: "top", label: "Топ" },
    { type: "track", label: "Треки" },
    { type: "artist", label: "Исполнители" },
    { type: "album", label: "Альбомы" },
  ];

  const getArtistCoverUrl = (artist: Artist) => {
    const uri = artist.cover?.uri;
    if (!uri) return undefined;
    return coverUrlOf(uri, 300);
  };

  const getAlbumCoverUrl = (uri?: string) => {
    if (!uri) return undefined;
    return coverUrlOf(uri, 300);
  };

  return (
    <div className="space-y-6 sm:space-y-8 max-w-5xl select-none">
    <div className="nx-search-wrap relative border-b border-white/10 focus-within:border-[#ffcc00] transition-colors pb-2.5 sm:pb-3">
    <Search className="nx-search-ico absolute left-1 top-1/2 -translate-y-1/2 text-white/40 w-5 h-5 sm:w-6 sm:h-6 aspect-square shrink-0" />
    <input
    id="search-view-input"
    type="text"
    autoFocus={!initial?.scrollTop}
    value={query}
    onChange={(e) => onQueryChange(e.target.value)}
    placeholder="Что хотите послушать?"
    className="w-full bg-transparent pl-8 sm:pl-11 pr-8 py-1 text-xl sm:text-3xl font-black text-white placeholder:text-white/25 focus:outline-none tracking-tight"
    />
    {query && (
      <button
      onClick={() => onQueryChange("")}
      className="nx-search-ico absolute right-2 top-1/2 -translate-y-1/2 text-white/40 hover:text-white transition w-4 h-4 sm:w-5 sm:h-5 aspect-square shrink-0 flex items-center justify-center cursor-pointer"
      >
      <X className="w-4 h-4 sm:w-5 sm:h-5 aspect-square shrink-0" />
      </button>
    )}
    </div>

    <div className="nx-tabs flex items-center space-x-5 sm:space-x-8 flex-wrap">
    {filters.map((filter) => (
      <button
      key={filter.type}
      onClick={() => setSearchType(filter.type)}
      className={`relative pb-2 text-xs sm:text-sm font-bold transition-all ${
        searchType === filter.type
        ? "text-[#ffcc00]"
        : "text-white/40 hover:text-white"
      }`}
      >
      <span>{filter.label}</span>
      {searchType === filter.type && (
        <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#ffcc00] shadow-[0_0_12px_rgba(255,204,0,0.8)]" />
      )}
      </button>
    ))}
    </div>

    {loading && (
      <div className="flex items-center justify-center py-20">
      <div className="w-8 h-8 border-3 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />
      </div>
    )}

    {error && (
      <div className="text-center py-10 text-red-400 text-xs sm:text-sm">
      {error}
      </div>
    )}

    {!loading && !query.trim() && (
      <div className="flex flex-col items-center justify-center py-20 text-center">
      <Music2 className="text-white/20 mb-3 stroke-[1.5] w-10 h-10 sm:w-11 sm:h-11 aspect-square shrink-0" />
      <h2 className="text-lg sm:text-2xl font-bold text-white tracking-tight">Поиск треков, артистов и альбомов</h2>
      <p className="text-xs text-white/40 mt-1">Введите название песни, имя исполнителя или альбом выше</p>
      </div>
    )}

    {!loading && query.trim() && searchType === "top" && (
      <div className="space-y-6 sm:space-y-8">
      {artists.length > 0 && (
        <div>
        <h2 className="text-base sm:text-lg font-bold text-white mb-3">Исполнители</h2>
        <div ref={artistStripRef} className="flex gap-4 overflow-x-auto pb-3">
        {artists.slice(0, visibleGridCount).map((artist) => {
          const coverUrl = getArtistCoverUrl(artist);
          return (
            <div
            key={artist.id}
            className="flex flex-col items-center cursor-pointer group flex-shrink-0"
            onClick={() => onArtistClick && onArtistClick(artist.id)}
            >
            {coverUrl ? (
              <img
              src={coverUrl}
              alt={artist.name}
              className="w-20 h-20 sm:w-24 sm:h-24 aspect-square rounded-full object-cover shadow-xl border border-white/10 group-hover:scale-105 transition-transform shrink-0"
              />
            ) : (
              <div className="w-20 h-20 sm:w-24 sm:h-24 aspect-square rounded-full bg-white/[0.06] flex items-center justify-center shadow-xl border border-white/10 group-hover:scale-105 transition-transform shrink-0">
              <Music2 className="w-7 h-7 sm:w-8 sm:h-8 aspect-square shrink-0 text-white/40" />
              </div>
            )}
            <p className="mt-2 text-xs text-white font-semibold text-center max-w-[80px] sm:max-w-[96px] truncate">
            {artist.name}
            </p>
            </div>
          );
        })}
        </div>
        </div>
      )}

      {tracks.length > 0 && (
        <div>
        <h2 className="text-base sm:text-lg font-bold text-white mb-3">Треки</h2>
        <TrackList tracks={tracks.slice(0, 15)} onPlayTrack={onPlayTrack} />
        </div>
      )}

      {!error && artists.length === 0 && tracks.length === 0 && (
        <div className="text-center py-16 text-white/30 text-xs sm:text-sm">
        Ничего не найдено
        </div>
      )}
      </div>
    )}

    {!loading && query.trim() && searchType === "track" && (
      tracks.length > 0 ? (
        <>
        <TrackList
          tracks={tracks}
          onPlayTrack={onPlayTrack}
          initialVisibleCount={visibleTrackCountRef.current}
          onVisibleCountChange={handleVisibleTrackCount}
        />
        {hasMore && (
          <div ref={loadMoreSentinelRef} className="flex items-center justify-center py-6">
            {loadingMore && <div className="w-6 h-6 border-2 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />}
          </div>
        )}
        </>
      ) : !error ? (
        <div className="text-center py-16 text-white/30 text-xs sm:text-sm">
        Треки не найдены
        </div>
      ) : null
    )}

    {!loading && query.trim() && searchType === "artist" && (
      artists.length > 0 ? (
      <>
      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 sm:gap-5">
      {artists.slice(0, visibleGridCount).map((artist) => {
        const coverUrl = getArtistCoverUrl(artist);
        return (
          <div
          key={artist.id}
          className="flex flex-col items-center cursor-pointer group text-center"
          onClick={() => onArtistClick && onArtistClick(artist.id)}
          >
          <div className="w-20 h-20 sm:w-24 sm:h-24 md:w-28 md:h-28 aspect-square rounded-full overflow-hidden shadow-xl border border-white/10 group-hover:scale-105 transition-transform shrink-0">
          {coverUrl ? (
            <img
            src={coverUrl}
            alt={artist.name}
            className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full bg-white/[0.06] flex items-center justify-center">
            <Music2 className="w-8 h-8 sm:w-10 sm:h-10 aspect-square shrink-0 text-white/40" />
            </div>
          )}
          </div>
          <p className="mt-2 text-xs sm:text-sm text-white font-semibold w-full truncate px-1">
          {artist.name}
          </p>
          </div>
        );
      })}
      </div>
      {visibleGridCount < artists.length && <div ref={gridSentinelRef} className="h-8" />}
      {visibleGridCount >= artists.length && hasMore && (
        <div ref={loadMoreSentinelRef} className="flex items-center justify-center py-6">
          {loadingMore && <div className="w-6 h-6 border-2 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />}
        </div>
      )}
      </>
      ) : !error ? (
        <div className="text-center py-16 text-white/30 text-xs sm:text-sm">
        Исполнители не найдены
        </div>
      ) : null
    )}

    {!loading && query.trim() && searchType === "album" && (
      <div>
      {albums.length > 0 ? (
        <>
        <div className="nx-grid grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 sm:gap-4.5">
        {albums.slice(0, visibleGridCount).map((album) => {
          const coverUrl = getAlbumCoverUrl(album.coverUri);
          return (
            <div
            key={album.id}
            onClick={() => onAlbumClick && onAlbumClick(album.id)}
            className="p-2.5 sm:p-3 hover:bg-white/[0.04] rounded-2xl transition cursor-pointer group max-w-[13rem] w-full"
            >
            {coverUrl ? (
              <img
              src={coverUrl}
              alt={album.title}
              className="w-full aspect-square rounded-xl object-cover mb-2 sm:mb-2.5 group-hover:scale-105 transition-transform shadow-lg shrink-0"
              />
            ) : (
              <div className="w-full aspect-square rounded-xl bg-white/[0.05] flex items-center justify-center mb-2 sm:mb-2.5 shrink-0">
              <Disc3 className="w-8 h-8 sm:w-9 sm:h-9 aspect-square shrink-0 text-white/40" />
              </div>
            )}
            <h3 className="text-xs sm:text-sm text-white font-semibold truncate group-hover:text-[#ffcc00] transition">
            {album.title}
            </h3>
            <p className="text-[10px] sm:text-xs text-white/40 truncate mt-0.5">
            <ArtistLinks artists={album.artists} onArtistClick={onArtistClick} />
            </p>
            </div>
          );
        })}
        </div>
        {visibleGridCount < albums.length && <div ref={gridSentinelRef} className="h-8" />}
        {visibleGridCount >= albums.length && hasMore && (
          <div ref={loadMoreSentinelRef} className="flex items-center justify-center py-6">
            {loadingMore && <div className="w-6 h-6 border-2 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />}
          </div>
        )}
        </>
      ) : (
        <div className="text-center py-16 text-white/30 text-xs sm:text-sm">
        Альбомы не найдены
        </div>
      )}
      </div>
    )}
    </div>
  );
}
