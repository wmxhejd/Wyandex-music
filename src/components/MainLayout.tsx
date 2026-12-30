import type {
  PlaylistsNavigationState, PlaylistsNavigationHandle, PlaylistCacheEntry,
} from "./PlaylistsView";
import type {
  HistoryNavigationState, HistoryNavigationHandle,
} from "./HistoryView";
import type { PlayerNavigationState } from "./Player";
import type {
  ArtistCacheEntry,
  ArtistNavigationHandle,
  ArtistNavigationState,
} from "./ArtistView";
import type {
  AlbumCacheEntry,
  AlbumNavigationHandle,
  AlbumNavigationState,
} from "./AlbumView";
import type {
  SearchCacheEntry,
  SearchNavigationHandle,
  SearchNavigationState,
} from "./SearchView";
import type {
  LikedNavigationHandle,
  LikedNavigationState,
} from "./LikedTracksView";
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import Sidebar from "./Sidebar";
import WaveView from "./WaveView";
import LikedTracksView, { clearLikedSnapshot } from "./LikedTracksView";
import PlaylistsView, { clearPlaylistsCache, preloadPlaylistsCache } from "./PlaylistsView";
import HistoryView, { clearHistoryCache, preloadHistoryCache } from "./HistoryView";
import SearchView from "./SearchView";
import ArtistView from "./ArtistView";
import AlbumView from "./AlbumView";
import SettingsView from "./SettingsView";
import Player, { PlayerHandle } from "./Player";
import WindowControls from "./player/WindowControls";
import AuraBackground from "./player/AuraBackground";
import TrackContextMenu from "./TrackContextMenu";
import QueueDrawer from "./QueueDrawer";
import { TrackActionsProvider } from "../context/TrackActionsContext";
import { RustAudioElement, HAVE_CURRENT_DATA, NETWORK_LOADING, NETWORK_NO_SOURCE } from "../utils/rustAudio";
import { useCoverColors } from "../hooks/useCoverColors";
import { attachSmoothScroll } from "../utils/smoothScroll";
import { Track } from "../types";
import { getCoverUrl as coverUrlOf } from "../utils/coverUrl";
import { resolveDuration, isEventForTrack, createPlaybackClock } from "../utils/playbackTime";
import {
  clearSavedPlayback,
  readSavedPlayback,
  writeSavedPlayback,
} from "../utils/playbackPersistence";

interface MainLayoutProps {
  onLogout: () => void;
}

type View = "wave" | "liked" | "playlists" | "history" | "search" | "artist" | "album" | "settings";

interface NavigationSnapshot {
  view: View;
  expanded: boolean;
  artistId: number | null;
  albumId: number | null;
  liked?: LikedNavigationState;
  search?: SearchNavigationState;
  album?: AlbumNavigationState;
  artist?: ArtistNavigationState;
  playlists?: PlaylistsNavigationState;
  history?: HistoryNavigationState;
  player?: PlayerNavigationState;
}

interface PlayContextMeta {
  context: "radio" | "playlist" | "album" | "artist" | "search" | "other";
  contextItem?: string | null;
  playlistKind?: number;
  from: string;
}

interface WaveResponse {
  sequence: Array<{ track: Track }>;
  radioSessionId?: string;
  batchId?: string | null;
}

interface ActivePlaySession {
  playId: string;
  track: Track;
  addTracksToPlayerTime: string;
  contextMeta: PlayContextMeta;
  startTimestamp: string | null;
  maxPlayerStage: "prepare" | "play";
  seek: boolean;
  pause: boolean;
  totalPlayedMs: number;
  playingSinceMs: number | null;
  partialSent: boolean;
  nextPeriodicSec: number;
  ended: boolean;
}

const VIEW_AURAS: Record<Exclude<View, "wave">, { c1: string; c2: string; c3: string }> = {
  liked: { c1: "#ff1744", c2: "#ff4081", c3: "#f50057" },
  playlists: { c1: "#3d5afe", c2: "#00e5ff", c3: "#651fff" },
  history: { c1: "#06b6d4", c2: "#3b82f6", c3: "#0284c7" },
  search: { c1: "#ff9100", c2: "#ffab00", c3: "#ffd600" },
  settings: { c1: "#d500f9", c2: "#7c4dff", c3: "#651fff" },
  artist: { c1: "#651fff", c2: "#d500f9", c3: "#2979ff" },
  album: { c1: "#ff6d00", c2: "#ff9100", c3: "#ff1744" },
};

const NAVIGATION_HISTORY_LIMIT = 100;
const WAVE_REFILL_THRESHOLD = 15;
const PREFETCH_DELAY_MS = 500;
const PREFETCH_AHEAD_COUNT = 5;
const PREFETCH_STEP_GAP_MS = 120;
const LYRICS_PREFETCH_AHEAD_COUNT = 15;
const LYRICS_PREFETCH_CONCURRENCY = 3;
const TRACK_SWITCH_INTERVAL_MS = 100;

const RADIO_PLAY_CONTEXT: PlayContextMeta = {
  context: "radio",
  contextItem: "user:onyourwave",
  from: "desktop-main_screen-radio-default",
};

const DEFAULT_PLAY_CONTEXT: PlayContextMeta = {
  context: "other",
  contextItem: null,
  from: "desktop-main_screen-default",
};

