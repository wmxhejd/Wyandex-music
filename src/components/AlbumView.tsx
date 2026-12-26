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
import { ArrowLeft, Disc3, Play } from "lucide-react";
import TrackList from "./TrackList";
import { Track, Artist } from "../types";
import { getCoverUrl } from "../utils/coverUrl";

interface AlbumDetails {
  id: number;
  title: string;
  year?: number;
  coverUri?: string;
  artists: Artist[];
  tracks: Track[];
}

export interface AlbumNavigationState {
  albumId: number;
  visibleCount: number;
  scrollTop: number;
}

export interface AlbumNavigationHandle {
  capture: () => AlbumNavigationState;
}

export interface AlbumCacheEntry {
  albumId: number;
  fetchedAt: number;
  album: AlbumDetails;
}

const ALBUM_CACHE_TTL_MS = 120_000;
const ALBUM_CACHE_TRACK_LIMIT = 300;

function readAlbumCache(
  cache: AlbumCacheEntry | null,
  albumId: number
): AlbumDetails | null {
  if (!cache || cache.albumId !== albumId) return null;

  const age = Date.now() - cache.fetchedAt;

  return age >= 0 &&
    age < ALBUM_CACHE_TTL_MS &&
    cache.album.tracks.length <= ALBUM_CACHE_TRACK_LIMIT
    ? cache.album
    : null;
}

interface AlbumViewProps {
  navigationRef?: Ref<AlbumNavigationHandle>;
  initialNavigation?: AlbumNavigationState;
  scrollContainerRef: RefObject<HTMLElement | null>;
  albumCacheRef: RefObject<AlbumCacheEntry | null>;
  albumId: number;
  onBack: () => void;
  onPlayTrack: (track: Track, tracks?: Track[]) => void;
  onArtistClick?: (artistId: number) => void;
}

