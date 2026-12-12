import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import Sidebar from "./Sidebar";
import WaveView from "./WaveView";
import LikedTracksView from "./LikedTracksView";
import PlaylistsView from "./PlaylistsView";
import HistoryView from "./HistoryView";
import SearchView from "./SearchView";
import ArtistView from "./ArtistView";
import AlbumView from "./AlbumView";
import SettingsView from "./SettingsView";
import Player, { PlayerHandle } from "./Player";
import WindowControls from "./player/WindowControls";
import AuraBackground from "./player/AuraBackground";
import { useCoverColors } from "../hooks/useCoverColors";
import { Track } from "../types";
import { getCoverUrl as coverUrlOf } from "../utils/coverUrl";
import { resolveDuration, isEventForTrack } from "../utils/playbackTime";

interface MainLayoutProps {
  onLogout: () => void;
}

type View = "wave" | "liked" | "playlists" | "history" | "search" | "artist" | "album" | "settings";

interface PlayContextMeta {
  context: "radio" | "playlist" | "album" | "artist" | "search" | "other";
  contextItem?: string | null;
  playlistKind?: number;
  from: string;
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
  const [currentView, setCurrentView] = useState<View>("wave");
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPlayerExpanded, setIsPlayerExpanded] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [queue, setQueue] = useState<Track[]>([]);
  const [queueIndex, setQueueIndex] = useState(0);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackSourceTitle, setPlaybackSourceTitle] = useState<string | null>(null);
  const [isWaveMode, setIsWaveMode] = useState(false);

  const waveQueueRef = useRef<Track[]>([]);
  const waveIndexRef = useRef<number>(0);
  const waveTrackRef = useRef<Track | null>(null);
  const [waveQueue, setWaveQueue] = useState<Track[]>([]);

  const [volume, setVolume] = useState(() => {
    const saved = localStorage.getItem("wyandexmusic_volume") || localStorage.getItem("yandexarbuz_volume");
    return saved ? parseInt(saved, 10) : 80;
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
    return saved !== null ? parseInt(saved, 10) : 100;
  });

  const [transitionDuration, setTransitionDuration] = useState<number>(() => {
    const saved = localStorage.getItem("wyandexmusic_aura_transition");
    return saved !== null ? parseFloat(saved) : 1.5;
  });

  const [animSpeed, setAnimSpeed] = useState<number>(() => {
    const saved = localStorage.getItem("wyandexmusic_aura_anim_speed");
    return saved !== null ? parseFloat(saved) : 1.0;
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
    if (audioRef.current) {
      audioRef.current.loop = repeat;
    }
  }, [repeat]);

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

  const isDraggingVolRef = useRef(false);
  const waveFetchPromiseRef = useRef<Promise<void> | null>(null);
  const playIntentRef = useRef(false);
  const loadingTrackRef = useRef(false);
  const trackRetryTrackIdRef = useRef<string | null>(null);
  const consecutiveErrorsRef = useRef(0);
  const playSessionRef = useRef<ActivePlaySession | null>(null);
  const playContextRef = useRef<PlayContextMeta>(DEFAULT_PLAY_CONTEXT);
  const sessionSeenIdsRef = useRef<Set<string>>(new Set());
  const audioRef = useRef<HTMLAudioElement>(null);
  const [waveLoading, setWaveLoading] = useState(false);
  const [waveError, setWaveError] = useState("");
  const playerRef = useRef<PlayerHandle | null>(null);

  const queueRef = useRef(queue);
  queueRef.current = queue;
  const queueIndexRef = useRef(queueIndex);
  queueIndexRef.current = queueIndex;
  const isWaveModeRef = useRef(isWaveMode);
  isWaveModeRef.current = isWaveMode;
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

      setCurrentTime(audio.currentTime);
      setDuration(resolveDuration(audio.duration, activeTrack.durationMs));

      const session = playSessionRef.current;
      if (session && !session.ended && String(session.track.id) === String(activeTrack.id) && audio.currentTime > 0.5) {
        session.seek = true;
      }
    };

    const handleTime = () => {
      const activeTrack = currentTrackRef.current;
      if (!activeTrack) return;

      if (!isEventForTrack(audio.dataset.trackId, activeTrack.id)) return;

      setCurrentTime(audio.currentTime);
      setDuration(resolveDuration(audio.duration, activeTrack.durationMs));

      const session = playSessionRef.current;
      if (!session || session.ended || String(session.track.id) !== String(activeTrack.id)) return;

      if (!audio.paused && session.playingSinceMs === null) {
        if (!session.startTimestamp) {
          session.startTimestamp = new Date().toISOString();
        }
        session.maxPlayerStage = "play";
        session.playingSinceMs = performance.now();
      }

      if (session.contextMeta.context === "fm_radio" as string) return;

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
        audio.play().catch(() => {});
      } else {
        handleNextTrack(false);
      }
    };

    const handleVol = () => {
      if (isDraggingVolRef.current) return;
      const linearVal = Math.round(Math.cbrt(audio.volume) * 100);
      const clampedVal = Math.min(100, Math.max(0, linearVal));
      setVolume(clampedVal);
      localStorage.setItem("wyandexmusic_volume", String(clampedVal));
    };

    audio.addEventListener("playing", handlePlaying);
    audio.addEventListener("pause", handlePause);
    audio.addEventListener("timeupdate", handleTime);
    audio.addEventListener("seeked", handleSeeked);
    audio.addEventListener("loadedmetadata", handleTime);
    audio.addEventListener("ended", handleEnd);
    audio.addEventListener("volumechange", handleVol);

    return () => {
      audio.removeEventListener("playing", handlePlaying);
      audio.removeEventListener("pause", handlePause);
      audio.removeEventListener("timeupdate", handleTime);
      audio.removeEventListener("seeked", handleSeeked);
      audio.removeEventListener("loadedmetadata", handleTime);
      audio.removeEventListener("ended", handleEnd);
      audio.removeEventListener("volumechange", handleVol);
    };
  }, [dispatchPlay, finishActivePlaySession, getSessionPlayedSeconds, startNewPlaySession]);

  const replenishWaveQueue = useCallback(async (activeTrack?: Track) => {
    if (waveFetchPromiseRef.current) {
      return waveFetchPromiseRef.current;
    }

    const promise = (async () => {
      try {
        const trackId = activeTrack ? String(activeTrack.id) : (waveTrackRef.current ? String(waveTrackRef.current.id) : "");
        let batch: Track[] = [];
        try {
          const response = await invoke<any>("get_next_wave_tracks", {
            recentTrackIds: trackId ? [trackId] : [],
          });
          batch = response.sequence ? response.sequence.map((item: any) => item.track) : [];
        } catch {
          const restarted = await invoke<any>("start_wave_session");
          batch = restarted.sequence ? restarted.sequence.map((item: any) => item.track) : [];
        }

        if (batch.length > 0) {
          if (sessionSeenIdsRef.current.size > 500) {
            sessionSeenIdsRef.current.clear();
          }
          let fresh = batch.filter((t: Track) => !sessionSeenIdsRef.current.has(String(t.id)));
          if (fresh.length === 0) {
            sessionSeenIdsRef.current.clear();
            fresh = batch.filter((t: Track) => !activeTrack || String(t.id) !== String(activeTrack.id));
            if (fresh.length === 0) fresh = batch;
          }
          fresh.forEach((t: Track) => sessionSeenIdsRef.current.add(String(t.id)));

          waveQueueRef.current = [...waveQueueRef.current, ...fresh];
          setWaveQueue([...waveQueueRef.current]);
          if (isWaveModeRef.current) {
            setQueue([...waveQueueRef.current]);
          }
        }
      } catch (err) {
        console.error(err);
      } finally {
        waveFetchPromiseRef.current = null;
      }
    })();

    waveFetchPromiseRef.current = promise;
    return promise;
  }, []);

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
    if (!fromQueue) return;

    const resolvedMeta = fromWave
      ? RADIO_PLAY_CONTEXT
      : (contextMeta || DEFAULT_PLAY_CONTEXT);
    playContextRef.current = resolvedMeta;

    const targetIndex = forcedIndex !== undefined
      ? forcedIndex
      : fromQueue.findIndex((t) => String(t.id) === String(track.id));

    playIntentRef.current = true;
    consecutiveErrorsRef.current = 0;
    trackRetryTrackIdRef.current = null;
    setCurrentTrack(track);
    setIsPlaying(true);
    setIsWaveMode(fromWave);
    setCurrentTime(0);
    setDuration(track.durationMs > 0 ? track.durationMs / 1000 : 0);
    setQueue(fromQueue);
    setQueueIndex(targetIndex !== -1 ? targetIndex : 0);
    setPlaybackSourceTitle(fromWave ? null : (sourceTitle || null));

    recordTrackToHistory(track);
    startNewPlaySession(track, resolvedMeta);

    if (fromWave) {
      waveTrackRef.current = track;
      waveIndexRef.current = targetIndex !== -1 ? targetIndex : 0;

      invoke("send_rotor_feedback", {
        eventType: "trackStarted",
        trackId: String(track.id),
        playedSeconds: 0.0,
      }).catch((err) => { console.error("send_play failed:", err); });

      const remaining = fromQueue.length - (waveIndexRef.current + 1);
      if (remaining <= 5) {
        replenishWaveQueue(track);
      }
    }

    const q = localStorage.getItem("wyandexmusic_audio_quality") || "lossless";
    const baseIdx = targetIndex !== -1 ? targetIndex : 0;
    [fromQueue[baseIdx + 1], fromQueue[baseIdx + 2]].forEach((t) => {
      if (!t) return;
      if (t.coverUri) {
        const img = new Image();
        img.src = coverUrlOf(t.coverUri, 600) ?? "";
      }
      invoke("prefetch_track", { trackId: t.id, quality: q }).catch((err) => { console.error("send_play failed:", err); });
    });
  };

  const startWaveSession = useCallback(async () => {
    try {
      setWaveLoading(true);
      setWaveError("");

      sessionSeenIdsRef.current.clear();
      const sessionResponse = await invoke<any>("start_wave_session");

      const initialTracks = sessionResponse.sequence
        ? sessionResponse.sequence.map((item: any) => item.track)
        : [];

      initialTracks.forEach((t: Track) => sessionSeenIdsRef.current.add(String(t.id)));

      waveQueueRef.current = initialTracks;
      waveIndexRef.current = 0;
      setWaveQueue(initialTracks);
      setWaveLoading(false);

      if (initialTracks.length > 0) {
        waveTrackRef.current = initialTracks[0];
        handlePlayTrack(initialTracks[0], initialTracks, true, null, 0, RADIO_PLAY_CONTEXT);
        if (initialTracks[1]) {
          invoke("prefetch_track", { trackId: initialTracks[1].id, quality: localStorage.getItem("wyandexmusic_audio_quality") || "lossless" }).catch((err) => { console.error("send_play failed:", err); });
        }
      }
    } catch (err) {
      setWaveError("Не удалось запустить волну");
      setWaveLoading(false);
    }
  }, []);

  const handleDropToWave = () => {
    setPlaybackSourceTitle(null);
    setIsWaveMode(true);
    setCurrentView("wave");
    startWaveSession();
  };

  const handlePlayPause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;

    if (loadingTrackRef.current) {
      const next = !playIntentRef.current;
      playIntentRef.current = next;
      setIsPlaying(next);
      return;
    }

    if (!audio.paused && !audio.ended) {
      playIntentRef.current = false;
      setIsPlaying(false);
      audio.pause();
      return;
    }

    playIntentRef.current = true;
    setIsPlaying(true);
    if (!audio.currentSrc || audio.error || audio.networkState === HTMLMediaElement.NETWORK_NO_SOURCE || audio.readyState === 0) {
      playerRef.current?.retryLoad(true);
      return;
    }
    audio.play().catch((err) => {
      if (err?.name !== "AbortError") {
        playerRef.current?.retryLoad(true);
      }
    });
  }, []);

  const handleNextTrack = useCallback(async (isManual = true) => {
    const currentQ = queueRef.current;
    const currentIdx = queueIndexRef.current;
    const activeTrack = currentTrackRef.current;

    if (currentQ.length === 0) return;

    if (activeTrack) {
      const playedSeconds = audioRef.current ? audioRef.current.currentTime : 0;
      if (isWaveModeRef.current) {
        invoke("send_rotor_feedback", {
          eventType: isManual ? "skip" : "trackFinished",
          trackId: String(activeTrack.id),
          playedSeconds,
        }).catch((err) => { console.error("send_play failed:", err); });
      }
      finishActivePlaySession(isManual ? "skip" : "finish", playedSeconds);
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
        if (remaining <= 5) {
          replenishWaveQueue(activeTrack || undefined);
        }

        if (nextIndex >= waveQueueRef.current.length) {
          setWaveLoading(true);
          await replenishWaveQueue(activeTrack || undefined);
          setWaveLoading(false);
          if (nextIndex >= waveQueueRef.current.length) {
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

    playIntentRef.current = true;
    trackRetryTrackIdRef.current = null;
    setQueueIndex(nextIndex);
    setCurrentTrack(nextTrack);
    setIsPlaying(true);
    setCurrentTime(0);
    setDuration(nextTrack.durationMs > 0 ? nextTrack.durationMs / 1000 : 0);
    recordTrackToHistory(nextTrack);

    const activeMeta = isWaveModeRef.current ? RADIO_PLAY_CONTEXT : playContextRef.current;
    startNewPlaySession(nextTrack, activeMeta);

    if (isWaveModeRef.current) {
      waveIndexRef.current = nextIndex;
      waveTrackRef.current = nextTrack;

      invoke("send_rotor_feedback", {
        eventType: "trackStarted",
        trackId: String(nextTrack.id),
        playedSeconds: 0.0,
      }).catch((err) => { console.error("send_play failed:", err); });
    }

    const q = localStorage.getItem("wyandexmusic_audio_quality") || "lossless";
    [currentList[nextIndex + 1], currentList[nextIndex + 2]].forEach((t) => {
      if (!t) return;
      if (t.coverUri) {
        const img = new Image();
        img.src = coverUrlOf(t.coverUri, 600) ?? "";
      }
      invoke("prefetch_track", { trackId: t.id, quality: q }).catch((err) => { console.error("send_play failed:", err); });
    });
  }, [finishActivePlaySession, replenishWaveQueue, startNewPlaySession]);

  const handleDislikeTrack = useCallback(() => {
    const activeTrack = currentTrackRef.current;
    if (activeTrack) {
      const playedSeconds = audioRef.current ? audioRef.current.currentTime : 0;
      if (isWaveModeRef.current) {
        invoke("send_rotor_feedback", {
          eventType: "dislike",
          trackId: String(activeTrack.id),
          playedSeconds,
        }).catch((err) => { console.error("send_play failed:", err); });
      }
      finishActivePlaySession("dislike", playedSeconds);
    }
    handleNextTrack(true);
  }, [finishActivePlaySession, handleNextTrack]);

  const handlePrevTrack = useCallback(() => {
    const currentQ = isWaveModeRef.current ? waveQueueRef.current : queueRef.current;
    const currentIdx = isWaveModeRef.current ? waveIndexRef.current : queueIndexRef.current;

    if (currentQ.length === 0) return;
    if (isWaveModeRef.current && currentIdx === 0) {
      if (audioRef.current && audioRef.current.currentTime > 3) {
        audioRef.current.currentTime = 0;
        setCurrentTime(0);
      }
      return;
    }

    finishActivePlaySession("back_skip", audioRef.current?.currentTime ?? 0);

    const prevIndex = currentIdx === 0 ? currentQ.length - 1 : currentIdx - 1;
    const prevTrack = currentQ[prevIndex];
    if (!prevTrack) return;

    playIntentRef.current = true;
    consecutiveErrorsRef.current = 0;
    trackRetryTrackIdRef.current = null;
    setQueueIndex(prevIndex);
    setCurrentTrack(prevTrack);
    setIsPlaying(true);
    setCurrentTime(0);
    setDuration(prevTrack.durationMs > 0 ? prevTrack.durationMs / 1000 : 0);
    recordTrackToHistory(prevTrack);

    const activeMeta = isWaveModeRef.current ? RADIO_PLAY_CONTEXT : playContextRef.current;
    startNewPlaySession(prevTrack, activeMeta);

    if (isWaveModeRef.current) {
      waveIndexRef.current = prevIndex;
      waveTrackRef.current = prevTrack;
    }
  }, [finishActivePlaySession, startNewPlaySession]);

  const handleSeekSeconds = (secs: number) => {
    if (audioRef.current) {
      audioRef.current.currentTime = secs;
      setCurrentTime(secs);
    }
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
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

    return () => {
      unlistenPlayPause.then((fn) => fn());
      unlistenNext.then((fn) => fn());
      unlistenPrev.then((fn) => fn());
    };
  }, [handlePlayPause, handleNextTrack, handlePrevTrack]);

  const handleStreamError = useCallback(() => {
    const active = currentTrackRef.current;
    if (!active) {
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
    if (consecutiveErrorsRef.current < 3) {
      handleNextTrack(false);
    } else {
      playIntentRef.current = false;
      setIsPlaying(false);
    }
  }, [handleNextTrack]);

  const handleArtistClick = (artistId: number) => {
    setSelectedArtistId(artistId);
    setCurrentView("artist");
  };

  const handleAlbumClick = (albumId: number) => {
    setSelectedAlbumId(albumId);
    setCurrentView("album");
  };

  return (
    <div className="flex h-screen w-screen bg-[#07070a] overflow-hidden select-none relative">
    <audio
    ref={audioRef}
    id="main-audio"
    onPlay={() => setIsPlaying(true)}
    onPause={() => {
      const el = audioRef.current;
      if (!el || el.ended || el.dataset.switching === "1") return;
      if (!isEventForTrack(el.dataset.trackId, currentTrackRef.current?.id)) return;
      if (el.readyState === 0 && el.networkState === HTMLMediaElement.NETWORK_LOADING) return;
      setIsPlaying(false);
    }}
    onCanPlay={() => {
      const el = audioRef.current;
      if (el) delete el.dataset.switching;
    }}
    onError={() => {
      const el = audioRef.current;
      const active = currentTrackRef.current;
      if (!el || !active || !isEventForTrack(el.dataset.trackId, active.id)) return;
      delete el.dataset.switching;
      handleStreamError();
    }}
    />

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
    {!isPlayerExpanded && (
      <Sidebar
      currentView={currentView}
      onViewChange={(v) => setCurrentView(v as View)}
      />
    )}

    <div className="flex-1 flex flex-col h-full min-w-0 overflow-hidden relative">
    {!isPlayerExpanded && (
      <div className="absolute top-2.5 right-3.5 z-40 flex items-center pointer-events-auto">
      <WindowControls />
      </div>
    )}

    <div data-tauri-drag-region className="absolute top-0 left-0 right-16 h-10 z-30" />

    <main className="flex-1 overflow-y-auto relative w-full h-full min-w-0">
    {currentView === "wave" && (
      <WaveView
      queue={isWaveMode ? waveQueue : queue}
      currentTrack={currentTrack}
      isPlaying={isPlaying}
      currentTime={currentTime}
      duration={duration}
      volume={volume}
      repeat={repeat}
      shuffle={shuffle}
      sourceTitle={playbackSourceTitle}
      isWaveMode={isWaveMode}
      canGoPrev={!isWaveMode || queueIndex > 0 || currentTime > 3}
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
      onOpenLyrics={() => playerRef.current?.openLyrics()}
      onOpenExpanded={() => playerRef.current?.openExpanded()}
      isLoading={waveLoading}
      error={waveError}
      onRetry={startWaveSession}
      onArtistClick={handleArtistClick}
      onStartWaveSession={startWaveSession}
      />
    )}
    {currentView === "liked" && (
      <div className="p-4 sm:p-6 lg:p-8 pt-12 sm:pt-14">
      <LikedTracksView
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
      onPlayTrack={(track, tracks, title) =>
        handlePlayTrack(track, tracks, false, title || "История", undefined, {
          context: "other",
          contextItem: null,
          from: "desktop-music_history_screen-default",
        })
      }
      />
      </div>
    )}
    {currentView === "search" && (
      <div className="p-4 sm:p-6 lg:p-8 pt-12 sm:pt-14">
      <SearchView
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
      artistId={selectedArtistId}
      onBack={() => setCurrentView("search")}
      onPlayTrack={(track, tracks) =>
        handlePlayTrack(track, tracks, false, "Исполнитель", undefined, {
          context: "artist",
          contextItem: String(selectedArtistId),
          from: "desktop-artist_screen-default",
        })
      }
      onAlbumClick={handleAlbumClick}
      />
      </div>
    )}
    {currentView === "album" && selectedAlbumId && (
      <div className="p-4 sm:p-6 lg:p-8 pt-12 sm:pt-14">
      <AlbumView
      albumId={selectedAlbumId}
      onBack={() => setCurrentView("search")}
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
      <SettingsView onLogout={onLogout} />
      </div>
    )}
    </main>
    </div>
    </div>

    <Player
    ref={playerRef}
    track={currentTrack}
    isPlaying={isPlaying}
    currentTime={currentTime}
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
    onStreamError={handleStreamError}
    />
    </div>
    </div>
  );
}
