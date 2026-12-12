import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { History as HistoryIcon, RefreshCw } from "lucide-react";
import TrackList from "./TrackList";
import TrackSearchField from "./TrackSearchField";
import { filterTracks } from "../utils/trackSearch";
import { Track } from "../types";

interface HistoryViewProps {
    onPlayTrack: (track: Track, tracks?: Track[], sourceTitle?: string) => void;
}

export default function HistoryView({ onPlayTrack }: HistoryViewProps) {
    const [tracks, setTracks] = useState<Track[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [query, setQuery] = useState("");

    const loadHistory = async () => {
        try {
            setLoading(true);
            setError("");
            const serverTracks = await invoke<Track[]>("get_music_history");
            setTracks(serverTracks);
        } catch (err) {
            setError(String(err));
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadHistory();
    }, []);

    const visibleTracks = filterTracks(tracks, query);

    if (loading && tracks.length === 0) {
        return (
            <div className="flex items-center justify-center py-32">
            <div className="w-10 h-10 border-4 border-cyan-500 border-t-transparent rounded-full animate-spin" />
            </div>
        );
    }

    return (
        <div className="space-y-6 sm:space-y-8 select-none max-w-5xl">
        <div className="flex items-center justify-between">
        <div className="flex items-center space-x-4 sm:space-x-5">
        <div className="w-12 h-12 sm:w-16 sm:h-16 aspect-square rounded-2xl sm:rounded-3xl bg-gradient-to-tr from-cyan-500 to-blue-600 flex items-center justify-center shadow-[0_0_35px_rgba(6,182,212,0.45)] shrink-0">
        <HistoryIcon className="w-6 h-6 sm:w-8 sm:h-8 aspect-square text-white shrink-0" />
        </div>
        <div>
        <h1 className="text-2xl sm:text-4xl font-black text-white tracking-tight">История прослушиваний</h1>
        <p className="text-xs sm:text-sm text-white/40 mt-0.5 sm:mt-1">{tracks.length} треков</p>
        </div>
        </div>

        <button
        onClick={loadHistory}
        disabled={loading}
        className="flex items-center space-x-1.5 sm:space-x-2 px-3 sm:px-4 py-2 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] text-white/60 hover:text-white transition-all border border-white/[0.06] text-xs font-semibold shrink-0 disabled:opacity-50"
        >
        <RefreshCw className={`w-3.5 h-3.5 sm:w-4 sm:h-4 aspect-square shrink-0 ${loading ? "animate-spin" : ""}`} />
        <span>Обновить</span>
        </button>
        </div>

        {error && <p className="text-xs sm:text-sm text-red-400 break-words">{error}</p>}

        {tracks.length > 0 ? (
            <div className="space-y-4">
            <TrackSearchField
            value={query}
            onChange={setQuery}
            resultCount={visibleTracks.length}
            totalCount={tracks.length}
            />

            {visibleTracks.length === 0 ? (
                <div className="text-center py-16 sm:py-24 text-white/30 text-xs sm:text-sm">
                Ничего не найдено по запросу «{query}».
                </div>
            ) : (
                <TrackList
                tracks={visibleTracks}
                onPlayTrack={(t, tr) => onPlayTrack(t, tr, "История")}
                query={query}
                />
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
