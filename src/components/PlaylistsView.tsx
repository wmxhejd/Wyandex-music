import {
  useState, useEffect, useLayoutEffect, useRef,
  useImperativeHandle, useCallback, type Ref, type RefObject,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { ListMusic, ArrowLeft } from "lucide-react";
import TrackList from "./TrackList";
import { Playlist, Track } from "../types";
import { getCoverUrl as coverUrlOf } from "../utils/coverUrl";

export interface PlaylistsNavigationState {
  playlistKind: number | null;
  visiblePlaylists: number;
  visibleTrackCount: number;
  gridScrollTop: number;
  scrollTop: number;
}

export interface PlaylistsNavigationHandle {
  capture: () => PlaylistsNavigationState;
}

export interface PlaylistCacheEntry {
  kind: number;
  fetchedAt: number;
  tracks: Track[];
}

const PLAYLIST_CACHE_TTL_MS = 60_000;
const PLAYLIST_CACHE_TRACK_LIMIT = 300;
const PLAYLIST_TRACKS_CACHE_MAX = 12;

let playlistsListCache: { playlists: Playlist[]; fetchedAt: number } | null = null;
const playlistTracksCache = new Map<number, PlaylistCacheEntry>();
let playlistsCacheGeneration = 0;
let playlistsListInflight: Promise<void> | null = null;

export function clearPlaylistsCache(): void {
  playlistsCacheGeneration += 1;
  playlistsListCache = null;
  playlistsListInflight = null;
  playlistTracksCache.clear();
}

export function preloadPlaylistsCache(): Promise<void> {
  if (isPlaylistsListFresh()) return Promise.resolve();
  if (playlistsListInflight) return playlistsListInflight;
  const generation = playlistsCacheGeneration;
  const req = invoke<Playlist[]>("get_playlists")
    .then((data) => {
      if (generation !== playlistsCacheGeneration || !Array.isArray(data)) return;
      playlistsListCache = { playlists: data, fetchedAt: Date.now() };
    })
    .catch(() => {})
    .finally(() => {
      if (playlistsListInflight === req) playlistsListInflight = null;
    });
  playlistsListInflight = req;
  return req;
}

function isPlaylistsListFresh(): boolean {
  if (!playlistsListCache) return false;
  const age = Date.now() - playlistsListCache.fetchedAt;
  return age >= 0 && age < PLAYLIST_CACHE_TTL_MS;
}

function setPlaylistTracksCache(kind: number, tracks: Track[]): void {
  if (tracks.length > PLAYLIST_CACHE_TRACK_LIMIT) {
    playlistTracksCache.delete(kind);
    return;
  }
  if (playlistTracksCache.has(kind)) {
    playlistTracksCache.delete(kind);
  } else if (playlistTracksCache.size >= PLAYLIST_TRACKS_CACHE_MAX) {
    const oldest = playlistTracksCache.keys().next().value;
    if (oldest !== undefined) playlistTracksCache.delete(oldest);
  }
  playlistTracksCache.set(kind, { kind, fetchedAt: Date.now(), tracks });
}

function readPlaylistCache(entry: PlaylistCacheEntry | null, kind: number) {
  if (!entry || entry.kind !== kind) return null;
  const age = Date.now() - entry.fetchedAt;
  if (age < 0 || age >= PLAYLIST_CACHE_TTL_MS) return null;
  if (entry.tracks.length > PLAYLIST_CACHE_TRACK_LIMIT) return null;
  return entry.tracks;
}

interface PlaylistsViewProps {
  navigationRef: Ref<PlaylistsNavigationHandle>;
  initialNavigation?: PlaylistsNavigationState;
  scrollContainerRef: RefObject<HTMLElement | null>;
  playlistCacheRef: RefObject<PlaylistCacheEntry | null>;
  onPlayTrack: (track: Track, tracks?: Track[], sourceTitle?: string, playlistKind?: number) => void;
}

export default function PlaylistsView({
  onPlayTrack, navigationRef, initialNavigation,
  scrollContainerRef, playlistCacheRef,
}: PlaylistsViewProps) {
  const [initial] = useState(() => initialNavigation);
  const [playlists, setPlaylists] = useState<Playlist[]>(() => playlistsListCache?.playlists ?? []);
  const [loading, setLoading] = useState(() => !playlistsListCache);
  const [selectedKind, setSelectedKind] = useState<number | null>(
    () => initial?.playlistKind ?? null
  );
  const selectedPlaylist = selectedKind === null
    ? null
    : playlists.find((p) => p.kind === selectedKind) ?? null;
  const [playlistTracks, setPlaylistTracks] = useState<Track[]>(() =>
    initial?.playlistKind != null
      ? (playlistTracksCache.get(initial.playlistKind)?.tracks ?? [])
      : []
  );
  const [loadingTracks, setLoadingTracks] = useState(
    () => initial?.playlistKind != null && !playlistTracksCache.has(initial.playlistKind)
  );
  const [error, setError] = useState("");
  const [visiblePlaylists, setVisiblePlaylists] = useState(
    () => Math.max(24, initial?.visiblePlaylists ?? 24)
  );
  const gridSentinelRef = useRef<HTMLDivElement | null>(null);
  const gridScrollRef = useRef(initial?.gridScrollTop ?? 0);
  const pendingScrollRef = useRef<number | null>(initial?.scrollTop ?? 0);
  const visibleTrackCountRef = useRef(initial?.visibleTrackCount ?? 25);
  const activeKindRef = useRef<number | null>(selectedKind);

  const handleVisibleTrackCount = useCallback((count: number) => {
    visibleTrackCountRef.current = count;
  }, []);

  useImperativeHandle(navigationRef, () => ({
    capture: () => {
      const scrollTop = Math.max(
        0, pendingScrollRef.current ?? scrollContainerRef.current?.scrollTop ?? 0
      );
      return {
        playlistKind: selectedKind,
        visiblePlaylists,
        visibleTrackCount: visibleTrackCountRef.current,
        gridScrollTop: selectedKind === null ? scrollTop : gridScrollRef.current,
        scrollTop,
      };
    },
  }), [selectedKind, visiblePlaylists, scrollContainerRef]);

  useLayoutEffect(() => {
    activeKindRef.current = selectedKind;
    return () => {
      activeKindRef.current = null;
    };
  }, [selectedKind]);

  useEffect(() => {
    if (isPlaylistsListFresh() && playlistsListCache) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const generation = playlistsCacheGeneration;
    if (!playlistsListCache) {
      setLoading(true);
    }
    queueMicrotask(async () => {
      if (cancelled) return;
      try {
        const data = await invoke<Playlist[]>("get_playlists");
        if (cancelled || generation !== playlistsCacheGeneration) return;
        if (!Array.isArray(data)) throw new Error("Некорректный список плейлистов");
        playlistsListCache = { playlists: data, fetchedAt: Date.now() };
        setPlaylists(data);
        if (initial?.playlistKind != null &&
            !data.some((p) => p.kind === initial.playlistKind)) {
          pendingScrollRef.current = gridScrollRef.current;
          visibleTrackCountRef.current = 25;
          setSelectedKind(null);
          setLoadingTracks(false);
        }
      } catch (err) {
        if (cancelled || generation !== playlistsCacheGeneration) return;
        if (!playlistsListCache) {
          setError(String(err));
          setSelectedKind(null);
          setLoadingTracks(false);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [initial]);

  useEffect(() => {
    if (loading || !selectedPlaylist) return;
    const kind = selectedPlaylist.kind;
    let cancelled = false;
    const generation = playlistsCacheGeneration;
    const stale = () => cancelled || activeKindRef.current !== kind || generation !== playlistsCacheGeneration;
    queueMicrotask(async () => {
      if (stale()) return;
      const mapEntry = playlistTracksCache.get(kind) ?? null;
      const fallbackEntry = playlistCacheRef.current?.kind === kind ? playlistCacheRef.current : null;
      const cachedEntry = mapEntry ?? fallbackEntry;
      if (cachedEntry) {
        setPlaylistTracks(cachedEntry.tracks);
        setLoadingTracks(false);
        const fresh = readPlaylistCache(cachedEntry, kind);
        if (fresh && fresh.length === selectedPlaylist.trackCount) {
          return;
        }
      }
      try {
        const tracks = await invoke<Track[]>("get_playlist_tracks", { kind });
        if (stale()) return;
        if (!Array.isArray(tracks)) throw new Error("Некорректный список треков");
        setPlaylistTracks(tracks);
        setPlaylistTracksCache(kind, tracks);
        playlistCacheRef.current = tracks.length <= PLAYLIST_CACHE_TRACK_LIMIT
          ? { kind, fetchedAt: Date.now(), tracks }
          : null;
      } catch (err) {
        if (stale()) return;
        if (!cachedEntry) {
          setError(String(err));
          setPlaylistTracks([]);
        }
      } finally {
        if (!stale()) setLoadingTracks(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loading, selectedPlaylist, playlistCacheRef]);

  useLayoutEffect(() => {
    const target = pendingScrollRef.current;
    const container = scrollContainerRef.current;
    if (target === null || !container || loading || loadingTracks) return;
    pendingScrollRef.current = null;
    container.scrollTo({
      top: Math.min(Math.max(0, target), Math.max(0, container.scrollHeight - container.clientHeight)),
      behavior: "instant",
    });
  }, [loading, loadingTracks, selectedKind, playlistTracks, playlists, scrollContainerRef]);

  useEffect(() => {
    const node = gridSentinelRef.current;
    if (!node || selectedKind !== null || loading) return;
    let cancelled = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!cancelled && entries.some((e) => e.isIntersecting)) {
          setVisiblePlaylists((c) => Math.min(playlists.length, c + 24));
        }
      },
      { rootMargin: "320px 0px" }
    );
    observer.observe(node);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [playlists.length, visiblePlaylists, selectedKind, loading]);

  const loadPlaylistTracks = (playlist: Playlist) => {
    gridScrollRef.current = Math.max(0, scrollContainerRef.current?.scrollTop ?? 0);
    pendingScrollRef.current = 0;
    visibleTrackCountRef.current = 25;
    setError("");
    const cached =
      playlistTracksCache.get(playlist.kind) ??
      (playlistCacheRef.current?.kind === playlist.kind ? playlistCacheRef.current : null);
    if (cached) {
      setPlaylistTracks(cached.tracks);
      setLoadingTracks(false);
    } else {
      setPlaylistTracks([]);
      setLoadingTracks(true);
    }
    setSelectedKind(playlist.kind);
  };

  const handleBackToPlaylists = () => {
    activeKindRef.current = null;
    pendingScrollRef.current = gridScrollRef.current;
    visibleTrackCountRef.current = 25;
    setError("");
    setLoadingTracks(false);
    setSelectedKind(null);
    setPlaylistTracks([]);
  };

  const getCoverUrl = (playlist: Playlist) => {
    const coverUri = playlist.cover?.uri
    || playlist.cover?.itemsUri?.[0]
    || playlist.ogImage;

    if (!coverUri) return undefined;

    return coverUrlOf(coverUri, 300);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
      <div className="w-10 h-10 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (selectedPlaylist) {
    if (loadingTracks) {
      return (
        <div className="flex items-center justify-center py-32">
        <div className="text-center">
        <div className="w-10 h-10 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin mx-auto mb-4" />
        <p className="text-white/50 text-xs sm:text-sm">Загрузка треков...</p>
        </div>
        </div>
      );
    }

    return (
      <div className="space-y-6 select-none max-w-5xl">
      <button
      onClick={handleBackToPlaylists}
      className="flex items-center space-x-2 text-white/50 hover:text-white transition-colors mb-2"
      >
      <ArrowLeft className="w-4 h-4 aspect-square shrink-0" />
      <span className="text-xs sm:text-sm font-medium">Назад к плейлистам</span>
      </button>

      <div className="nx-hero">
      <h1 className="text-2xl sm:text-4xl font-black text-white tracking-tight">{selectedPlaylist.title}</h1>
      <p className="text-xs sm:text-sm text-white/40 mt-0.5 sm:mt-1">
      {playlistTracks.length} треков
      </p>
      {error && <p className="text-xs sm:text-sm text-red-400 mt-2 break-words">{error}</p>}
      </div>

      <TrackList
      tracks={playlistTracks}
      initialVisibleCount={visibleTrackCountRef.current}
      onVisibleCountChange={handleVisibleTrackCount}
      onPlayTrack={(track, tracks) => onPlayTrack(track, tracks, selectedPlaylist.title, selectedPlaylist.kind)}
      />
      </div>
    );
  }

  return (
    <div className="space-y-6 sm:space-y-8 select-none max-w-5xl">
    <div>
    <h1 className="text-2xl sm:text-4xl font-black text-white tracking-tight">Плейлисты</h1>
    <p className="text-xs sm:text-sm text-white/40 mt-0.5 sm:mt-1">{playlists.length} плейлистов</p>
    {error && <p className="text-xs sm:text-sm text-red-400 mt-2 break-words">{error}</p>}
    </div>

    <div className="nx-grid grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 sm:gap-4.5">
    {playlists.slice(0, visiblePlaylists).map((playlist) => {
      const coverUrl = getCoverUrl(playlist);

      return (
        <div
        key={playlist.kind}
        onClick={() => loadPlaylistTracks(playlist)}
        className="p-2.5 sm:p-3 hover:bg-white/[0.04] rounded-2xl transition cursor-pointer group max-w-[13rem] w-full"
        >
        {coverUrl ? (
          <img
          src={coverUrl}
          alt={playlist.title}
          className="w-full aspect-square rounded-xl mb-2 sm:mb-2.5 object-cover shadow-lg group-hover:scale-105 transition-transform shrink-0"
          />
        ) : (
          <div className="aspect-square bg-white/[0.05] rounded-xl mb-2 sm:mb-2.5 flex items-center justify-center shrink-0">
          <ListMusic className="w-8 h-8 sm:w-10 sm:h-10 aspect-square text-white/30 shrink-0" />
          </div>
        )}
        <h3 className="font-semibold text-xs sm:text-sm text-white truncate group-hover:text-[#ffcc00] transition-colors">
        {playlist.title}
        </h3>
        <p className="text-[10px] sm:text-xs text-white/40 mt-0.5">
        {playlist.trackCount} треков
        </p>
        </div>
      );
    })}
    </div>
    {visiblePlaylists < playlists.length && <div ref={gridSentinelRef} className="h-8" />}
    </div>
  );
}
