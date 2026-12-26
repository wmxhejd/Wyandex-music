import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  useLayoutEffect,
  useImperativeHandle,
  type Ref,
  type RefObject,
} from "react";
import { Heart } from "lucide-react";
import { Track } from "../types";
import TrackList from "./TrackList";
import TrackSearchField from "./TrackSearchField";
import { filterTracks } from "../utils/trackSearch";
import { useLikes } from "../context/LikesContext";
import {
  LIKED_PAGE_SIZE,
  LIKED_MAX_BATCH_SIZE,
  type createLikedTrackPages,
} from "../utils/likedTrackPages";

export interface LikedNavigationState {
  query: string;
  visibleCount: number;
  scrollTop: number;
}

export interface LikedNavigationHandle {
  capture: () => LikedNavigationState;
}

type LikedPages = ReturnType<typeof createLikedTrackPages>;

let lastLikedSnapshot: { tracks: Track[]; complete: boolean } | null = null;

export function clearLikedSnapshot(): void {
  lastLikedSnapshot = null;
}

interface LikedTracksViewProps {
  createPlaybackGuard: () => () => boolean;
  navigationRef?: Ref<LikedNavigationHandle>;
  initialNavigation?: LikedNavigationState;
  scrollContainerRef: RefObject<HTMLElement | null>;
  onPlayTrack: (track: Track, tracks?: Track[]) => void;
}

function mergeLikedSessionTracks(
  previous: Track[],
  tracks: Track[],
  likedIds: Set<string>
): Track[] {
  if (previous.length === 0) {
    const initial = tracks.filter((track) => likedIds.has(String(track.id)));
    return initial.length === 0 ? previous : initial;
  }

  const known = new Set(previous.map((track) => String(track.id)));
  const additions: Track[] = [];

  for (const track of tracks) {
    const id = String(track.id);

    if (likedIds.has(id) && !known.has(id)) {
      additions.push(track);
      known.add(id);
    }
  }

  return additions.length === 0 ? previous : [...previous, ...additions];
}