export default function AlbumView({
  albumId,
  onBack,
  onPlayTrack,
  onArtistClick,
  navigationRef,
  initialNavigation,
  scrollContainerRef,
  albumCacheRef,
}: AlbumViewProps) {
  const [initial] = useState(() =>
    initialNavigation?.albumId === albumId ? initialNavigation : undefined
  );

  const [album, setAlbum] = useState<AlbumDetails | null>(() =>
    readAlbumCache(albumCacheRef.current, albumId)
  );

  const [error, setError] = useState("");
  const loading = !album && !error;

  const visibleCountRef = useRef(initial?.visibleCount ?? 25);
  const pendingScrollRef = useRef<number | null>(initial?.scrollTop ?? 0);

  const handleVisibleCountChange = useCallback((count: number) => {
    visibleCountRef.current = count;
  }, []);

  useImperativeHandle(navigationRef, () => ({
    capture: () => ({
      albumId,
      visibleCount: visibleCountRef.current,
      scrollTop: Math.max(
        0,
        pendingScrollRef.current ?? scrollContainerRef.current?.scrollTop ?? 0
      ),
    }),
  }), [albumId, scrollContainerRef]);

  useEffect(() => {
    if (album) return;

    let cancelled = false;

    const loadAlbum = async () => {
      try {
        const data = await invoke<AlbumDetails>("get_album_with_tracks", { albumId });

        if (cancelled) return;

        if (!data || !Array.isArray(data.tracks)) {
          throw new Error("Не удалось получить треки альбома");
        }

        if (data.tracks.length <= ALBUM_CACHE_TRACK_LIMIT) {
          albumCacheRef.current = {
            albumId,
            fetchedAt: Date.now(),
            album: data,
          };
        }

        setAlbum(data);
      } catch (err) {
        if (!cancelled) {
          setError(String(err) || "Ошибка загрузки альбома");
        }
      }
    };

    queueMicrotask(() => {
      if (!cancelled) void loadAlbum();
    });

    return () => {
      cancelled = true;
    };
  }, [albumId, album, albumCacheRef]);

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    const target = pendingScrollRef.current;

    if (!container || target === null || !album) return;

    const maxScroll = Math.max(
      0,
      container.scrollHeight - container.clientHeight
    );

    container.scrollTo({
      top: Math.min(target, maxScroll),
      behavior: "instant",
    });

    pendingScrollRef.current = null;
  }, [album, scrollContainerRef]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
      <div className="w-10 h-10 border-4 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (error || !album) {
    return (
      <div className="flex items-center justify-center py-32 text-center">
      <div>
      <Disc3 className="w-12 h-12 text-red-400 mx-auto mb-3 aspect-square shrink-0" />
      <h2 className="text-xl font-bold text-white mb-2">Ошибка загрузки альбома</h2>
      <p className="text-white/40 text-xs sm:text-sm mb-4">{error || "Альбом не найден"}</p>
      <button
      onClick={onBack}
      className="px-6 py-2 bg-[#ffcc00] text-black rounded-full font-semibold text-xs sm:text-sm hover:scale-105 transition"
      >
      <span>Назад</span>
      </button>
      </div>
      </div>
    );
  }

  const coverUrl = getCoverUrl(album.coverUri, 400);

  return (
    <div className="space-y-6 select-none max-w-5xl">
    <div className="nx-hero glass-strong rounded-3xl p-6 sm:p-8 border border-white/10">
    <button
    onClick={onBack}
    className="flex items-center space-x-2 text-white/50 hover:text-white transition mb-4 sm:mb-6"
    >
    <ArrowLeft className="w-4 h-4 sm:w-5 sm:h-5 aspect-square shrink-0" />
    <span className="text-xs sm:text-sm font-medium">Назад</span>
    </button>

    <div className="flex flex-col md:flex-row items-center md:items-end space-y-4 md:space-y-0 md:space-x-6 sm:space-x-8">
    {coverUrl ? (
      <img
      src={coverUrl}
      alt={album.title}
      className="w-36 h-36 sm:w-48 sm:h-48 aspect-square rounded-2xl object-cover shadow-2xl border border-white/10 shrink-0"
      />
    ) : (
      <div className="w-36 h-36 sm:w-48 sm:h-48 aspect-square rounded-2xl bg-gradient-to-br from-[#ffcc00]/20 to-purple-600/20 flex items-center justify-center shrink-0 shadow-2xl border border-white/10">
      <Disc3 className="w-14 h-14 sm:w-16 sm:h-16 aspect-square text-white/40 shrink-0" />
      </div>
    )}

    <div className="flex-1 text-center md:text-left min-w-0">
    <span className="text-xs uppercase tracking-wider text-[#ffcc00] font-bold">Альбом</span>
    <h1 className="text-2xl sm:text-4xl font-black text-white mt-1 mb-2 tracking-tight truncate">{album.title}</h1>

    <div className="flex flex-wrap items-center justify-center md:justify-start gap-2 text-xs sm:text-sm text-white/50 mb-5">
    {album.artists.map((artist, i) => (
      <span key={artist.id}>
      <span
      onClick={() => onArtistClick && onArtistClick(artist.id)}
      className="hover:text-white hover:underline cursor-pointer font-medium"
      >
      {artist.name}
      </span>
      {i < album.artists.length - 1 && ", "}
      </span>
    ))}
    {album.year && <span>• {album.year}</span>}
    <span>• {album.tracks.length} треков</span>
    </div>

    <button
    disabled={album.tracks.length === 0}
    onClick={() => album.tracks[0] && onPlayTrack(album.tracks[0], album.tracks)}
    className="bg-[#ffcc00] hover:scale-105 active:scale-95 text-black font-bold px-6 sm:px-8 py-3 rounded-full inline-flex items-center justify-center space-x-2 shadow-xl transition disabled:opacity-50 border-none outline-none cursor-pointer"
    >
    <Play className="w-4 h-4 sm:w-5 sm:h-5 aspect-square shrink-0" fill="currentColor" />
    <span className="text-xs sm:text-sm font-bold">Слушать альбом</span>
    </button>
    </div>
    </div>
    </div>

    <TrackList
      tracks={album.tracks}
      onPlayTrack={onPlayTrack}
      initialVisibleCount={initial?.visibleCount}
      onVisibleCountChange={handleVisibleCountChange}
    />
    </div>
  );
}
