import { useState, useEffect, useRef, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, Music2, Disc3, Radio } from "lucide-react";
import TrackList from "./TrackList";
import { Track } from "../types";
import { getCoverUrl as coverUrlOf } from "../utils/coverUrl";

interface ArtistViewProps {
  artistId: number;
  onBack: () => void;
  onPlayTrack: (track: Track, tracks?: Track[]) => void;
  onStartArtistWave?: (artistId: number, artistName: string) => void;
  onAlbumClick?: (albumId: number) => void;
}

interface Album {
  id: number;
  title: string;
  year?: number;
  coverUri?: string;
}

interface ArtistDetails {
  id: number;
  name: string;
  cover?: {
    uri?: string;
  };
  genres: string[];
}

interface ArtistInfo {
  artist: ArtistDetails;
  popular_tracks: Track[];
  albums: Album[];
}

type ArtistTab = "popular" | "tracks" | "albums";

const TRACKS_PAGE_SIZE = 25;
const ALBUMS_PAGE_SIZE = 24;

export default function ArtistView({ artistId, onBack, onPlayTrack, onStartArtistWave, onAlbumClick }: ArtistViewProps) {
  const [info, setInfo] = useState<ArtistInfo | null>(null);
  const [activeTab, setActiveTab] = useState<ArtistTab>("popular");

  const [allTracks, setAllTracks] = useState<Track[]>([]);
  const [tracksPage, setTracksPage] = useState(0);
  const [tracksHasMore, setTracksHasMore] = useState(true);
  const [loadingTracks, setLoadingTracks] = useState(false);

  const [allAlbums, setAllAlbums] = useState<Album[]>([]);
  const [albumsPage, setAlbumsPage] = useState(0);
  const [albumsHasMore, setAlbumsHasMore] = useState(true);
  const [loadingAlbums, setLoadingAlbums] = useState(false);
  const [visibleAlbumsCount, setVisibleAlbumsCount] = useState(24);
  const albumSentinelRef = useRef<HTMLDivElement | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const activeArtistRef = useRef(artistId);
  activeArtistRef.current = artistId;

  useEffect(() => {
    let cancelled = false;
    setActiveTab("popular");
    setAllTracks([]);
    setTracksPage(0);
    setTracksHasMore(true);
    setAllAlbums([]);
    setAlbumsPage(0);
    setAlbumsHasMore(true);
    setVisibleAlbumsCount(24);
    setLoading(true);
    setError("");

    invoke<ArtistInfo>("get_artist_info", { artistId: String(artistId) })
      .then((data) => {
        if (!cancelled) setInfo(data);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [artistId]);

  const loadMoreTracks = useCallback(async () => {
    if (loadingTracks || !tracksHasMore) return;
    const reqArtist = artistId;
    try {
      setLoadingTracks(true);
      const batch = await invoke<Track[]>("get_artist_tracks", {
        artistId: String(reqArtist),
        page: tracksPage,
        pageSize: TRACKS_PAGE_SIZE,
      });
      if (activeArtistRef.current !== reqArtist) return;

      setAllTracks((prev) => {
        const existing = new Set(prev.map((t) => String(t.id)));
        const fresh = batch.filter((t) => !existing.has(String(t.id)));
        return [...prev, ...fresh];
      });
      setTracksPage((p) => p + 1);
      if (batch.length < TRACKS_PAGE_SIZE) {
        setTracksHasMore(false);
      }
    } catch (err) {
      console.error("Failed to load artist tracks:", err);
      setTracksHasMore(false);
    } finally {
      if (activeArtistRef.current === reqArtist) {
        setLoadingTracks(false);
      }
    }
  }, [artistId, tracksPage, tracksHasMore, loadingTracks]);

  const loadMoreAlbums = useCallback(async () => {
    if (loadingAlbums || !albumsHasMore) return;
    const reqArtist = artistId;
    try {
      setLoadingAlbums(true);
      const batch = await invoke<Album[]>("get_artist_albums", {
        artistId: String(reqArtist),
        page: albumsPage,
        pageSize: ALBUMS_PAGE_SIZE,
      });
      if (activeArtistRef.current !== reqArtist) return;

      if (albumsPage === 0 && batch.length === 0 && info?.albums?.length) {
        setAllAlbums(info.albums);
        setAlbumsHasMore(false);
        return;
      }

      setAllAlbums((prev) => {
        const existing = new Set(prev.map((a) => a.id));
        const fresh = batch.filter((a) => !existing.has(a.id));
        return [...prev, ...fresh];
      });
      setAlbumsPage((p) => p + 1);
      if (batch.length < ALBUMS_PAGE_SIZE) {
        setAlbumsHasMore(false);
      }
    } catch (err) {
      console.error("Failed to load artist albums:", err);
      if (albumsPage === 0 && info?.albums?.length) {
        setAllAlbums(info.albums);
      }
      setAlbumsHasMore(false);
    } finally {
      if (activeArtistRef.current === reqArtist) {
        setLoadingAlbums(false);
      }
    }
  }, [artistId, albumsPage, albumsHasMore, loadingAlbums, info]);

  useEffect(() => {
    if (activeTab === "tracks" && allTracks.length === 0 && tracksHasMore && !loadingTracks) {
      loadMoreTracks();
    }
    if (activeTab === "albums" && allAlbums.length === 0 && albumsHasMore && !loadingAlbums) {
      loadMoreAlbums();
    }
  }, [activeTab, allTracks.length, tracksHasMore, loadingTracks, loadMoreTracks, allAlbums.length, albumsHasMore, loadingAlbums, loadMoreAlbums]);

  useEffect(() => {
    if (activeTab !== "albums") return;
    const node = albumSentinelRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        if (visibleAlbumsCount < allAlbums.length) {
          setVisibleAlbumsCount((c) => Math.min(allAlbums.length, c + 24));
        } else if (albumsHasMore && !loadingAlbums) {
          loadMoreAlbums();
        }
      },
      { rootMargin: "320px 0px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [activeTab, visibleAlbumsCount, allAlbums.length, albumsHasMore, loadingAlbums, loadMoreAlbums]);

  const getArtistCoverUrl = (uri?: string) => {
    if (!uri) return undefined;
    return coverUrlOf(uri, 300);
  };

  const getAlbumCoverUrl = (uri?: string) => {
    if (!uri) return undefined;
    return coverUrlOf(uri, 200);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="w-10 h-10 border-4 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (error || !info) {
    return (
      <div className="flex items-center justify-center h-full text-center">
        <div>
          <Music2 className="w-8 h-8 text-red-400 mx-auto mb-4 aspect-square shrink-0" />
          <h2 className="text-xl font-bold text-white mb-2">Ошибка загрузки</h2>
          <p className="text-[var(--text-secondary)] mb-4">{error || "Не удалось загрузить артиста"}</p>
          <button onClick={onBack} className="px-6 py-2 bg-primary text-black rounded-full font-medium">
            Назад
          </button>
        </div>
      </div>
    );
  }

  const coverUrl = getArtistCoverUrl(info.artist.cover?.uri);
  const tabs: { key: ArtistTab; label: string }[] = [
    { key: "popular", label: "Популярное" },
    { key: "tracks", label: "Треки" },
    { key: "albums", label: "Альбомы" },
  ];

  const renderAlbumGrid = (albumsList: Album[]) => (
    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 sm:gap-4.5">
      {albumsList.map((album) => {
        const albumCoverUrl = getAlbumCoverUrl(album.coverUri);
        return (
          <div
            key={album.id}
            onClick={() => onAlbumClick && onAlbumClick(album.id)}
            className="glass rounded-xl p-2.5 sm:p-3 hover:glass-strong transition-colors duration-150 cursor-pointer group max-w-[13rem] w-full"
          >
            {albumCoverUrl ? (
              <img
                src={albumCoverUrl}
                alt={album.title}
                loading="lazy"
                decoding="async"
                className="w-full aspect-square rounded-lg object-cover mb-2 sm:mb-2.5 group-hover:scale-105 transition-transform shrink-0"
              />
            ) : (
              <div className="w-full aspect-square rounded-lg bg-gradient-to-br from-primary/20 to-cyber-purple/20 flex items-center justify-center mb-2 sm:mb-2.5 shrink-0">
                <Disc3 className="w-8 h-8 sm:w-9 sm:h-9 aspect-square text-white/40 shrink-0" />
              </div>
            )}
            <h3 className="text-xs sm:text-sm text-white font-medium truncate group-hover:text-primary transition-colors">
              {album.title}
            </h3>
            {album.year && (
              <p className="text-[10px] sm:text-xs text-[var(--text-secondary)] mt-0.5">{album.year}</p>
            )}
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="space-y-6 select-none max-w-5xl">
      <div className="glass-strong rounded-2xl p-6 sm:p-8">
        <button
          onClick={onBack}
          className="flex items-center space-x-2 text-[var(--text-secondary)] hover:text-white transition mb-4 sm:mb-6"
        >
          <ArrowLeft className="w-4 h-4 sm:w-5 sm:h-5 aspect-square shrink-0" />
          <span className="text-xs sm:text-sm">Назад</span>
        </button>

        <div className="flex items-center space-x-4 sm:space-x-6">
          {coverUrl ? (
            <img
              src={coverUrl}
              alt={info.artist.name}
              className="w-24 h-24 sm:w-36 sm:h-36 aspect-square rounded-full object-cover shadow-lg border border-white/10 shrink-0"
            />
          ) : (
            <div className="w-24 h-24 sm:w-36 sm:h-36 aspect-square rounded-full bg-gradient-to-br from-primary/30 to-cyber-purple/30 flex items-center justify-center shadow-lg border border-white/10 shrink-0">
              <Music2 className="w-12 h-12 sm:w-16 sm:h-16 aspect-square text-white/60 shrink-0" />
            </div>
          )}

          <div className="flex-1 min-w-0">
            <h1 className="text-2xl sm:text-4xl font-bold text-white mb-2 truncate">{info.artist.name}</h1>
            {info.artist.genres.length > 0 && (
              <div className="flex flex-wrap gap-1.5 sm:gap-2 mb-4">
                {info.artist.genres.map((genre, idx) => (
                  <span
                    key={idx}
                    className="px-2.5 py-0.5 bg-white/10 rounded-full text-xs text-[var(--text-secondary)]"
                  >
                    {genre}
                  </span>
                ))}
              </div>
            )}
            {onStartArtistWave && (
              <button
                disabled={!Number.isSafeInteger(artistId) || artistId <= 0}
                onClick={() => {
                  if (!Number.isSafeInteger(artistId) || artistId <= 0) return;
                  onStartArtistWave(artistId, info.artist.name);
                }}
                className="bg-[#ffcc00] hover:scale-105 active:scale-95 text-black font-bold px-5 py-2.5 rounded-full inline-flex items-center space-x-2 shadow-lg transition cursor-pointer"
              >
                <Radio className="w-4 h-4 aspect-square shrink-0" />
                <span className="text-xs sm:text-sm font-bold">Моя волна по исполнителю</span>
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center space-x-6 border-b border-white/10">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`relative pb-2.5 text-xs sm:text-sm font-bold transition-colors ${
              activeTab === tab.key ? "text-[#ffcc00]" : "text-white/45 hover:text-white"
            }`}
          >
            <span>{tab.label}</span>
            {activeTab === tab.key && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#ffcc00] shadow-[0_0_12px_rgba(255,204,0,0.8)]" />
            )}
          </button>
        ))}
      </div>

      {activeTab === "popular" && (
        <div className="space-y-8">
          <div>
            <div className="flex items-center justify-between mb-3 sm:mb-4">
              <h2 className="text-lg sm:text-2xl font-bold text-white">Популярные треки</h2>
              <button
                onClick={() => setActiveTab("tracks")}
                className="text-xs sm:text-sm font-medium text-[var(--text-secondary)] hover:text-white transition"
              >
                Все треки
              </button>
            </div>
            <TrackList tracks={info.popular_tracks.slice(0, 10)} onPlayTrack={(t) => onPlayTrack(t, info.popular_tracks)} />
          </div>

          {info.albums.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-3 sm:mb-4">
                <h2 className="text-lg sm:text-2xl font-bold text-white">Альбомы</h2>
                <button
                  onClick={() => setActiveTab("albums")}
                  className="text-xs sm:text-sm font-medium text-[var(--text-secondary)] hover:text-white transition"
                >
                  Все альбомы
                </button>
              </div>
              {renderAlbumGrid(info.albums.slice(0, 12))}
            </div>
          )}
        </div>
      )}

      {activeTab === "tracks" && (
        <div>
          {allTracks.length === 0 && loadingTracks ? (
            <div className="flex items-center justify-center py-16">
              <div className="w-8 h-8 border-3 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />
            </div>
          ) : allTracks.length === 0 ? (
            <div className="text-center py-16 text-white/30 text-xs sm:text-sm">Треки не найдены</div>
          ) : (
            <TrackList
              tracks={allTracks}
              onPlayTrack={onPlayTrack}
              hasMore={tracksHasMore}
              loadingMore={loadingTracks}
              onLoadMore={loadMoreTracks}
            />
          )}
        </div>
      )}

      {activeTab === "albums" && (
        <div>
          {allAlbums.length === 0 && loadingAlbums ? (
            <div className="flex items-center justify-center py-16">
              <div className="w-8 h-8 border-3 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />
            </div>
          ) : allAlbums.length === 0 ? (
            <div className="text-center py-16 text-white/30 text-xs sm:text-sm">Альбомы не найдены</div>
          ) : (
            <>
              {renderAlbumGrid(allAlbums.slice(0, visibleAlbumsCount))}
              {(visibleAlbumsCount < allAlbums.length || albumsHasMore) && (
                <div ref={albumSentinelRef} className="h-10 flex items-center justify-center">
                  {loadingAlbums && (
                    <div className="w-5 h-5 border-2 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
