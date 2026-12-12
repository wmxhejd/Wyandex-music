import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Heart } from "lucide-react";
import { Track } from "../types";
import TrackList from "./TrackList";
import TrackSearchField from "./TrackSearchField";
import { filterTracks } from "../utils/trackSearch";
import { useLikes } from "../context/LikesContext";

interface LikedTracksViewProps {
  onPlayTrack: (track: Track, tracks?: Track[]) => void;
}

export default function LikedTracksView({ onPlayTrack }: LikedTracksViewProps) {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const { likedIds } = useLikes();

  useEffect(() => {
    loadTracks();
  }, []);

  const loadTracks = async () => {
    try {
      setError("");
      const likedTracks = await invoke<Track[]>("get_liked_tracks");
      setTracks(likedTracks);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const likedTracks = tracks.filter((t) => likedIds.has(String(t.id)));
  const visibleTracks = filterTracks(likedTracks, query);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
      <div className="w-10 h-10 border-4 border-rose-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6 sm:space-y-8 max-w-5xl select-none">
    <div className="flex items-center space-x-4 sm:space-x-6">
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
      onChange={setQuery}
      resultCount={visibleTracks.length}
      totalCount={likedTracks.length}
      />
    )}

    {error && (
      <p className="text-xs sm:text-sm text-red-400 break-words">{error}</p>
    )}

    {likedTracks.length === 0 ? (
      <div className="text-center py-16 sm:py-24 text-white/30 text-xs sm:text-sm">
        Здесь пока пусто. Поставьте лайк любому треку.
      </div>
    ) : visibleTracks.length === 0 ? (
      <div className="text-center py-16 sm:py-24 text-white/30 text-xs sm:text-sm">
        Ничего не найдено по запросу «{query}».
      </div>
    ) : (
      <TrackList tracks={visibleTracks} onPlayTrack={onPlayTrack} query={query} />
    )}
    </div>
  );
}