export default function MainLayout({ onLogout }: MainLayoutProps) {
  const initialSavedRef = useRef<ReturnType<typeof readSavedPlayback> | undefined>(undefined);
  if (initialSavedRef.current === undefined) {
    initialSavedRef.current = readSavedPlayback();
  }
  const initialSaved = initialSavedRef.current;

  useEffect(() => {
    return attachSmoothScroll(mainScrollRef.current);
  }, []);
  const [currentView, setCurrentView] = useState<View>("wave");
  const [currentTrack, setCurrentTrack] = useState<Track | null>(initialSaved?.track ?? null);
  const [isPlaying, setIsPlaying] = useState(false);
  const lyricsKnownRef = useRef<Map<string, { v: boolean; t: number }>>(null as unknown as Map<string, { v: boolean; t: number }>);
  if (lyricsKnownRef.current === null) {
    const m = new Map<string, { v: boolean; t: number }>();
    try {
      const raw = localStorage.getItem("wyandexmusic_lyrics_known_v2");
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, { v: boolean; t: number }>;
        const now = Date.now();
        for (const [k, entry] of Object.entries(parsed)) {
          if (!entry || typeof entry.v !== "boolean" || typeof entry.t !== "number") continue;
          const ttl = entry.v ? 7 * 24 * 60 * 60 * 1000 : 30 * 60 * 1000;
          if (now - entry.t >= 0 && now - entry.t < ttl) m.set(k, entry);
        }
      }
    } catch {}
    lyricsKnownRef.current = m;
  }
  const lyricsPrefetchInFlightRef = useRef<Set<string>>(new Set());
  const lyricsPrefetchPendingRef = useRef<Track[]>([]);
  const lyricsPrefetchWorkersRef = useRef(0);
  const [, setLyricsKnownRev] = useState(0);
  const recordLyricsAvailability = useCallback((trackId: string, available: boolean) => {
    const key = String(trackId);
    const map = lyricsKnownRef.current;
    const prev = map.get(key);
    const now = Date.now();
    if (prev && prev.v === available && now - prev.t < 60_000) return;
    if (!map.has(key) && map.size >= 500) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, { v: available, t: now });
    try {
      const obj: Record<string, { v: boolean; t: number }> = {};
      map.forEach((val, k) => { if (val.v) obj[k] = val; });
      localStorage.setItem("wyandexmusic_lyrics_known_v2", JSON.stringify(obj));
    } catch {}
    if (prev?.v !== available && String(currentTrackRef.current?.id) === key) {
      setLyricsKnownRev((rev) => rev + 1);
    }
  }, []);
  const pumpLyricsPrefetchRef = useRef<() => void>(() => {});
  const pumpLyricsPrefetch = useCallback(() => {
    while (
      lyricsPrefetchWorkersRef.current < LYRICS_PREFETCH_CONCURRENCY &&
      lyricsPrefetchPendingRef.current.length > 0
    ) {
      const next = lyricsPrefetchPendingRef.current.shift();
      if (!next) continue;
      const key = String(next.id);
      const cached = lyricsKnownRef.current.get(key);
      const now = Date.now();
      if (cached) {
        const ttl = cached.v ? 7 * 24 * 60 * 60 * 1000 : 30 * 60 * 1000;
        if (now - cached.t >= 0 && now - cached.t < ttl) continue;
      }
      if (lyricsPrefetchInFlightRef.current.has(key)) continue;

      lyricsPrefetchInFlightRef.current.add(key);
      lyricsPrefetchWorkersRef.current += 1;
      void invoke<boolean>("prefetch_lyrics", {
        trackId: key,
        artist: next.artists?.map((artist) => artist.name).join(", ") || "",
        title: next.title,
        durationMs: next.durationMs || 0,
      })
        .then((available) => {
          if (typeof available === "boolean") {
            recordLyricsAvailability(key, available);
          }
        })
        .catch((error) => {
          console.error("Lyrics prefetch failed:", error);
        })
        .finally(() => {
          lyricsPrefetchInFlightRef.current.delete(key);
          lyricsPrefetchWorkersRef.current = Math.max(0, lyricsPrefetchWorkersRef.current - 1);
          pumpLyricsPrefetchRef.current();
        });
    }
  }, [recordLyricsAvailability]);
  pumpLyricsPrefetchRef.current = pumpLyricsPrefetch;

  const enqueueLyricsPrefetch = useCallback((tracks: Track[]) => {
    if (tracks.length === 0) return;
    const now = Date.now();
    const fresh: Track[] = [];
    const freshIds = new Set<string>();
    for (const t of tracks) {
      if (!t) continue;
      const key = String(t.id);
      if (freshIds.has(key)) continue;
      const cached = lyricsKnownRef.current.get(key);
      if (cached) {
        const ttl = cached.v ? 7 * 24 * 60 * 60 * 1000 : 30 * 60 * 1000;
        if (now - cached.t >= 0 && now - cached.t < ttl) continue;
      }
      if (lyricsPrefetchInFlightRef.current.has(key)) continue;
      freshIds.add(key);
      fresh.push(t);
    }
    if (fresh.length === 0) return;
    const kept = lyricsPrefetchPendingRef.current.filter((t) => !freshIds.has(String(t.id)));
    lyricsPrefetchPendingRef.current = [...fresh, ...kept].slice(0, 24);
    pumpLyricsPrefetch();
  }, [pumpLyricsPrefetch]);
  const [isPlayerExpanded, setIsPlayerExpanded] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [queue, setQueue] = useState<Track[]>(initialSaved?.queue ?? []);
  const [queueIndex, setQueueIndex] = useState(initialSaved?.queueIndex ?? 0);
  const [shuffle, setShuffle] = useState(initialSaved?.shuffle ?? false);
  const [repeat, setRepeat] = useState(initialSaved?.repeat ?? false);
  const [playbackClock] = useState(() => createPlaybackClock(initialSaved?.currentTime ?? 0));
  const setCurrentTime = playbackClock.setTime;
  const [duration, setDuration] = useState(
    initialSaved?.track?.durationMs ? initialSaved.track.durationMs / 1000 : 0
  );
  const [playbackSourceTitle, setPlaybackSourceTitle] = useState<string | null>(
    initialSaved?.sourceTitle ?? null
  );
  const [isWaveMode, setIsWaveMode] = useState(initialSaved?.isWaveMode ?? false);

  const waveQueueRef = useRef<Track[]>(initialSaved?.isWaveMode ? initialSaved.queue : []);
  const waveIndexRef = useRef<number>(initialSaved?.isWaveMode ? initialSaved.queueIndex : 0);
  const waveTrackRef = useRef<Track | null>(initialSaved?.isWaveMode ? initialSaved.track : null);
  const [waveQueue, setWaveQueue] = useState<Track[]>(
    initialSaved?.isWaveMode ? initialSaved.queue : []
  );

  const [volume, setVolume] = useState(() => {
    const saved = localStorage.getItem("wyandexmusic_volume");
    const parsed = saved !== null ? parseInt(saved, 10) : NaN;
    return Number.isFinite(parsed) ? Math.min(100, Math.max(0, parsed)) : 80;
  });

  const [masterAuraEnabled, setMasterAuraEnabled] = useState<boolean>(() => {
    const saved = localStorage.getItem("wyandexmusic_aura_master_enabled");
    return saved !== null ? saved === "true" : true;
  });

  const [cosmosEnabled, setCosmosEnabled] = useState<boolean>(() => {
    const saved = localStorage.getItem("wyandexmusic_cosmos_enabled");
    return saved !== null ? saved === "true" : true;
  });

  const [masterBrightness, setMasterBrightness] = useState<number>(() => {
    const saved = localStorage.getItem("wyandexmusic_aura_brightness");
    const parsed = saved !== null ? parseInt(saved, 10) : NaN;
    return Number.isFinite(parsed) ? parsed : 100;
  });

  const [transitionDuration, setTransitionDuration] = useState<number>(() => {
    const saved = localStorage.getItem("wyandexmusic_aura_transition");
    const parsed = saved !== null ? parseFloat(saved) : NaN;
    return Number.isFinite(parsed) ? parsed : 1.5;
  });

  const [animSpeed, setAnimSpeed] = useState<number>(() => {
    const saved = localStorage.getItem("wyandexmusic_aura_anim_speed");
    const parsed = saved !== null ? parseFloat(saved) : NaN;
    return Number.isFinite(parsed) ? parsed : 1.0;
  });

  const [tabGlowConfigs, setTabGlowConfigs] = useState<Record<string, any>>(() => {
    const saved = localStorage.getItem("wyandexmusic_tab_glow_configs");
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch {}
    }
    return {};
  });



  useEffect(() => {
    const updateAura = () => {
      const e = localStorage.getItem("wyandexmusic_aura_master_enabled");
      if (e !== null) setMasterAuraEnabled(e === "true");
      const c = localStorage.getItem("wyandexmusic_cosmos_enabled");
      if (c !== null) setCosmosEnabled(c === "true");
      const b = localStorage.getItem("wyandexmusic_aura_brightness");
      if (b !== null) setMasterBrightness(parseInt(b, 10));
      const t = localStorage.getItem("wyandexmusic_aura_transition");
      if (t !== null) setTransitionDuration(parseFloat(t));
      const s = localStorage.getItem("wyandexmusic_aura_anim_speed");
      if (s !== null) setAnimSpeed(parseFloat(s));
      const cfgs = localStorage.getItem("wyandexmusic_tab_glow_configs");
      if (cfgs) {
        try {
          setTabGlowConfigs(JSON.parse(cfgs));
        } catch {}
      }
    };

    window.addEventListener("aura-settings-updated", updateAura);
    return () => window.removeEventListener("aura-settings-updated", updateAura);
  }, []);

  const [selectedArtistId, setSelectedArtistId] = useState<number | null>(null);
  const [selectedAlbumId, setSelectedAlbumId] = useState<number | null>(null);
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [trackMenu, setTrackMenu] = useState<{ track: Track; x: number; y: number } | null>(null);
  const waveSeedsRef = useRef<string[]>(initialSaved?.waveSeeds ?? ["user:onyourwave"]);
  const navigationBackRef = useRef<NavigationSnapshot[]>([]);
  const navigationForwardRef = useRef<NavigationSnapshot[]>([]);
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const likedNavigationRef = useRef<LikedNavigationHandle | null>(null);
  const searchNavigationRef = useRef<SearchNavigationHandle | null>(null);
  const searchCacheRef = useRef<SearchCacheEntry | null>(null);
  const albumCacheRef = useRef<AlbumCacheEntry | null>(null);
  const artistCacheRef = useRef<ArtistCacheEntry[]>([]);
  const playlistCacheRef = useRef<PlaylistCacheEntry | null>(null);
  const playlistsNavigationRef = useRef<PlaylistsNavigationHandle | null>(null);
  const historyNavigationRef = useRef<HistoryNavigationHandle | null>(null);
  const [playlistsInitialNavigation, setPlaylistsInitialNavigation] =
    useState<PlaylistsNavigationState | undefined>(undefined);
  const [historyInitialNavigation, setHistoryInitialNavigation] =
    useState<HistoryNavigationState | undefined>(undefined);
  const artistNavigationRef = useRef<ArtistNavigationHandle | null>(null);
  const [artistInitialNavigation, setArtistInitialNavigation] =
    useState<ArtistNavigationState | undefined>(undefined);
  const albumNavigationRef = useRef<AlbumNavigationHandle | null>(null);
  const [albumInitialNavigation, setAlbumInitialNavigation] =
    useState<AlbumNavigationState | undefined>(undefined);
  const [searchInitialNavigation, setSearchInitialNavigation] =
    useState<SearchNavigationState | undefined>(undefined);
  const [likedInitialNavigation, setLikedInitialNavigation] =
    useState<LikedNavigationState | undefined>(undefined);

  const isDraggingVolRef = useRef(false);
  const waveFetchPromiseRef = useRef<Promise<void> | null>(null);
  const waveGenerationRef = useRef(0);
  const waveStartingRef = useRef(false);
  const advanceGenerationRef = useRef(0);
  const likedPlaybackIntentRef = useRef(0);

  const createLikedPlaybackGuard = useCallback(() => {
    const intent = ++likedPlaybackIntentRef.current;
    const generation = advanceGenerationRef.current;
    const waveGeneration = waveGenerationRef.current;

    return () =>
      intent === likedPlaybackIntentRef.current &&
      generation === advanceGenerationRef.current &&
      waveGeneration === waveGenerationRef.current;
  }, []);
  const waitingAdvanceRef = useRef<number | null>(null);
  const prefetchTimerRef = useRef<number | null>(null);
  const prefetchRunIdRef = useRef(0);
  const lastTrackSwitchRef = useRef(-Infinity);

  const allowTrackSwitch = useCallback(() => {
    const now = performance.now();

    if (now - lastTrackSwitchRef.current < TRACK_SWITCH_INTERVAL_MS) {
      return false;
    }

    lastTrackSwitchRef.current = now;
    return true;
  }, []);

  const invalidateWaveRequests = useCallback(() => {
    waveGenerationRef.current += 1;
    waitingAdvanceRef.current = null;
    if (prefetchTimerRef.current !== null) {
      window.clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = null;
    }
    advanceGenerationRef.current += 1;
    waveFetchPromiseRef.current = null;
    waveStartingRef.current = false;
  }, []);

  useEffect(() => {
    return invalidateWaveRequests;
  }, [invalidateWaveRequests]);
  const playIntentRef = useRef(false);
  const loadingTrackRef = useRef(false);
  const trackRetryTrackIdRef = useRef<string | null>(null);
  const consecutiveErrorsRef = useRef(0);
  const playSessionRef = useRef<ActivePlaySession | null>(null);
  const playContextRef = useRef<PlayContextMeta>(
    initialSaved?.playContext ?? DEFAULT_PLAY_CONTEXT
  );
  const [sessionSeenIds] = useState(
    () => new Set<string>(
      initialSaved?.isWaveMode
        ? initialSaved.queue.map((t) => String(t.id))
        : []
    )
  );
  const sessionSeenIdsRef = useRef(sessionSeenIds);
  const audioRef = useRef<RustAudioElement | null>(null);
  if (!audioRef.current) {
    audioRef.current = new RustAudioElement();
  }
  const lastMprisPosSentRef = useRef(0);
  const lastSavedTimeRef = useRef(0);
  const restoreAttemptRef = useRef(0);
  const restoreLastAttemptRef = useRef(-Infinity);
  const pendingRestoreSeekRef = useRef<number | null>(
    initialSaved && initialSaved.currentTime > 0 ? initialSaved.currentTime : null
  );
  const [waveLoading, setWaveLoading] = useState(false);
  const [waveError, setWaveError] = useState("");
  const playerRef = useRef<PlayerHandle | null>(null);


  const queueRef = useRef(queue);
  queueRef.current = queue;
  const queueIndexRef = useRef(queueIndex);
  queueIndexRef.current = queueIndex;
  const lastPausedAtRef = useRef(0);
  const lastInAppVolumeAtRef = useRef(0);
  const isWaveModeRef = useRef(isWaveMode);
  isWaveModeRef.current = isWaveMode;

  const syncQueueState = useCallback((
    nextList: Track[],
    nextIndex: number,
    waveMode: boolean,
    activeTrack?: Track | null
  ): number => {
    const safeIdx = nextList.length === 0
      ? 0
      : Math.max(0, Math.min(nextList.length - 1, nextIndex));
    isWaveModeRef.current = waveMode;
    queueRef.current = nextList;
    queueIndexRef.current = safeIdx;
    setQueue(nextList);
    setQueueIndex(safeIdx);
    if (waveMode) {
      waveQueueRef.current = nextList;
      waveIndexRef.current = safeIdx;
      if (activeTrack !== undefined) waveTrackRef.current = activeTrack;
      setWaveQueue(nextList);
    }
    return safeIdx;
  }, []);
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;
  const shuffleRef = useRef(shuffle);
  shuffleRef.current = shuffle;
  const repeatRef = useRef(repeat);
  repeatRef.current = repeat;

  const activeWaveTrack = currentTrack || waveQueue[0] || null;
  const waveCoverUrl = coverUrlOf(activeWaveTrack?.coverUri, 600);
  const waveTrackSeed = activeWaveTrack ? `${activeWaveTrack.title}-${activeWaveTrack.id}` : "wave";
  const waveCoverColors = useCoverColors(waveCoverUrl, waveTrackSeed);

  const activeAuraColors = useMemo(() => {
    if (currentView === "wave") {
      return waveCoverColors;
    }
    return VIEW_AURAS[currentView] || VIEW_AURAS.settings;
  }, [currentView, waveCoverColors]);

  const currentTabCfg = tabGlowConfigs[currentView];
  const tabGlowEnabled = currentTabCfg ? (currentTabCfg.glowEnabled ?? currentTabCfg.enabled ?? true) : true;
  const tabCosmosEnabled = currentTabCfg ? (currentTabCfg.cosmosEnabled ?? true) : true;
  const tabBrightnessFactor = currentTabCfg ? (currentTabCfg.brightness ?? 100) / 100 : 1;

  const effectiveGlowEnabled = masterAuraEnabled && tabGlowEnabled;
  const effectiveCosmosEnabled = cosmosEnabled && tabCosmosEnabled;
  const effectiveAuraBrightness = Math.round(masterBrightness * tabBrightnessFactor);

  const isWaveIdle = currentView === "wave" && !currentTrack && waveQueue.length === 0;

  const getSessionPlayedSeconds = useCallback((session: ActivePlaySession) => {
    const activeMs = session.playingSinceMs !== null ? Math.max(0, performance.now() - session.playingSinceMs) : 0;
    return Math.round(((session.totalPlayedMs + activeMs) / 1000) * 1000) / 1000;
  }, []);

  const dispatchPlay = useCallback(
    (
      session: ActivePlaySession,
      playType: "start" | "playing" | "end",
      endPositionSeconds: number,
      changeReason?: string
    ) => {
      const audioDur = audioRef.current && Number.isFinite(audioRef.current.duration) ? audioRef.current.duration : 0;
      const trackLengthSeconds = session.track.durationMs > 0 ? session.track.durationMs / 1000 : audioDur;
      const totalPlayedSeconds = playType === "start" ? 0 : getSessionPlayedSeconds(session);

      invoke("send_play", {
        event: {
          playId: session.playId,
          trackId: String(session.track.id),
          albumId: session.track.albumId ?? null,
          from: session.contextMeta.from,
          context: session.contextMeta.context,
          contextItem: session.contextMeta.contextItem ?? null,
          playlistKind: session.contextMeta.playlistKind ?? null,
          radioSessionId: null,
          batchId: null,
          playType,
          totalPlayedSeconds,
          endPositionSeconds: playType === "start" ? 0 : Math.max(0, endPositionSeconds),
          trackLengthSeconds: Math.max(0, trackLengthSeconds),
          addTracksToPlayerTime: session.addTracksToPlayerTime,
          startTimestamp: session.startTimestamp,
          maxPlayerStage: playType === "start" ? null : session.maxPlayerStage,
          seek: session.seek,
          pause: session.pause,
          isRepeated: false,
          changeReason: changeReason ?? null,
          isLivePlayableIndex: session.contextMeta.context === "radio",
        },
      }).catch((err) => { console.error("send_play failed:", err); });
    },
    [getSessionPlayedSeconds]
  );

  const finishActivePlaySession = useCallback(
    (changeReason: "finish" | "skip" | "dislike" | "back_skip" | "other_track", positionSec?: number) => {
      const session = playSessionRef.current;
      if (!session || session.ended) return;

      session.ended = true;
      if (session.playingSinceMs !== null) {
        session.totalPlayedMs += Math.max(0, performance.now() - session.playingSinceMs);
        session.playingSinceMs = null;
      }

      const endPos =
        positionSec !== undefined
          ? positionSec
          : audioRef.current && Number.isFinite(audioRef.current.currentTime)
          ? audioRef.current.currentTime
          : 0;

      dispatchPlay(session, "end", endPos, changeReason);
    },
    [dispatchPlay]
  );

  const startNewPlaySession = useCallback(
    (track: Track, contextMeta: PlayContextMeta) => {
      if (playSessionRef.current && !playSessionRef.current.ended) {
        finishActivePlaySession("other_track");
      }

      const playId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

      const addTracksToPlayerTime = `${Math.random().toString().slice(2)}-${Math.ceil(Date.now() / 1000)}`;

      const session: ActivePlaySession = {
        playId,
        track,
        addTracksToPlayerTime,
        contextMeta,
        startTimestamp: null,
        maxPlayerStage: "prepare",
        seek: false,
        pause: false,
        totalPlayedMs: 0,
        playingSinceMs: null,
        partialSent: false,
        nextPeriodicSec: 30,
        ended: false,
      };

      playSessionRef.current = session;
      dispatchPlay(session, "start", 0);
    },
    [dispatchPlay, finishActivePlaySession]
  );

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handlePlaying = () => {
      const activeTrack = currentTrackRef.current;
      if (!activeTrack || !isEventForTrack(audio.dataset.trackId, activeTrack.id)) return;
      delete audio.dataset.switching;
      consecutiveErrorsRef.current = 0;
      trackRetryTrackIdRef.current = null;
      setIsPlaying(true);

      if (pendingRestoreSeekRef.current !== null && playIntentRef.current) {
        applyPendingRestoreSeek();
      }

      const session = playSessionRef.current;
      if (!session || session.ended || String(session.track.id) !== String(activeTrack.id)) return;

      if (!session.startTimestamp) {
        session.startTimestamp = new Date().toISOString();
      }
      session.maxPlayerStage = "play";
      if (session.playingSinceMs === null) {
        session.playingSinceMs = performance.now();
      }
    };

    const handlePause = () => {
      const activeTrack = currentTrackRef.current;
      if (!activeTrack || !isEventForTrack(audio.dataset.trackId, activeTrack.id)) return;
      if (pendingRestoreSeekRef.current === null) {
        persistSnapshot(audio.currentTime);
      }

      const session = playSessionRef.current;
      if (!session || session.ended || String(session.track.id) !== String(activeTrack.id)) return;

      if (session.playingSinceMs !== null) {
        session.totalPlayedMs += Math.max(0, performance.now() - session.playingSinceMs);
        session.playingSinceMs = null;
      }

      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      if (!audio.ended && Math.abs(audio.currentTime - dur) > 0.2) {
        session.pause = true;
      }
    };

    const handleSeeked = () => {
      const activeTrack = currentTrackRef.current;
      if (!activeTrack || !isEventForTrack(audio.dataset.trackId, activeTrack.id)) return;

      const target = pendingRestoreSeekRef.current;

      if (target !== null) {
        const dur = resolveDuration(audio.duration, activeTrack.durationMs);
        const clamped = dur > 0
          ? Math.min(target, Math.max(0, dur - 0.5))
          : target;

        if (audio.seeking || Math.abs(audio.currentTime - clamped) > 1.5) {
          return;
        }

        if (!playIntentRef.current) return;

        pendingRestoreSeekRef.current = null;
        restoreAttemptRef.current = 0;
        restoreLastAttemptRef.current = -Infinity;

        setCurrentTime(audio.currentTime);
        setDuration(dur);
        persistSnapshot(audio.currentTime);

        invoke("update_mpris_position", {
          positionMs: Math.round(audio.currentTime * 1000),
          seeked: true,
        }).catch(() => {});

        return;
      }

      if (audio.dataset.switching === "1") return;

      setCurrentTime(audio.currentTime);
      setDuration(resolveDuration(audio.duration, activeTrack.durationMs));
      persistSnapshot(audio.currentTime);

      invoke("update_mpris_position", {
        positionMs: Math.round(audio.currentTime * 1000),
        seeked: true,
      }).catch(() => {});

      const session = playSessionRef.current;
      if (session && !session.ended && String(session.track.id) === String(activeTrack.id) && audio.currentTime > 0.5) {
        session.seek = true;
      }
    };

    const persistSnapshot = (timeSec: number) => {
      const activeTrack = currentTrackRef.current;
      if (!activeTrack) return;
      writeSavedPlayback({
        track: activeTrack,
        queue: isWaveModeRef.current ? waveQueueRef.current : queueRef.current,
        queueIndex: isWaveModeRef.current ? waveIndexRef.current : queueIndexRef.current,
        isWaveMode: isWaveModeRef.current,
      waveSeeds: waveSeedsRef.current,
        sourceTitle: playbackSourceTitle,
        currentTime: timeSec,
        repeat: repeatRef.current,
        shuffle: shuffleRef.current,
        playContext: playContextRef.current,
      });
    };

    const applyPendingRestoreSeek = () => {
      const activeTrack = currentTrackRef.current;
      if (!activeTrack || !isEventForTrack(audio.dataset.trackId, activeTrack.id)) return;

      const target = pendingRestoreSeekRef.current;
      if (target === null) return;
      if (audio.readyState < HAVE_CURRENT_DATA) return;
      if (audio.seeking) return;

      const resolvedDur = resolveDuration(audio.duration, activeTrack.durationMs);
      const clamped = resolvedDur > 0
        ? Math.min(target, Math.max(0, resolvedDur - 0.5))
        : target;

      setDuration(resolvedDur);

      const difference = Math.abs(audio.currentTime - clamped);

      if (difference <= 0.35) {
        if (!playIntentRef.current) return;

        pendingRestoreSeekRef.current = null;
        restoreAttemptRef.current = 0;
        restoreLastAttemptRef.current = -Infinity;

        setCurrentTime(audio.currentTime);

        invoke("update_mpris_position", {
          positionMs: Math.round(audio.currentTime * 1000),
          seeked: true,
        }).catch(() => {});

        return;
      }

      const now = performance.now();

      if (now - restoreLastAttemptRef.current < 120) return;

      if (!playIntentRef.current && restoreAttemptRef.current >= 1) return;

      if (restoreAttemptRef.current >= 4) {
        if (playIntentRef.current && !audio.paused) {
          pendingRestoreSeekRef.current = null;
          setCurrentTime(audio.currentTime);
        }
        return;
      }

      restoreAttemptRef.current += 1;
      restoreLastAttemptRef.current = now;

      try {
        audio.currentTime = clamped;
      } catch {}
    };

    const handleLoadedMetadata = () => {
      const activeTrack = currentTrackRef.current;
      if (!activeTrack || !isEventForTrack(audio.dataset.trackId, activeTrack.id)) return;

      const resolvedDur = resolveDuration(audio.duration, activeTrack.durationMs);
      setDuration(resolvedDur);

      if (pendingRestoreSeekRef.current !== null) {
        restoreAttemptRef.current = 0;
        restoreLastAttemptRef.current = -Infinity;
        return;
      }

      setCurrentTime(audio.currentTime);
    };

    const handleTime = () => {
      const activeTrack = currentTrackRef.current;
      if (!activeTrack) return;

      if (!isEventForTrack(audio.dataset.trackId, activeTrack.id)) return;
      if (audio.dataset.switching === "1") return;

      if (pendingRestoreSeekRef.current !== null) {
        if (playIntentRef.current && !audio.paused) {
          applyPendingRestoreSeek();
        }
        if (pendingRestoreSeekRef.current !== null) return;
      }

      setCurrentTime(audio.currentTime);
      setDuration(resolveDuration(audio.duration, activeTrack.durationMs));
      const nowPerf = performance.now();
      if (nowPerf - lastMprisPosSentRef.current >= 500) {
        lastMprisPosSentRef.current = nowPerf;
        invoke("update_mpris_position", {
          positionMs: Math.round(audio.currentTime * 1000),
          seeked: false,
        }).catch(() => {});
      }
      if (nowPerf - lastSavedTimeRef.current >= 1000) {
        lastSavedTimeRef.current = nowPerf;
        persistSnapshot(audio.currentTime);
      }

      const session = playSessionRef.current;
      if (!session || session.ended || String(session.track.id) !== String(activeTrack.id)) return;

      if (!audio.paused && session.playingSinceMs === null) {
        if (!session.startTimestamp) {
          session.startTimestamp = new Date().toISOString();
        }
        session.maxPlayerStage = "play";
        session.playingSinceMs = performance.now();
      }



      const playedSec = getSessionPlayedSeconds(session);
      const shouldPartial = !session.partialSent && playedSec >= 30.1;
      const shouldPeriodic = playedSec >= session.nextPeriodicSec;

      if (shouldPartial || shouldPeriodic) {
        if (shouldPartial) {
          session.partialSent = true;
        }
        if (shouldPeriodic) {
          while (playedSec >= session.nextPeriodicSec) {
            session.nextPeriodicSec += 30;
          }
        }
        dispatchPlay(session, "playing", audio.currentTime, "in_progress");
      }
    };

    const handleEnd = () => {
      const activeTrack = currentTrackRef.current;
      if (!isEventForTrack(audio.dataset.trackId, activeTrack?.id)) return;

      const endPos = Number.isFinite(audio.duration) ? audio.duration : audio.currentTime;
      finishActivePlaySession("finish", endPos);

      if (repeatRef.current) {
        if (activeTrack) {
          startNewPlaySession(activeTrack, playContextRef.current);
        }
        audio.currentTime = 0;
        setCurrentTime(0);
        audio.play().catch(() => {});
      } else {
        handleNextTrack(false);
      }
    };

    const handleVol = () => {
      if (isDraggingVolRef.current || !audio.currentSrc) return;
      const linearVal = Math.round(Math.cbrt(audio.volume) * 100);
      const clampedVal = Math.min(100, Math.max(0, linearVal));
      setVolume(clampedVal);
      localStorage.setItem("wyandexmusic_volume", String(clampedVal));
    };

    audio.connect();
    const handleStatePlay = () => {
      if (!isEventForTrack(audio.dataset.trackId, currentTrackRef.current?.id)) return;
      setIsPlaying(true);
    };
    const handleStatePause = () => {
      if (audio.ended || audio.dataset.switching === "1") return;
      if (!isEventForTrack(audio.dataset.trackId, currentTrackRef.current?.id)) return;
      if (audio.readyState === 0 && audio.networkState === NETWORK_LOADING) return;
      setIsPlaying(false);
    };
    const handleStateCanPlay = () => {
      delete audio.dataset.switching;
    };
    audio.addEventListener("play", handleStatePlay);
    audio.addEventListener("playing", handlePlaying);
    audio.addEventListener("pause", handleStatePause);
    audio.addEventListener("pause", handlePause);
    const handleBeforeUnload = () => {
      persistSnapshot(pendingRestoreSeekRef.current ?? audio.currentTime);
    };

    audio.addEventListener("timeupdate", handleTime);
    audio.addEventListener("seeked", handleSeeked);
    audio.addEventListener("loadedmetadata", handleLoadedMetadata);
    audio.addEventListener("canplay", handleStateCanPlay);
    audio.addEventListener("canplay", applyPendingRestoreSeek);
    audio.addEventListener("ended", handleEnd);
    audio.addEventListener("volumechange", handleVol);
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      audio.removeEventListener("play", handleStatePlay);
      audio.removeEventListener("playing", handlePlaying);
      audio.removeEventListener("pause", handleStatePause);
      audio.removeEventListener("pause", handlePause);
      audio.removeEventListener("timeupdate", handleTime);
      audio.removeEventListener("seeked", handleSeeked);
      audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
      audio.removeEventListener("canplay", handleStateCanPlay);
      audio.removeEventListener("canplay", applyPendingRestoreSeek);
      audio.removeEventListener("ended", handleEnd);
      audio.removeEventListener("volumechange", handleVol);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      audio.disconnect();
    };
  }, [dispatchPlay, finishActivePlaySession, getSessionPlayedSeconds, startNewPlaySession, playbackSourceTitle]);

  const replenishWaveQueue = useCallback(async (activeTrack?: Track) => {
    if (waveStartingRef.current) return;
    if (waveFetchPromiseRef.current) {
      return waveFetchPromiseRef.current;
    }

    const generation = waveGenerationRef.current;
    const isCurrent = () => generation === waveGenerationRef.current;
    const trackId = activeTrack?.id ?? waveTrackRef.current?.id;

    const promise = (async () => {
      try {
        let response: WaveResponse;

        try {
          response = await invoke<WaveResponse>("get_next_wave_tracks", {
            recentTrackIds: trackId ? [String(trackId)] : [],
          });
        } catch (error) {
          if (!isCurrent()) return;
          if (!String(error).includes("No active rotor session")) {
            throw error;
          }

          response = await invoke<WaveResponse>("start_wave_session", {
            seeds: waveSeedsRef.current,
          });
        }

        if (!isCurrent()) return;

        const batch = response.sequence.map(({ track }) => track);
        if (batch.length === 0) return;

        const seen = sessionSeenIdsRef.current;

        if (seen.size > 500) {
          seen.clear();
          for (const track of waveQueueRef.current.slice(-50)) {
            seen.add(String(track.id));
          }
        }

        const unique = new Map<string, Track>();

        for (const track of batch) {
          const id = String(track.id);
          if (id !== String(trackId)) {
            unique.set(id, track);
          }
        }

        let fresh = [...unique.values()].filter(
          (track) => !seen.has(String(track.id))
        );

        if (fresh.length === 0) {
          fresh = [...unique.values()];
        }

        if (fresh.length === 0) return;

        for (const track of fresh) {
          seen.add(String(track.id));
        }

        const updated = [...waveQueueRef.current, ...fresh];
        waveQueueRef.current = updated;
        setWaveQueue(updated);

        if (isWaveModeRef.current) {
          queueRef.current = updated;
          setQueue(updated);
        }
      } catch (error) {
        if (isCurrent()) {
          console.error("Wave queue update failed:", error);
        }
      }
    })();

    waveFetchPromiseRef.current = promise;

    try {
      await promise;
    } finally {
      if (waveFetchPromiseRef.current === promise) {
        waveFetchPromiseRef.current = null;
      }
    }
  }, []);
  const prefetchUpcoming = useCallback((list: Track[], baseIdx: number) => {
    prefetchRunIdRef.current += 1;
    const runId = prefetchRunIdRef.current;

    if (prefetchTimerRef.current !== null) {
      window.clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = null;
    }

    const selected = list[baseIdx];
    if (!selected) return;

    const lyricsBatch: Track[] = [selected];
    if (list[baseIdx + 1]) lyricsBatch.push(list[baseIdx + 1]);
    if (baseIdx > 0 && list[baseIdx - 1]) lyricsBatch.push(list[baseIdx - 1]);
    for (let offset = 2; offset <= LYRICS_PREFETCH_AHEAD_COUNT; offset++) {
      const candidate = list[baseIdx + offset];
      if (!candidate) break;
      lyricsBatch.push(candidate);
    }
    enqueueLyricsPrefetch(lyricsBatch);

    const generation = waveGenerationRef.current;

    const isStillValid = () =>
      runId === prefetchRunIdRef.current &&
      generation === waveGenerationRef.current &&
      String(currentTrackRef.current?.id) === String(selected.id);

    prefetchTimerRef.current = window.setTimeout(() => {
      prefetchTimerRef.current = null;
      if (!isStillValid()) return;

      const activeList = isWaveModeRef.current
        ? waveQueueRef.current
        : queueRef.current;

      const activeIndex = isWaveModeRef.current
        ? waveIndexRef.current
        : queueIndexRef.current;

      const upcoming: Track[] = [];
      const seen = new Set<string>([String(selected.id)]);
      const tryAdd = (candidate: Track | undefined) => {
        if (!candidate) return;
        const cid = String(candidate.id);
        if (seen.has(cid)) return;
        seen.add(cid);
        upcoming.push(candidate);
      };
      tryAdd(activeList[activeIndex + 1]);
      if (activeIndex > 0) {
        tryAdd(activeList[activeIndex - 1]);
      }
      for (let offset = 2; offset <= PREFETCH_AHEAD_COUNT; offset++) {
        const candidate = activeList[activeIndex + offset];
        if (!candidate) break;
        tryAdd(candidate);
      }
      if (upcoming.length === 0) return;

      const quality = "lossless";

      const firstCover = coverUrlOf(upcoming[0].coverUri, 600);
      if (firstCover) {
        const image = new Image();
        image.decoding = "async";
        image.fetchPriority = "low";
        image.src = firstCover;
      }

      void (async () => {
        for (let i = 0; i < upcoming.length; i++) {
          if (!isStillValid()) return;
          const next = upcoming[i];
          await invoke("prefetch_track", {
            trackId: next.id,
            quality,
          }).catch((error) => {
            console.error("Audio prefetch failed:", error);
          });
          if (i + 1 < upcoming.length) {
            await new Promise((r) => window.setTimeout(r, PREFETCH_STEP_GAP_MS));
          }
        }
      })();
    }, PREFETCH_DELAY_MS);
  }, [enqueueLyricsPrefetch]);

  const recordTrackToHistory = (track: Track) => {
    try {
      const raw = localStorage.getItem("wyandexmusic_history");
      const list: Track[] = raw ? JSON.parse(raw) : [];
      const filtered = list.filter((t) => String(t.id) !== String(track.id));
      const updated = [track, ...filtered].slice(0, 100);
      localStorage.setItem("wyandexmusic_history", JSON.stringify(updated));
    } catch {}
  };

  const handlePlayTrack = (
    track: Track,
    fromQueue?: Track[],
    fromWave = false,
    sourceTitle?: string | null,
    forcedIndex?: number,
    contextMeta?: PlayContextMeta
  ) => {
    if (!fromQueue || fromQueue.length === 0) return;
    waitingAdvanceRef.current = null;

    advanceGenerationRef.current += 1;

    if (!fromWave || waveStartingRef.current) {
      invalidateWaveRequests();
    }

    setWaveLoading(false);
    setWaveError("");

    const resolvedMeta =
      contextMeta ?? (fromWave ? RADIO_PLAY_CONTEXT : DEFAULT_PLAY_CONTEXT);
    playContextRef.current = resolvedMeta;

    const targetIndex = forcedIndex !== undefined
      ? forcedIndex
      : fromQueue.findIndex((t) => String(t.id) === String(track.id));

    pendingRestoreSeekRef.current = null;
    playIntentRef.current = true;
    consecutiveErrorsRef.current = 0;
    trackRetryTrackIdRef.current = null;
    setCurrentTrack(track);
    setIsPlaying(true);
    const safeTargetIdx = syncQueueState(
      fromQueue,
      targetIndex !== -1 ? targetIndex : 0,
      fromWave,
      fromWave ? track : undefined
    );
    setIsWaveMode(fromWave);
    setCurrentTime(0);
    setDuration(track.durationMs > 0 ? track.durationMs / 1000 : 0);
    setPlaybackSourceTitle(sourceTitle || null);

    recordTrackToHistory(track);
    startNewPlaySession(track, resolvedMeta);

    if (fromWave) {
      invoke("send_rotor_feedback", {
        eventType: "trackStarted",
        trackId: String(track.id),
        playedSeconds: 0.0,
      }).catch((err) => { console.error("send_rotor_feedback failed:", err); });

      const remaining = fromQueue.length - (waveIndexRef.current + 1);
      if (remaining <= WAVE_REFILL_THRESHOLD) {
        replenishWaveQueue(track);
      }
    }

    prefetchUpcoming(fromQueue, safeTargetIdx);
  };

  const startWaveSession = useCallback(async (
    seeds?: string[],
    initialTrack?: Track,
    sourceLabel?: string | null,
    fallbackQueue?: Track[]
  ) => {
    invalidateWaveRequests();

    const generation = waveGenerationRef.current;
    const isCurrent = () => generation === waveGenerationRef.current;
    const resolvedSeeds = seeds?.length ? [...seeds] : ["user:onyourwave"];

    waveStartingRef.current = true;

    setWaveLoading(true);
    setWaveError("");

    const meta: PlayContextMeta = {
      context: "radio",
      contextItem: resolvedSeeds[0],
      from: initialTrack
        ? "desktop-artist_screen-radio-track"
        : "desktop-main_screen-radio-default",
    };

    try {
      const response = await invoke<WaveResponse>("start_wave_session", {
        seeds: resolvedSeeds,
      });

      if (!isCurrent()) return;

      const unique = new Map<string, Track>();

      if (initialTrack) {
        unique.set(String(initialTrack.id), initialTrack);
      }

      for (const { track } of response.sequence) {
        const id = String(track.id);
        if (!unique.has(id)) {
          unique.set(id, track);
        }
      }

      const tracks = [...unique.values()];

      if (tracks.length === 0) {
        throw new Error("Empty wave response");
      }

      waveSeedsRef.current = resolvedSeeds;
      sessionSeenIdsRef.current = new Set(unique.keys());
      waveQueueRef.current = tracks;
      waveIndexRef.current = 0;
      waveTrackRef.current = tracks[0];
      waveStartingRef.current = false;

      setWaveQueue(tracks);

      handlePlayTrack(
        tracks[0],
        tracks,
        true,
        sourceLabel ?? null,
        0,
        meta
      );
    } catch (error) {
      if (!isCurrent()) return;

      waveStartingRef.current = false;

      if (String(error).includes("Wave session superseded")) {
        return;
      }

      console.error("Wave startup failed:", error);

      if (initialTrack) {
        const rest = (fallbackQueue ?? []).filter(
          (track) => String(track.id) !== String(initialTrack.id)
        );

        handlePlayTrack(
          initialTrack,
          [initialTrack, ...rest],
          false,
          sourceLabel ?? null,
          0,
          DEFAULT_PLAY_CONTEXT
        );
      } else {
        setWaveError("Не удалось запустить волну");
      }
    } finally {
      if (isCurrent()) {
        waveStartingRef.current = false;
        setWaveLoading(false);
      }
    }
  }, [invalidateWaveRequests]);

  const captureNavigation = useCallback((): NavigationSnapshot => ({
    view: currentView,
    expanded: isPlayerExpanded,
    artistId: selectedArtistId,
    albumId: selectedAlbumId,
    liked: currentView === "liked"
      ? likedNavigationRef.current?.capture()
      : undefined,
    search: currentView === "search"
      ? searchNavigationRef.current?.capture()
      : undefined,
    album: currentView === "album"
      ? albumNavigationRef.current?.capture()
      : undefined,
    artist: currentView === "artist"
      ? artistNavigationRef.current?.capture()
      : undefined,
    playlists: currentView === "playlists"
      ? playlistsNavigationRef.current?.capture()
      : undefined,
    history: currentView === "history"
      ? historyNavigationRef.current?.capture()
      : undefined,
    player: isPlayerExpanded
      ? playerRef.current?.captureNavigation()
      : undefined,
  }), [currentView, isPlayerExpanded, selectedArtistId, selectedAlbumId]);

  const restoreNavigation = useCallback((snapshot: NavigationSnapshot) => {
    setLikedInitialNavigation(snapshot.view === "liked" ? snapshot.liked : undefined);
    setPlaylistsInitialNavigation(
      snapshot.view === "playlists" ? snapshot.playlists : undefined
    );
    setHistoryInitialNavigation(
      snapshot.view === "history" ? snapshot.history : undefined
    );
    setSearchInitialNavigation(snapshot.view === "search" ? snapshot.search : undefined);
    setAlbumInitialNavigation(
      snapshot.view === "album" && snapshot.album?.albumId === snapshot.albumId
        ? snapshot.album
        : undefined
    );
    setArtistInitialNavigation(
      snapshot.view === "artist" && snapshot.artist?.artistId === snapshot.artistId
        ? snapshot.artist
        : undefined
    );

    if (snapshot.view === "search" && snapshot.search) {
      setSearchQuery(snapshot.search.query);
    }
    setSelectedArtistId(snapshot.artistId);
    setSelectedAlbumId(snapshot.albumId);
    setCurrentView(snapshot.view);

    if (snapshot.expanded) {
      playerRef.current?.restoreExpanded(snapshot.player);
    } else {
      playerRef.current?.closeExpanded();
    }
  }, []);

  const navigateToView = useCallback((view: View, id?: number) => {
    if ((view === "artist" || view === "album") &&
        (id === undefined || !Number.isFinite(id) || id <= 0)) return;

    const current = captureNavigation();

    const samePage =
      current.view === view &&
      (view !== "artist" || current.artistId === id) &&
      (view !== "album" || current.albumId === id);

    if (samePage && !current.expanded) return;

    navigationBackRef.current = [
      ...navigationBackRef.current,
      current,
    ].slice(-NAVIGATION_HISTORY_LIMIT);

    navigationForwardRef.current = [];

    restoreNavigation({
      view,
      expanded: false,
      artistId: view === "artist" ? id ?? null : null,
      albumId: view === "album" ? id ?? null : null,
    });
  }, [captureNavigation, restoreNavigation]);

  const goBack = useCallback((): boolean => {
    const current = captureNavigation();

    if (current.expanded) {
      navigationForwardRef.current = [
        ...navigationForwardRef.current,
        current,
      ].slice(-NAVIGATION_HISTORY_LIMIT);

      playerRef.current?.closeExpanded();
      return true;
    }

    const previous = navigationBackRef.current[navigationBackRef.current.length - 1];
    if (!previous) return false;

    navigationBackRef.current = navigationBackRef.current.slice(0, -1);
    navigationForwardRef.current = [
      ...navigationForwardRef.current,
      current,
    ].slice(-NAVIGATION_HISTORY_LIMIT);

    restoreNavigation(previous);
    return true;
  }, [captureNavigation, restoreNavigation]);

  const handleNavigateForward = useCallback((): boolean => {
    const next = navigationForwardRef.current[navigationForwardRef.current.length - 1];
    if (!next) return false;

    const current = captureNavigation();

    const restoringOverlay =
      next.expanded &&
      !current.expanded &&
      current.view === next.view &&
      current.artistId === next.artistId &&
      current.albumId === next.albumId;

    if (!restoringOverlay) {
      navigationBackRef.current = [
        ...navigationBackRef.current,
        current,
      ].slice(-NAVIGATION_HISTORY_LIMIT);
    }

    navigationForwardRef.current = navigationForwardRef.current.slice(0, -1);

    if (restoringOverlay) {
      playerRef.current?.restoreExpanded(next.player);
    } else {
      restoreNavigation(next);
    }
    return true;
  }, [captureNavigation, restoreNavigation]);

  const handleDropToWave = () => {
    navigateToView("wave");
    void startWaveSession();
  };
  const handlePlayPause = useCallback(() => {
    likedPlaybackIntentRef.current += 1;
    const audio = audioRef.current;
    if (!audio) return;

    if (loadingTrackRef.current && playIntentRef.current) {
      playIntentRef.current = false;
      setIsPlaying(false);
      return;
    }

    if (!audio.paused && !audio.ended && !loadingTrackRef.current) {
      lastPausedAtRef.current = performance.now();
      playIntentRef.current = false;
      setIsPlaying(false);
      audio.pause();
      return;
    }

    playIntentRef.current = true;
    setIsPlaying(true);

    if (!playSessionRef.current && currentTrackRef.current) {
      startNewPlaySession(currentTrackRef.current, playContextRef.current);
      const activeList = isWaveModeRef.current ? waveQueueRef.current : queueRef.current;
      const activeIdx = isWaveModeRef.current ? waveIndexRef.current : queueIndexRef.current;
      prefetchUpcoming(activeList, activeIdx);
    }

    if (loadingTrackRef.current) return;

    const hasSource = Boolean(audio.getAttribute("src"));
    const hasError = Boolean(audio.error);
    const noSource = audio.networkState === NETWORK_NO_SOURCE;

    if (!hasSource || hasError || noSource) {
      playerRef.current?.retryLoad(true);
      return;
    }

    if (
      pendingRestoreSeekRef.current !== null &&
      audio.readyState >= HAVE_CURRENT_DATA &&
      !audio.seeking
    ) {
      const target = pendingRestoreSeekRef.current;
      const dur = resolveDuration(audio.duration, currentTrackRef.current?.durationMs ?? 0);
      const clamped = dur > 0 ? Math.min(target, Math.max(0, dur - 0.5)) : target;

      if (Math.abs(audio.currentTime - clamped) > 0.25) {
        restoreAttemptRef.current = 1;
        restoreLastAttemptRef.current = performance.now();

        try {
          audio.currentTime = clamped;
        } catch {}
      }
    }

    const requestedTrackId = currentTrackRef.current?.id;
    const requestedSource = audio.getAttribute("src");

    const resumeAudio = () => {
      if (!playIntentRef.current || loadingTrackRef.current) return;
      if (requestedTrackId !== currentTrackRef.current?.id) return;
      if (requestedSource !== audio.getAttribute("src")) return;
      audio.play().catch((err) => {
        if (err?.name === "AbortError") return;
        if (!playIntentRef.current || loadingTrackRef.current) return;
        if (requestedTrackId !== currentTrackRef.current?.id) return;
        if (requestedSource !== audio.getAttribute("src")) return;
        playerRef.current?.retryLoad(true);
      });
    };

    if (navigator.userAgent.includes("Linux") && lastInAppVolumeAtRef.current <= lastPausedAtRef.current) {
      void invoke<number | null>("get_system_stream_volume")
        .then((sysVol) => {
          if (typeof sysVol === "number" && Number.isFinite(sysVol)) {
            const clamped = Math.min(100, Math.max(0, Math.round(sysVol)));
            setVolume(clamped);
            localStorage.setItem("wyandexmusic_volume", String(clamped));
            audio.volume = Math.pow(clamped / 100, 3);
          }
        })
        .catch(() => {})
        .finally(resumeAudio);
    } else {
      resumeAudio();
    }
  }, [prefetchUpcoming, startNewPlaySession]);

  const advanceTrack = useCallback(async (reason: "skip" | "finish" | "dislike" | "error") => {
    if (waveStartingRef.current) return;
    if (waitingAdvanceRef.current !== null) return;
    const advanceGeneration = ++advanceGenerationRef.current;
    const waveGeneration = waveGenerationRef.current;
    const currentQ = isWaveModeRef.current ? waveQueueRef.current : queueRef.current;
    const currentIdx = isWaveModeRef.current ? waveIndexRef.current : queueIndexRef.current;
    const activeTrack = currentTrackRef.current;

    if (currentQ.length === 0) return;

    if (activeTrack) {
      const playedSeconds = audioRef.current ? audioRef.current.currentTime : 0;
      if (isWaveModeRef.current && reason !== "error") {
        invoke("send_rotor_feedback", {
          eventType: reason === "finish" ? "trackFinished" : reason,
          trackId: String(activeTrack.id),
          playedSeconds,
        }).catch((err) => { console.error("send_rotor_feedback failed:", err); });
      }
      finishActivePlaySession(reason === "error" ? "other_track" : reason, playedSeconds);
    }

    let nextIndex: number;
    if (shuffleRef.current && !isWaveModeRef.current) {
      const availableIndices = currentQ
        .map((_, i) => i)
        .filter((i) => i !== currentIdx);

      if (availableIndices.length > 0) {
        nextIndex = availableIndices[Math.floor(Math.random() * availableIndices.length)];
      } else {
        nextIndex = (currentIdx + 1) % currentQ.length;
      }
    } else {
      if (isWaveModeRef.current) {
        nextIndex = currentIdx + 1;

        const remaining = waveQueueRef.current.length - (nextIndex + 1);
        if (remaining <= WAVE_REFILL_THRESHOLD) {
          replenishWaveQueue(activeTrack || undefined);
        }

        if (nextIndex >= waveQueueRef.current.length) {
          setWaveLoading(true);
          waitingAdvanceRef.current = advanceGeneration;


          try {
            await replenishWaveQueue(activeTrack || undefined);
          } finally {
            if (waitingAdvanceRef.current === advanceGeneration) {
              waitingAdvanceRef.current = null;
            }
          }



          if (
            advanceGeneration !== advanceGenerationRef.current ||
            waveGeneration !== waveGenerationRef.current ||
            !isWaveModeRef.current
          ) {
            return;
          }

          setWaveLoading(false);
          if (nextIndex >= waveQueueRef.current.length) {
            playIntentRef.current = false;
            setIsPlaying(false);
            setWaveError("Не удалось получить следующие треки");
            return;
          }
        }
      } else {
        nextIndex = (currentIdx + 1) % currentQ.length;
      }
    }

    const currentList = isWaveModeRef.current ? waveQueueRef.current : currentQ;
    const nextTrack = currentList[nextIndex];
    if (!nextTrack) return;

    pendingRestoreSeekRef.current = null;
    playIntentRef.current = true;
    trackRetryTrackIdRef.current = null;
    const safeNextIdx = syncQueueState(
      currentList,
      nextIndex,
      isWaveModeRef.current,
      isWaveModeRef.current ? nextTrack : undefined
    );
    setCurrentTrack(nextTrack);
    setIsPlaying(true);
    setCurrentTime(0);
    setDuration(nextTrack.durationMs > 0 ? nextTrack.durationMs / 1000 : 0);
    recordTrackToHistory(nextTrack);

    const activeMeta = playContextRef.current;
    startNewPlaySession(nextTrack, activeMeta);

    if (isWaveModeRef.current) {
      waveIndexRef.current = safeNextIdx;
      waveTrackRef.current = nextTrack;

      invoke("send_rotor_feedback", {
        eventType: "trackStarted",
        trackId: String(nextTrack.id),
        playedSeconds: 0.0,
      }).catch((err) => { console.error("send_rotor_feedback failed:", err); });
    }

    prefetchUpcoming(currentList, nextIndex);
  }, [finishActivePlaySession, replenishWaveQueue, startNewPlaySession]);

  const handleNextTrack = useCallback((isManual = true) => {
    if (isManual && !allowTrackSwitch()) return;
    return advanceTrack(isManual ? "skip" : "finish");
  }, [advanceTrack, allowTrackSwitch]);

  const handleDislikeTrack = useCallback(() => {
    return advanceTrack("dislike");
  }, [advanceTrack]);

  const handlePrevTrack = useCallback(() => {
    if (waveStartingRef.current || !allowTrackSwitch()) return;
    waitingAdvanceRef.current = null;
    advanceGenerationRef.current += 1;
    setWaveLoading(false);
    const currentQ = isWaveModeRef.current ? waveQueueRef.current : queueRef.current;
    const currentIdx = isWaveModeRef.current ? waveIndexRef.current : queueIndexRef.current;

    if (currentQ.length === 0) return;
    if (audioRef.current && audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      setCurrentTime(0);
      return;
    }
    if (isWaveModeRef.current && currentIdx === 0) {
      return;
    }

    finishActivePlaySession("back_skip", audioRef.current?.currentTime ?? 0);

    const prevIndex = currentIdx === 0 ? currentQ.length - 1 : currentIdx - 1;
    const prevTrack = currentQ[prevIndex];
    if (!prevTrack) return;
    pendingRestoreSeekRef.current = null;

    playIntentRef.current = true;
    consecutiveErrorsRef.current = 0;
    trackRetryTrackIdRef.current = null;
    const safePrevIdx = syncQueueState(
      currentQ,
      prevIndex,
      isWaveModeRef.current,
      isWaveModeRef.current ? prevTrack : undefined
    );
    setCurrentTrack(prevTrack);
    setIsPlaying(true);
    setCurrentTime(0);
    setDuration(prevTrack.durationMs > 0 ? prevTrack.durationMs / 1000 : 0);
    recordTrackToHistory(prevTrack);

    const activeMeta = playContextRef.current;
    startNewPlaySession(prevTrack, activeMeta);

    prefetchUpcoming(currentQ, safePrevIdx);
  }, [allowTrackSwitch, finishActivePlaySession, prefetchUpcoming, startNewPlaySession]);

  const handleSeekSeconds = (secs: number) => {
    pendingRestoreSeekRef.current = null;
    if (audioRef.current) {
      audioRef.current.currentTime = secs;
      setCurrentTime(secs);
    }
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    lastInAppVolumeAtRef.current = performance.now();
    const val = Number(e.target.value);
    const norm = val / 100;
    setVolume(val);
    localStorage.setItem("wyandexmusic_volume", String(val));
    if (audioRef.current) {
      audioRef.current.volume = Math.pow(norm, 3);
    }
  };

  useEffect(() => {
    const unlistenPlayPause = listen("tray-play-pause", () => {
      handlePlayPause();
    });

    const unlistenNext = listen("tray-next", () => {
      handleNextTrack(true);
    });

    const unlistenPrev = listen("tray-prev", () => {
      handlePrevTrack();
    });

    const unlistenMprisPlay = listen("mpris-play", () => {
      if (audioRef.current?.paused) {
        handlePlayPause();
      }
    });

    const unlistenMprisPause = listen("mpris-pause", () => {
      if (audioRef.current && !audioRef.current.paused) {
        handlePlayPause();
      }
    });

    const unlistenMprisSeekRel = listen<number>("mpris-seek-relative", (ev) => {
      const el = audioRef.current;
      if (!el) return;
      const dur = Number.isFinite(el.duration) ? el.duration : 0;
      const target = Math.max(0, Math.min(dur > 0 ? dur : el.currentTime + ev.payload, el.currentTime + ev.payload));
      el.currentTime = target;
      setCurrentTime(target);
    });

    const unlistenMprisSetPos = listen<number>("mpris-set-position", (ev) => {
      const el = audioRef.current;
      if (!el) return;
      const dur = Number.isFinite(el.duration) ? el.duration : 0;
      const target = dur > 0 ? Math.max(0, Math.min(dur, ev.payload)) : Math.max(0, ev.payload);
      el.currentTime = target;
      setCurrentTime(target);
    });

    const unlistenMprisVol = listen<number>("mpris-set-volume", (ev) => {
      lastInAppVolumeAtRef.current = performance.now();
      const clamped = Math.min(100, Math.max(0, Math.round(ev.payload)));
      setVolume(clamped);
      localStorage.setItem("wyandexmusic_volume", String(clamped));
      if (audioRef.current) {
        audioRef.current.volume = Math.pow(clamped / 100, 3);
      }
    });

    return () => {
      unlistenPlayPause.then((fn) => fn());
      unlistenNext.then((fn) => fn());
      unlistenPrev.then((fn) => fn());
      unlistenMprisPlay.then((fn) => fn());
      unlistenMprisPause.then((fn) => fn());
      unlistenMprisSeekRel.then((fn) => fn());
      unlistenMprisSetPos.then((fn) => fn());
      unlistenMprisVol.then((fn) => fn());
    };
  }, [handlePlayPause, handleNextTrack, handlePrevTrack]);

  useEffect(() => {
    if (!currentTrack) {
      invoke("clear_mpris").catch(() => {});
      return;
    }
    lastMprisPosSentRef.current = 0;
    const artistNames = currentTrack.artists?.map((a) => a.name).join(", ") || "Неизвестный исполнитель";
    const artUrl = coverUrlOf(currentTrack.coverUri, 300) ?? null;
    writeSavedPlayback({
      track: currentTrack,
      queue: isWaveModeRef.current ? waveQueueRef.current : queueRef.current,
      queueIndex: isWaveModeRef.current ? waveIndexRef.current : queueIndexRef.current,
      isWaveMode: isWaveModeRef.current,
      waveSeeds: waveSeedsRef.current,
      sourceTitle: playbackSourceTitle,
      currentTime: pendingRestoreSeekRef.current ?? (audioRef.current?.currentTime || 0),
      repeat: repeatRef.current,
      shuffle: shuffleRef.current,
      playContext: playContextRef.current,
    });
    invoke("update_mpris_metadata", {
      trackId: String(currentTrack.id),
      title: currentTrack.title,
      artist: artistNames,
      artUrl,
      durationMs: currentTrack.durationMs || 0,
    }).catch(() => {});
    if (pendingRestoreSeekRef.current !== null) {
      invoke("update_mpris_position", {
        positionMs: Math.round(pendingRestoreSeekRef.current * 1000),
        seeked: true,
      }).catch(() => {});
    }
  }, [currentTrack?.id]);

  useEffect(() => {
    if (!currentTrack) return;
    writeSavedPlayback({
      track: currentTrack,
      queue: isWaveMode ? waveQueue : queue,
      queueIndex: isWaveMode ? waveIndexRef.current : queueIndex,
      isWaveMode,
      waveSeeds: waveSeedsRef.current,
      sourceTitle: playbackSourceTitle,
      currentTime: pendingRestoreSeekRef.current ?? (audioRef.current?.currentTime || 0),
      repeat,
      shuffle,
      playContext: playContextRef.current,
    });
  }, [repeat, shuffle, playbackSourceTitle, isWaveMode, queueIndex]);

  useEffect(() => {
    if (!currentTrack) return;
    invoke("update_mpris_playback", { isPlaying }).catch(() => {});
  }, [isPlaying, currentTrack?.id]);

  useEffect(() => {
    invoke("update_mpris_volume", { volume }).catch(() => {});
  }, [volume]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void preloadPlaylistsCache();
      void preloadHistoryCache();
      const list = isWaveModeRef.current ? waveQueueRef.current : queueRef.current;
      const idx = isWaveModeRef.current ? waveIndexRef.current : queueIndexRef.current;
      if (list.length > 0) prefetchUpcoming(list, idx);
    }, 600);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!navigator.userAgent.includes("Linux") || !currentTrack) return;

    let cancelled = false;
    let busy = false;
    let lastSeenSysVol: number | null = null;

    const poll = () => {
      if (cancelled || busy || document.hidden || isDraggingVolRef.current || performance.now() - lastInAppVolumeAtRef.current < 700) return;
      busy = true;
      void invoke<number | null>("get_system_stream_volume")
        .then((sysVol) => {
          if (cancelled || isDraggingVolRef.current) return;
          if (typeof sysVol !== "number" || !Number.isFinite(sysVol)) return;
          const clamped = Math.min(100, Math.max(0, Math.round(sysVol)));
          if (lastSeenSysVol === null) {
            lastSeenSysVol = clamped;
            return;
          }
          if (clamped === lastSeenSysVol) return;
          lastSeenSysVol = clamped;
          setVolume(clamped);
          localStorage.setItem("wyandexmusic_volume", String(clamped));
          if (audioRef.current) {
            audioRef.current.volume = Math.pow(clamped / 100, 3);
          }
        })
        .catch(() => {})
        .finally(() => {
          busy = false;
        });
    };

    const interval = window.setInterval(poll, 400);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [currentTrack?.id]);

  const handlePlayNext = useCallback((track: Track) => {
    likedPlaybackIntentRef.current += 1;
    const activeTrack = currentTrackRef.current;
    if (!activeTrack) {
      handlePlayTrack(track, [track], false, "Очередь", 0, DEFAULT_PLAY_CONTEXT);
      return;
    }
    const waveMode = isWaveModeRef.current;
    const list = waveMode ? waveQueueRef.current : queueRef.current;
    const idx = list.length === 0 ? 0 : Math.max(0, Math.min(list.length - 1, waveMode ? waveIndexRef.current : queueIndexRef.current));
    const head = list.slice(0, idx + 1);
    const tail = list.slice(idx + 1).filter((t) => String(t.id) !== String(track.id));
    const updated = [...head, track, ...tail];
    const safeIdx = syncQueueState(updated, idx, waveMode, activeTrack);
    prefetchUpcoming(updated, safeIdx);
    writeSavedPlayback({
      track: activeTrack,
      queue: updated,
      queueIndex: safeIdx,
      isWaveMode: waveMode,
      sourceTitle: playbackSourceTitle,
      currentTime: pendingRestoreSeekRef.current ?? (audioRef.current?.currentTime || 0),
      repeat: repeatRef.current,
      shuffle: shuffleRef.current,
      playContext: playContextRef.current,
      waveSeeds: waveSeedsRef.current,
    });
  }, [playbackSourceTitle, prefetchUpcoming, syncQueueState]);

  const handleAddToQueue = useCallback((track: Track) => {
    likedPlaybackIntentRef.current += 1;
    const activeTrack = currentTrackRef.current;
    if (!activeTrack) {
      handlePlayTrack(track, [track], false, "Очередь", 0, DEFAULT_PLAY_CONTEXT);
      return;
    }
    const waveMode = isWaveModeRef.current;
    const list = waveMode ? waveQueueRef.current : queueRef.current;
    const idx = list.length === 0 ? 0 : Math.max(0, Math.min(list.length - 1, waveMode ? waveIndexRef.current : queueIndexRef.current));
    const updated = [...list, track];
    const safeIdx = syncQueueState(updated, idx, waveMode, activeTrack);
    if (updated.length - safeIdx <= 6) {
      prefetchUpcoming(updated, safeIdx);
    }
    writeSavedPlayback({
      track: activeTrack,
      queue: updated,
      queueIndex: safeIdx,
      isWaveMode: waveMode,
      sourceTitle: playbackSourceTitle,
      currentTime: pendingRestoreSeekRef.current ?? (audioRef.current?.currentTime || 0),
      repeat: repeatRef.current,
      shuffle: shuffleRef.current,
      playContext: playContextRef.current,
      waveSeeds: waveSeedsRef.current,
    });
  }, [playbackSourceTitle, prefetchUpcoming, syncQueueState]);

  const handlePlayFromQueue = useCallback((index: number) => {
    const waveMode = isWaveModeRef.current;
    const list = waveMode ? waveQueueRef.current : queueRef.current;
    const target = list[index];
    if (!target) return;
    handlePlayTrack(
      target,
      list,
      waveMode,
      playbackSourceTitle,
      index,
      playContextRef.current
    );
  }, [playbackSourceTitle]);

  const handleRemoveFromQueue = useCallback((index: number) => {
    likedPlaybackIntentRef.current += 1;
    const activeTrack = currentTrackRef.current;
    if (!activeTrack) return;
    const waveMode = isWaveModeRef.current;
    const list = waveMode ? waveQueueRef.current : queueRef.current;
    const idx = waveMode ? waveIndexRef.current : queueIndexRef.current;
    if (index === idx || index < 0 || index >= list.length) return;
    const updated = list.filter((_, i) => i !== index);
    const nextIdx = index < idx ? idx - 1 : idx;
    const safeIdx = syncQueueState(updated, nextIdx, waveMode, activeTrack);
    prefetchUpcoming(updated, safeIdx);
    writeSavedPlayback({
      track: activeTrack,
      queue: updated,
      queueIndex: safeIdx,
      isWaveMode: waveMode,
      sourceTitle: playbackSourceTitle,
      currentTime: pendingRestoreSeekRef.current ?? (audioRef.current?.currentTime || 0),
      repeat: repeatRef.current,
      shuffle: shuffleRef.current,
      playContext: playContextRef.current,
      waveSeeds: waveSeedsRef.current,
    });
  }, [playbackSourceTitle, prefetchUpcoming, syncQueueState]);

  const handleCloseQueue = useCallback(() => {
    setIsQueueOpen(false);
  }, []);

  const handleClearUpcoming = useCallback(() => {
    likedPlaybackIntentRef.current += 1;
    const activeTrack = currentTrackRef.current;
    const waveMode = isWaveModeRef.current;
    const list = waveMode ? waveQueueRef.current : queueRef.current;
    if (list.length === 0) return;
    const rawIdx = waveMode ? waveIndexRef.current : queueIndexRef.current;
    const safeIdx = Math.max(0, Math.min(list.length - 1, rawIdx));
    const updated = list.slice(0, safeIdx + 1);
    syncQueueState(updated, safeIdx, waveMode, activeTrack ?? updated[safeIdx]);
    prefetchUpcoming(updated, safeIdx);
    if (activeTrack) {
      writeSavedPlayback({
        track: activeTrack,
        queue: updated,
        queueIndex: safeIdx,
        isWaveMode: waveMode,
        sourceTitle: playbackSourceTitle,
        currentTime: pendingRestoreSeekRef.current ?? (audioRef.current?.currentTime || 0),
        repeat: repeatRef.current,
        shuffle: shuffleRef.current,
        playContext: playContextRef.current,
        waveSeeds: waveSeedsRef.current,
      });
    }
  }, [playbackSourceTitle, prefetchUpcoming, syncQueueState]);

  const handleArtistClick = useCallback((artistId: number) => {
    if (!Number.isSafeInteger(artistId) || artistId <= 0) return;
    setIsQueueOpen(false);
    navigateToView("artist", artistId);
  }, [navigateToView]);

  const trackActionsValue = useMemo(
    () => ({
      playNext: handlePlayNext,
      addToQueue: handleAddToQueue,
      startTrackWave: (track: Track) =>
        startWaveSession([`track:${track.id}`], track, `По треку «${track.title}»`),
      openTrackMenu: (track: Track, x: number, y: number) =>
        setTrackMenu({ track, x, y }),
      openQueue: () => setIsQueueOpen(true),
      openArtist: handleArtistClick,
    }),
    [handlePlayNext, handleAddToQueue, startWaveSession, handleArtistClick]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyF") {
        e.preventDefault();
        navigateToView("search");
        setTimeout(() => {
          document.getElementById("search-view-input")?.focus();
        }, 40);
        return;
      }

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isInteractive =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        tag === "BUTTON" ||
        Boolean(target?.isContentEditable);
      if (isInteractive) return;

      if (e.code === "Space" && currentTrackRef.current) {
        e.preventDefault();
        handlePlayPause();
      } else if (e.code === "ArrowLeft" && currentTrackRef.current && audioRef.current) {
        e.preventDefault();
        const cur = pendingRestoreSeekRef.current ?? audioRef.current.currentTime;
        handleSeekSeconds(Math.max(0, cur - 5));
      } else if (e.code === "ArrowRight" && currentTrackRef.current && audioRef.current) {
        e.preventDefault();
        const cur = pendingRestoreSeekRef.current ?? audioRef.current.currentTime;
        const dur = resolveDuration(audioRef.current.duration, currentTrackRef.current.durationMs);
        const targetPos = dur > 0 ? Math.min(dur, cur + 5) : cur + 5;
        handleSeekSeconds(targetPos);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handlePlayPause, navigateToView]);

  const handleStreamError = useCallback(() => {
    const active = currentTrackRef.current;
    if (!active || !playIntentRef.current) {
      playIntentRef.current = false;
      setIsPlaying(false);
      return;
    }
    const activeId = String(active.id);
    if (trackRetryTrackIdRef.current !== activeId) {
      trackRetryTrackIdRef.current = activeId;
      playerRef.current?.retryLoad(playIntentRef.current);
      return;
    }
    consecutiveErrorsRef.current += 1;
    if (queueRef.current.length > 1 && consecutiveErrorsRef.current < 3) {
      void advanceTrack("error");
    } else {
      playIntentRef.current = false;
      setIsPlaying(false);
    }
  }, [advanceTrack]);

  const handleAlbumClick = (albumId: number) => {
    navigateToView("album", albumId);
  };

  const handleNavigateBack = () => {
    if (!goBack() && (currentView === "artist" || currentView === "album")) {
      setCurrentView("search");
    }
  };

  useEffect(() => {
    if (!trackMenu && !isQueueOpen && !isPlayerExpanded) return;

    const handleOverlayEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;

      event.preventDefault();
      event.stopPropagation();

      if (event.repeat) return;

      if (trackMenu) {
        setTrackMenu(null);
        return;
      }

      if (isQueueOpen) {
        setIsQueueOpen(false);
        return;
      }

      if (isPlayerExpanded) {
        playerRef.current?.closeExpanded();
      }
    };

    window.addEventListener("keydown", handleOverlayEscape, true);
    return () => window.removeEventListener("keydown", handleOverlayEscape, true);
  }, [trackMenu, isQueueOpen, isPlayerExpanded]);

  useEffect(() => {
    const handleMouseNavigation = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;

      event.preventDefault();
      event.stopPropagation();

      if (event.type !== "mousedown") return;

      if (event.button === 3) {
        if (trackMenu) {
          setTrackMenu(null);
          return;
        }

        if (isQueueOpen) {
          setIsQueueOpen(false);
          return;
        }

        goBack();
      } else if (!trackMenu && !isQueueOpen) {
        handleNavigateForward();
      }
    };

    window.addEventListener("mousedown", handleMouseNavigation, true);
    window.addEventListener("mouseup", handleMouseNavigation, true);
    window.addEventListener("auxclick", handleMouseNavigation, true);

    return () => {
      window.removeEventListener("mousedown", handleMouseNavigation, true);
      window.removeEventListener("mouseup", handleMouseNavigation, true);
      window.removeEventListener("auxclick", handleMouseNavigation, true);
    };
  }, [goBack, handleNavigateForward, trackMenu, isQueueOpen]);

  const handleStreamErrorRef = useRef(handleStreamError);
  handleStreamErrorRef.current = handleStreamError;
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onErr = () => {
      const active = currentTrackRef.current;
      if (!active || !isEventForTrack(audio.dataset.trackId, active.id)) return;
      delete audio.dataset.switching;
      handleStreamErrorRef.current();
    };
    audio.addEventListener("error", onErr);
    return () => {
      audio.removeEventListener("error", onErr);
    };
  }, []);

  return (
    <TrackActionsProvider value={trackActionsValue}>

    <div className="flex h-screen w-screen bg-[var(--bg-primary)] overflow-hidden select-none relative" style={{ "--aura-c1": activeAuraColors.c1, "--aura-c2": activeAuraColors.c2, "--aura-c3": activeAuraColors.c3 } as React.CSSProperties}>


    <AuraBackground
    colors={activeAuraColors}
    isPlaying={isPlaying}
    position="center"
    brightness={effectiveAuraBrightness}
    glowEnabled={effectiveGlowEnabled}
    cosmosEnabled={effectiveCosmosEnabled}
    isIdle={isWaveIdle}
    transitionDuration={transitionDuration}
    animSpeed={animSpeed}
    />

    <div className="flex-1 flex flex-col h-full w-full overflow-hidden relative">
    <div className="flex-1 flex flex-row h-full w-full overflow-hidden relative">
    <div className={`h-full flex-shrink-0 transition-all duration-400 ease-[cubic-bezier(0.22,1,0.36,1)] ${isPlayerExpanded ? "opacity-0 scale-[0.97] pointer-events-none" : "opacity-100 scale-100"}`}>
    <Sidebar
    currentView={currentView}
    onViewChange={(v) => navigateToView(v)}
    />
    </div>

    <div className="flex-1 flex flex-col h-full min-w-0 overflow-hidden relative">
    {!isPlayerExpanded && (
      <div className="absolute top-2.5 right-3.5 z-40 flex items-center pointer-events-auto">
      <WindowControls />
      </div>
    )}

    <div data-tauri-drag-region className="absolute top-0 left-0 right-16 h-10 z-30" />

    <main ref={mainScrollRef} className={`flex-1 overflow-y-auto relative w-full h-full min-w-0 smooth-scroll-pane ${currentView === "wave" ? "wave-stage" : currentTrack ? "pb-20" : ""}`}>
    <div key={currentView} className={currentView === "wave" ? "nx-fade-in h-full w-full" : "nx-view-in w-full"}>
    {currentView === "wave" && (
      <WaveView
      queue={isWaveMode ? waveQueue : queue}
      currentTrack={currentTrack}
      isPlaying={isPlaying}
      playbackClock={playbackClock}
      duration={duration}
      volume={volume}
      repeat={repeat}
      shuffle={shuffle}
      sourceTitle={playbackSourceTitle}
      isWaveMode={isWaveMode}
      canGoPrev={!isWaveMode || queueIndex > 0}
      onDropToWave={handleDropToWave}
      onPlayTrack={(track, tracks) => handlePlayTrack(track, tracks, isWaveMode, playbackSourceTitle, undefined, playContextRef.current)}
      onPlayPause={handlePlayPause}
      onNextTrack={handleNextTrack}
      onPrevTrack={handlePrevTrack}
      onDislikeTrack={handleDislikeTrack}
      onSeek={handleSeekSeconds}
      onVolumeChange={handleVolumeChange}
      onIsDraggingVol={(d) => { isDraggingVolRef.current = d; }}
      onRepeatToggle={() => setRepeat(!repeat)}
      onShuffleToggle={() => setShuffle(!shuffle)}
      hasLyrics={currentTrack ? (lyricsKnownRef.current.get(String(currentTrack.id))?.v ?? false) : false}
      onOpenLyrics={() => playerRef.current?.openLyrics()}
      onOpenExpanded={() => playerRef.current?.openExpanded()}
      isLoading={waveLoading}
      error={waveError}
      onRetry={() => void startWaveSession()}
      onArtistClick={handleArtistClick}
      onStartWaveSession={() => void startWaveSession()}
      onOpenQueue={() => setIsQueueOpen(true)}
      onTrackContextMenu={(e) => {
        if (currentTrack) {
          e.preventDefault();
          e.stopPropagation();
          setTrackMenu({ track: currentTrack, x: e.clientX, y: e.clientY });
        }
      }}
      />
    )}
    {currentView === "liked" && (
      <div className="p-4 sm:p-6 lg:p-8 pt-12 sm:pt-14">
      <LikedTracksView
      createPlaybackGuard={createLikedPlaybackGuard}
      navigationRef={likedNavigationRef}
      initialNavigation={likedInitialNavigation}
      scrollContainerRef={mainScrollRef}
      onPlayTrack={(track, tracks) =>
        handlePlayTrack(track, tracks, false, "Мне нравится", undefined, {
          context: "playlist",
          playlistKind: 3,
          from: "desktop-collection_track_list_screen-default",
        })
      }
      />
      </div>
    )}
    {currentView === "playlists" && (
      <div className="p-4 sm:p-6 lg:p-8 pt-12 sm:pt-14">
      <PlaylistsView
      navigationRef={playlistsNavigationRef}
      initialNavigation={playlistsInitialNavigation}
      scrollContainerRef={mainScrollRef}
      playlistCacheRef={playlistCacheRef}
      onPlayTrack={(track, tracks, title, kind) =>
        handlePlayTrack(track, tracks, false, title, undefined, {
          context: "playlist",
          playlistKind: kind,
          from: "desktop-playlist_screen-default",
        })
      }
      />
      </div>
    )}
    {currentView === "history" && (
      <div className="p-4 sm:p-6 lg:p-8 pt-12 sm:pt-14">
      <HistoryView
      navigationRef={historyNavigationRef}
      initialNavigation={historyInitialNavigation}
      scrollContainerRef={mainScrollRef}
      onPlayTrack={(track, tracks, title) =>
        handlePlayTrack(track, tracks, false, title || "История", undefined, {
          context: "other",
          contextItem: null,
          from: "desktop-music_history_screen-default",
        })
      }
      onArtistClick={handleArtistClick}
      onAlbumClick={handleAlbumClick}
      />
      </div>
    )}
    {currentView === "search" && (
      <div className="p-4 sm:p-6 lg:p-8 pt-12 sm:pt-14">
      <SearchView
      navigationRef={searchNavigationRef}
      initialNavigation={searchInitialNavigation}
      scrollContainerRef={mainScrollRef}
      searchCacheRef={searchCacheRef}
      query={searchQuery}
      onQueryChange={setSearchQuery}
      onPlayTrack={(track, tracks) =>
        handlePlayTrack(track, tracks, false, "Поиск", undefined, {
          context: "search",
          contextItem: null,
          from: "desktop-search_screen-default",
        })
      }
      onArtistClick={handleArtistClick}
      onAlbumClick={handleAlbumClick}
      />
      </div>
    )}
    {currentView === "artist" && selectedArtistId && (
      <div className="p-4 sm:p-6 lg:p-8 pt-12 sm:pt-14">
      <ArtistView
      key={selectedArtistId}
      artistId={selectedArtistId}
      navigationRef={artistNavigationRef}
      initialNavigation={artistInitialNavigation}
      scrollContainerRef={mainScrollRef}
      artistCacheRef={artistCacheRef}
      onBack={handleNavigateBack}
      onPlayTrack={(track, tracks) =>
        startWaveSession(
          [`track:${track.id}`],
          track,
          `По треку «${track.title}»`,
          tracks
        )
      }
      onStartArtistWave={(id, name) =>
        startWaveSession([`artist:${id}`], undefined, `Волна: ${name}`)
      }
      onAlbumClick={handleAlbumClick}
      />
      </div>
    )}
    {currentView === "album" && selectedAlbumId && (
      <div className="p-4 sm:p-6 lg:p-8 pt-12 sm:pt-14">
      <AlbumView
      key={selectedAlbumId}
      albumId={selectedAlbumId}
      navigationRef={albumNavigationRef}
      initialNavigation={albumInitialNavigation}
      scrollContainerRef={mainScrollRef}
      albumCacheRef={albumCacheRef}
      onBack={handleNavigateBack}
      onPlayTrack={(track, tracks) =>
        handlePlayTrack(track, tracks, false, "Альбом", undefined, {
          context: "album",
          contextItem: String(selectedAlbumId),
          from: "desktop-album_screen-default",
        })
      }
      onArtistClick={handleArtistClick}
      />
      </div>
    )}
    {currentView === "settings" && (
      <div className="p-4 sm:p-6 lg:p-8 pt-12 sm:pt-14">
      <SettingsView
      onLogout={() => {
        clearSavedPlayback();
        clearPlaylistsCache();
        clearHistoryCache();
        clearLikedSnapshot();
        lyricsKnownRef.current.clear();
        lyricsPrefetchPendingRef.current = [];
        try { localStorage.removeItem("wyandexmusic_lyrics_known_v2"); } catch {}
        onLogout();
      }}
      />
      </div>
    )}
    </div>
    </main>
    </div>
    </div>

    <Player
    ref={playerRef}
    track={currentTrack}
    isPlaying={isPlaying}
    playbackClock={playbackClock}
    duration={duration}
    volume={volume}
    onVolumeChange={handleVolumeChange}
    onPlayPause={handlePlayPause}
    onNextTrack={handleNextTrack}
    onPrevTrack={handlePrevTrack}
    shuffle={shuffle}
    onShuffleToggle={() => setShuffle(!shuffle)}
    repeat={repeat}
    onRepeatToggle={() => setRepeat(!repeat)}
    audioRef={audioRef}
    onArtistClick={handleArtistClick}
    hideBottomBar={currentView === "wave"}
    onExpandedChange={setIsPlayerExpanded}
    playIntentRef={playIntentRef}
    loadingTrackRef={loadingTrackRef}
    isDraggingVolRef={isDraggingVolRef}
    onSeekSeconds={handleSeekSeconds}
    onOpenQueue={() => setIsQueueOpen(true)}
    onTrackContextMenu={(e) => {
      if (currentTrack) {
        e.preventDefault();
        e.stopPropagation();
        setTrackMenu({ track: currentTrack, x: e.clientX, y: e.clientY });
      }
    }}
    onLyricsAvailableChange={recordLyricsAvailability}
    onStreamError={handleStreamError}
    />
    </div>
    </div>

    <QueueDrawer
    isOpen={isQueueOpen}
    queue={isWaveMode ? waveQueue : queue}
    queueIndex={queueIndex}
    currentTrack={currentTrack}
    sourceTitle={playbackSourceTitle}
    isWaveMode={isWaveMode}
    onClose={handleCloseQueue}
    onPlayFromIndex={handlePlayFromQueue}
    onRemoveFromIndex={handleRemoveFromQueue}
    onClearUpcoming={handleClearUpcoming}
    />

    {trackMenu && (
      <TrackContextMenu
      track={trackMenu.track}
      x={trackMenu.x}
      y={trackMenu.y}
      onClose={() => setTrackMenu(null)}
      onPlayNext={handlePlayNext}
      onAddToQueue={handleAddToQueue}
      onStartTrackWave={(t) => startWaveSession([`track:${t.id}`], t, `По треку «${t.title}»`)}
      onArtistClick={handleArtistClick}
      />
    )}
    </TrackActionsProvider>
  );
}