export default function LikedTracksView({
  createPlaybackGuard,
  onPlayTrack,
  navigationRef,
  initialNavigation,
  scrollContainerRef,
}: LikedTracksViewProps) {
  const {
    likedIds,
    likedTracksCache,
    likedPagesStore,
    likedTracksRevision,
  } = useLikes();

  const [initialData] = useState(() => {
    const cached = likedTracksCache.read();

    if (cached !== null) {
      return { tracks: cached, complete: true };
    }

    const snapshot = likedPagesStore.read()?.read();

    if (!snapshot) return lastLikedSnapshot;

    const required = initialNavigation?.visibleCount ?? LIKED_PAGE_SIZE;

    if (
      !snapshot.complete &&
      (
        snapshot.consumed < required ||
        Boolean(initialNavigation?.query.trim()) ||
        snapshot.tracks.length === 0
      )
    ) {
      return snapshot.tracks.length > 0
        ? { tracks: snapshot.tracks, complete: snapshot.complete }
        : lastLikedSnapshot;
    }

    lastLikedSnapshot = {
      tracks: snapshot.tracks,
      complete: snapshot.complete,
    };
    return lastLikedSnapshot;
  });

  const [tracks, setTracks] = useState<Track[] | null>(
    initialData?.tracks ?? null
  );
  const [sessionTracks, setSessionTracks] = useState<Track[]>(() =>
    mergeLikedSessionTracks([], initialData?.tracks ?? [], likedIds)
  );

  const [complete, setComplete] = useState(initialData?.complete ?? false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [retryRevision, setRetryRevision] = useState(0);

  const pagesRef = useRef<LikedPages | null>(null);
  const openingRef = useRef<Promise<LikedPages> | null>(null);
  const requestRef = useRef(0);
  const playbackRequestRef = useRef(0);
  const aliveRef = useRef(false);
  const busyRef = useRef(false);
  const completeRef = useRef(initialData?.complete ?? false);
  const previousRevisionRef = useRef(likedTracksRevision);
  const tracksRef = useRef<Track[] | null>(initialData?.tracks ?? null);
  const likedIdsRef = useRef(likedIds);
  const sessionRef = useRef(sessionTracks);
  const loading = tracks === null;
  const [error, setError] = useState("");
  const [query, setQuery] = useState(() => initialNavigation?.query ?? "");
  const initialNavigationRef = useRef(initialNavigation);
  const visibleCountRef = useRef(initialNavigation?.visibleCount ?? 25);
  const pendingScrollRef = useRef<number | null>(
    initialNavigation?.scrollTop ?? 0
  );

  const handleVisibleCountChange = useCallback((count: number) => {
    visibleCountRef.current = count;
  }, []);

  const handleQueryChange = useCallback((value: string) => {
    if (value === query) return;
    pendingScrollRef.current = null;
    initialNavigationRef.current = undefined;
    visibleCountRef.current = LIKED_PAGE_SIZE;
    playbackRequestRef.current += 1;
    setQuery(value);
  }, [query]);

  useImperativeHandle(navigationRef, () => ({
    capture: () => ({
      query,
      visibleCount: visibleCountRef.current,
      scrollTop: Math.max(
        0,
        pendingScrollRef.current ?? scrollContainerRef.current?.scrollTop ?? 0
      ),
    }),
  }), [query, scrollContainerRef]);
  const filtering = query.trim().length > 0;

  useLayoutEffect(() => {
    aliveRef.current = true;

    return () => {
      aliveRef.current = false;
      requestRef.current += 1;
      playbackRequestRef.current += 1;
      busyRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    likedIdsRef.current = likedIds;
  }, [likedIds]);

  const openPages = useCallback((): Promise<LikedPages> => {
    if (pagesRef.current) return Promise.resolve(pagesRef.current);
    if (openingRef.current) return openingRef.current;

    const request = likedPagesStore.open()
      .then((pages) => {
        if (aliveRef.current && openingRef.current === request) {
          pagesRef.current = pages;
        }
        return pages;
      })
      .finally(() => {
        if (openingRef.current === request) {
          openingRef.current = null;
        }
      });

    openingRef.current = request;
    return request;
  }, [likedPagesStore]);

  const publish = useCallback((result: Track[], done: boolean) => {
    lastLikedSnapshot = { tracks: result, complete: done };
    tracksRef.current = result;
    completeRef.current = done;
    setTracks(result);
    setComplete(done);
  }, []);

  const loadPage = useCallback(async (
    mode: "initial" | "next" | "all"
  ) => {
    const request = ++requestRef.current;
    const isCurrent = () =>
      aliveRef.current && requestRef.current === request;

    busyRef.current = true;
    if (mode !== "initial" || tracksRef.current === null) {
      setLoadingMore(true);
    }
    setError("");

    try {
      if (completeRef.current && tracksRef.current !== null) {
        return;
      }

      const cached = likedTracksCache.read();

      if (cached !== null) {
        if (isCurrent()) publish(cached, true);
        return;
      }

      const pages = await openPages();
      if (!isCurrent()) return;

      let result = pages.read();

      if (mode === "all") {
        while (!result.complete) {
          result = await pages.ensure(
            result.consumed + LIKED_MAX_BATCH_SIZE
          );

          if (!isCurrent()) return;
        }
      } else {
        const required = mode === "next"
          ? result.consumed + LIKED_PAGE_SIZE
          : Math.max(
              LIKED_PAGE_SIZE,
              visibleCountRef.current,
              initialNavigationRef.current?.visibleCount ?? 0
            );

        if (result.consumed < required) {
          if (mode === "next" || tracksRef.current === null) setLoadingMore(true);
          result = await pages.ensure(required);
          if (!isCurrent()) return;
        }

        while (!result.complete && result.tracks.length === 0) {
          result = await pages.next();
          if (!isCurrent()) return;
        }
      }

      if (isCurrent()) {
        publish(result.tracks, result.complete);
      }
    } catch {
      if (!isCurrent()) return;

      setError("Не удалось загрузить любимые треки");

      if (tracksRef.current === null) {
        setTracks([]);
      }
    } finally {
      if (isCurrent()) {
        busyRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [likedTracksCache, openPages, publish]);

  useLayoutEffect(() => {
    if (previousRevisionRef.current === likedTracksRevision) return;

    previousRevisionRef.current = likedTracksRevision;
    requestRef.current += 1;
    playbackRequestRef.current += 1;
    pagesRef.current = null;
    openingRef.current = null;
    busyRef.current = false;

    const known = new Set(
      sessionRef.current.map((track) => String(track.id))
    );

    const alreadyComplete =
      completeRef.current &&
      tracksRef.current !== null &&
      Array.from(likedIdsRef.current).every((id) => known.has(id));

    completeRef.current = alreadyComplete;
    setComplete(alreadyComplete);
    setLoadingMore(false);
  }, [likedTracksRevision]);

  useEffect(() => {
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled || !aliveRef.current) return;

      void loadPage(filtering ? "all" : "initial");
    });

    return () => {
      cancelled = true;
      requestRef.current += 1;
      busyRef.current = false;
    };
  }, [filtering, likedTracksRevision, loadPage, retryRevision]);

  const handleLoadMore = useCallback(() => {
    if (
      !aliveRef.current ||
      busyRef.current ||
      completeRef.current ||
      filtering
    ) {
      return;
    }

    void loadPage("next");
  }, [filtering, loadPage]);

  const handleRetry = useCallback(() => {
    setError("");
    setRetryRevision((value) => value + 1);
  }, []);

  const likedTracks = useMemo(
    () => mergeLikedSessionTracks(sessionTracks, tracks ?? [], likedIds),
    [sessionTracks, tracks, likedIds]
  );

  useLayoutEffect(() => {
    sessionRef.current = likedTracks;

    if (sessionTracks !== likedTracks) {
      setSessionTracks(likedTracks);
    }
  }, [likedTracks, sessionTracks]);

  const visibleTracks = useMemo(
    () => filterTracks(likedTracks, query),
    [likedTracks, query]
  );

  const handlePlayTrack = useCallback((track: Track, list?: Track[]) => {
    const selection = ++playbackRequestRef.current;
    const playbackAllowed = createPlaybackGuard();

    if (completeRef.current && list?.length) {
      onPlayTrack(track, list);
      return;
    }

    const selectedQuery = query;
    const request = ++requestRef.current;

    const isCurrent = () =>
      aliveRef.current &&
      playbackRequestRef.current === selection &&
      requestRef.current === request;

    busyRef.current = true;
    setLoadingMore(true);
    setError("");

    void (async () => {
      try {
        const pages = await openPages();

        if (!isCurrent()) return;

        let result = pages.read();

        while (!result.complete) {
          if (!playbackAllowed()) return;

          result = await pages.ensure(
            result.consumed + LIKED_MAX_BATCH_SIZE
          );

          if (!isCurrent()) return;
        }

        publish(result.tracks, true);

        if (!playbackAllowed()) return;

        const fullSession = mergeLikedSessionTracks(
          sessionRef.current,
          result.tracks,
          likedIdsRef.current
        );

        const queue = filterTracks(fullSession, selectedQuery);

        if (
          queue.some((candidate) => String(candidate.id) === String(track.id))
        ) {
          onPlayTrack(track, queue);
        }
      } catch {
        if (isCurrent() && playbackAllowed()) {
          setError("Не удалось загрузить очередь любимых треков");
        }
      } finally {
        if (requestRef.current === request && aliveRef.current) {
          busyRef.current = false;
          setLoadingMore(false);
        }
      }
    })();
  }, [createPlaybackGuard, onPlayTrack, openPages, publish, query]);

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    const target = pendingScrollRef.current;

    if (!container || target === null || loading || error) return;
    if (filtering && !complete) return;
    if (target > 0 && (tracks?.length ?? 0) > 0 && likedIds.size === 0) return;

    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);

    container.scrollTo({
      top: Math.min(target, maxScroll),
      behavior: "instant",
    });

    pendingScrollRef.current = null;
  }, [loading, error, tracks?.length, likedIds.size, visibleTracks.length, scrollContainerRef, filtering, complete]);

  if (loading || (filtering && !complete && !error && initialNavigationRef.current?.query)) {
    return (
      <div className="flex items-center justify-center py-32">
      <div className="w-10 h-10 border-4 border-rose-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6 sm:space-y-8 max-w-5xl select-none">
    <div className="nx-hero flex items-center space-x-4 sm:space-x-6">
    <div className="w-12 h-12 sm:w-16 sm:h-16 aspect-square rounded-2xl sm:rounded-3xl bg-gradient-to-tr from-rose-600 to-red-500 flex items-center justify-center shadow-[0_0_35px_rgba(244,63,94,0.45)] shrink-0">
    <Heart className="w-6 h-6 sm:w-8 sm:h-8 aspect-square text-white fill-white shrink-0" />
    </div>
    <div>
    <h1 className="text-2xl sm:text-4xl font-black text-white tracking-tight [text-shadow:_0_4px_20px_rgba(0,0,0,0.8)]">
    Любимые треки
    </h1>
    <p className="text-xs sm:text-sm text-white/50 mt-0.5 sm:mt-1 font-medium">{likedIds.size} треков</p>
    </div>
    </div>

    {likedTracks.length > 0 && (
      <TrackSearchField
      value={query}
      onChange={handleQueryChange}
      resultCount={complete ? visibleTracks.length : undefined}
      totalCount={complete ? likedTracks.length : undefined}
      />
    )}

    {error && (
      <p className="text-xs sm:text-sm text-red-400 break-words">
        {error}{" "}
        <button className="underline cursor-pointer" onClick={handleRetry}>
          Повторить
        </button>
      </p>
    )}

    {filtering && !complete && !error ? (
      <div className="flex items-center justify-center py-16">
        <div className="w-6 h-6 border-2 border-rose-500 border-t-transparent rounded-full animate-spin" />
      </div>
    ) : likedTracks.length === 0 && error ? null : likedTracks.length === 0 ? (
      <div className="text-center py-16 sm:py-24 text-white/30 text-xs sm:text-sm">
        Здесь пока пусто. Поставьте лайк любому треку.
      </div>
    ) : visibleTracks.length === 0 ? (
      <div className="text-center py-16 sm:py-24 text-white/30 text-xs sm:text-sm">
        Ничего не найдено по запросу «{query}».
      </div>
    ) : (
      <TrackList
        tracks={visibleTracks}
        onPlayTrack={handlePlayTrack}
        hasMore={!complete && !filtering && !error}
        loadingMore={loadingMore}
        onLoadMore={handleLoadMore}
        showEmptyHearts
        query={query}
        initialVisibleCount={initialNavigationRef.current?.visibleCount}
        onVisibleCountChange={handleVisibleCountChange}
      />
    )}
    </div>
  );
}
