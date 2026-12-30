import { useSyncExternalStore } from "react";
import type { PlaybackClock } from "../utils/playbackTime";
import { useState, useEffect, useLayoutEffect, useRef, useMemo, forwardRef, useImperativeHandle, useCallback } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Track } from "../types";
import { useLikes } from "../context/LikesContext";
import { parseLrc } from "../utils/lrcParser";
import ExpandedPlayer from "./player/ExpandedPlayer";
import BottomBar from "./player/BottomBar";
import { ProviderItem } from "./player/MoreMenu";
import { getCoverUrl as coverUrlOf } from "../utils/coverUrl";
import type { RustAudioElement } from "../utils/rustAudio";

interface PlayerProps {
  track: Track | null;
  isPlaying: boolean;
  playbackClock: PlaybackClock;
  duration: number;
  volume: number;
  onVolumeChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onPlayPause: () => void;
  onNextTrack: (isManual?: boolean) => void;
  onPrevTrack: () => void;
  shuffle: boolean;
  onShuffleToggle: () => void;
  repeat: boolean;
  onRepeatToggle: () => void;
  audioRef: React.RefObject<RustAudioElement | null>;
  onArtistClick?: (artistId: number) => void;
  hideBottomBar?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  playIntentRef: React.MutableRefObject<boolean>;
  loadingTrackRef: React.MutableRefObject<boolean>;
  isDraggingVolRef: React.MutableRefObject<boolean>;
  onSeekSeconds?: (secs: number) => void;
  onOpenQueue?: () => void;
  onTrackContextMenu?: (e: React.MouseEvent) => void;
  onStreamError: () => void;
  onLyricsAvailableChange?: (trackId: string, hasLyrics: boolean) => void;
}

interface LyricsData {
  plainLyrics: string | null;
  syncedLyrics: string | null;
  providers?: ProviderItem[];
}

export interface PlayerNavigationState {
  showLyricsColumn: boolean;
  lyricsMode: "karaoke" | "plain";
  trackId: string | null;
}

export interface PlayerHandle {
  captureNavigation: () => PlayerNavigationState;
  restoreExpanded: (state?: PlayerNavigationState) => void;
  openLyrics: () => void;
  openExpanded: () => void;
  closeExpanded: () => void;
  retryLoad: (autoPlay?: boolean) => void;
}

const RAPID_SKIP_WINDOW_MS = 450;
const RAPID_SKIP_SETTLE_MS = 130;

const Player = forwardRef<PlayerHandle, PlayerProps>(({
  track,
  isPlaying,
  playbackClock,
  duration,
  volume,
  onVolumeChange,
  onPlayPause,
  onNextTrack,
  onPrevTrack,
  shuffle,
  onShuffleToggle,
  repeat,
  onRepeatToggle,
  audioRef,
  onArtistClick,
  hideBottomBar = false,
  onExpandedChange,
  playIntentRef,
  loadingTrackRef,
  isDraggingVolRef,
  onSeekSeconds,
  onOpenQueue,
  onTrackContextMenu,
  onStreamError,
  onLyricsAvailableChange,
}, ref) => {
  const [loading, setLoading] = useState(true);

  const [isExpanded, setIsExpanded] = useState(false);
  const [renderExpanded, setRenderExpanded] = useState(false);
  const [expandedClosing, setExpandedClosing] = useState(false);
  const [showLyricsColumn, setShowLyricsColumn] = useState(false);
  const [lyricsMode, setLyricsMode] = useState<"karaoke" | "plain">("karaoke");

  const [lyricsResult, setLyricsResult] = useState<{
    trackId: string;
    data: LyricsData | null;
  } | null>(null);
  const [lyricsSpinnerTrackId, setLyricsSpinnerTrackId] = useState<string | null>(null);
  const lyricsTrackId = track ? String(track.id) : null;
  const lyricsReady = lyricsResult !== null && lyricsResult.trackId === lyricsTrackId;
  const lyricsData = lyricsReady ? lyricsResult.data : null;
  const lyricsLoading = lyricsTrackId !== null && !lyricsReady;
  const lyricsChecking = lyricsLoading && lyricsSpinnerTrackId !== lyricsTrackId;
  const [selectedProvider, setSelectedProvider] = useState<string>("yandex");

  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const onPlayPauseRef = useRef(onPlayPause);
  onPlayPauseRef.current = onPlayPause;
  const onNextTrackRef = useRef(onNextTrack);
  onNextTrackRef.current = onNextTrack;
  const onPrevTrackRef = useRef(onPrevTrack);
  onPrevTrackRef.current = onPrevTrack;
  const activeRequestIdRef = useRef(0);
  const activationQueueRef = useRef<Promise<void>>(Promise.resolve());
  const switchingTimerRef = useRef<number | null>(null);
  const lastSwitchTrackIdRef = useRef<string | null>(null);
  const lastTrackSwitchAtRef = useRef(0);
  const isRapidSkipRef = useRef(false);
  const lyricsContainerRef = useRef<HTMLDivElement>(null);
  const activeLineRef = useRef<HTMLDivElement>(null);
  const { isLiked, toggleLike } = useLikes();

  const trackIsLiked = track ? isLiked(track.id) : false;

  useEffect(() => {
    onExpandedChange?.(isExpanded);
    if (isExpanded) {
      setExpandedClosing(false);
      setRenderExpanded(true);
    } else if (renderExpanded) {
      setExpandedClosing(true);
      const t = window.setTimeout(() => {
        setRenderExpanded(false);
        setExpandedClosing(false);
      }, 370);
      return () => window.clearTimeout(t);
    }
  }, [isExpanded, onExpandedChange]);

  const clearSwitchingFlag = useCallback((el: RustAudioElement | null) => {
    if (switchingTimerRef.current !== null) {
      window.clearTimeout(switchingTimerRef.current);
      switchingTimerRef.current = null;
    }
    if (el) {
      delete el.dataset.switching;
    }
  }, []);

  const loadStreamUrl = useCallback(async (forceRefresh = false, forcePlay?: boolean) => {
    if (!track) return;

    if (forcePlay !== undefined) {
      playIntentRef.current = forcePlay;
    }
    const currentRequestId = ++activeRequestIdRef.current;
    loadingTrackRef.current = true;
    setLoading(true);

    const audio = audioRef.current;
    if (audio) {
      if (switchingTimerRef.current !== null) {
        window.clearTimeout(switchingTimerRef.current);
        switchingTimerRef.current = null;
      }
      audio.dataset.switching = "1";
      delete audio.dataset.trackId;
      if (!audio.paused) {
        audio.pause();
      }
    }

    const fetchUrl = async (refresh: boolean) => {
      const quality = "lossless";
      return invoke<string>("get_stream_url", {
        trackId: track.id,
        quality,
        refresh,
      });
    };

    try {
      let baseUrl: string;
      try {
        baseUrl = await fetchUrl(forceRefresh);
      } catch {
        if (currentRequestId !== activeRequestIdRef.current) return;
        await new Promise((r) => setTimeout(r, 350));
        if (currentRequestId !== activeRequestIdRef.current) return;
        baseUrl = await fetchUrl(true);
      }

      if (currentRequestId !== activeRequestIdRef.current) return;

      const el = audioRef.current;
      if (!el) return;

      const activation = activationQueueRef.current.then(async () => {
        if (currentRequestId !== activeRequestIdRef.current) return null;
        return invoke<number>("activate_playback");
      });

      activationQueueRef.current = activation.then(
        () => undefined,
        () => undefined,
      );

      const epoch = await activation;

      if (epoch === null || currentRequestId !== activeRequestIdRef.current) return;
      if (audioRef.current !== el) return;

      const streamUrl = baseUrl + "&v=" + String(epoch);
      el.volume = Math.pow(volumeRef.current / 100, 3);
      el.dataset.switching = "1";
      el.dataset.trackId = String(track.id);
      el.preload = "auto";

      switchingTimerRef.current = window.setTimeout(() => {
        if (el.dataset.trackId === String(track.id)) {
          delete el.dataset.switching;
        }
        switchingTimerRef.current = null;
      }, 400);

      el.loadSource(streamUrl, String(track.id), playIntentRef.current).catch((e) => {
        if (currentRequestId === activeRequestIdRef.current) {
          console.error("Failed to load Rust audio:", e);
          clearSwitchingFlag(el);
          onStreamError();
        }
      });
      if (!playIntentRef.current) {
        clearSwitchingFlag(el);
      }
    } catch (err) {
      console.error("Failed to load stream URL:", err);
      const el = audioRef.current;
      if (currentRequestId === activeRequestIdRef.current) {
        clearSwitchingFlag(el);
        if (el) {
          el.removeAttribute("src");
          el.load();
        }
        onStreamError();
      }
    } finally {
      if (currentRequestId === activeRequestIdRef.current) {
        loadingTrackRef.current = false;
        setLoading(false);
      }
    }
  }, [track?.id, audioRef, playIntentRef, loadingTrackRef, clearSwitchingFlag, onStreamError]);

  useImperativeHandle(ref, () => ({
    captureNavigation: () => ({
      showLyricsColumn,
      lyricsMode,
      trackId: track?.id ?? null,
    }),
    restoreExpanded: (state?: PlayerNavigationState) => {
      setIsExpanded(true);
      setShowLyricsColumn(state?.showLyricsColumn ?? false);
      if (!state?.showLyricsColumn || !track || state.trackId !== track.id) return;
      const selected = lyricsData?.providers?.find((p) => p.source === selectedProvider);
      const synced = selected ? selected.syncedLyrics : lyricsData?.syncedLyrics;
      const plain = selected ? selected.plainLyrics : lyricsData?.plainLyrics;
      if (state.lyricsMode === "karaoke" && synced) {
        setLyricsMode("karaoke");
      } else if (state.lyricsMode === "plain" && plain) {
        setLyricsMode("plain");
      }
    },
    openLyrics: () => {
      setIsExpanded(true);
      setShowLyricsColumn(true);
    },
    openExpanded: () => {
      setIsExpanded(true);
      setShowLyricsColumn(false);
    },
    closeExpanded: () => {
      setIsExpanded(false);
    },
    retryLoad: (autoPlay = true) => {
      loadStreamUrl(true, autoPlay);
    },
  }), [loadStreamUrl, showLyricsColumn, lyricsMode, track?.id, lyricsData, selectedProvider]);

  const currentLyrics = useMemo(() => {
    if (!lyricsData) return { plainLyrics: null, syncedLyrics: null };
    const p = lyricsData.providers?.find((x) => x.source === selectedProvider);
    if (p) {
      return { plainLyrics: p.plainLyrics, syncedLyrics: p.syncedLyrics };
    }
    return { plainLyrics: lyricsData.plainLyrics, syncedLyrics: lyricsData.syncedLyrics };
  }, [lyricsData, selectedProvider]);

  const parsedLyrics = useMemo(() => {
    if (!currentLyrics.syncedLyrics) return [];
    return parseLrc(currentLyrics.syncedLyrics);
  }, [currentLyrics.syncedLyrics]);

  const getCurrentLineIndex = useCallback(() => {
    if (!isExpanded || !showLyricsColumn || lyricsMode !== "karaoke" || parsedLyrics.length === 0) {
      return -1;
    }
    const targetTime = playbackClock.getSnapshot() + 0.15;
    let idx = -1;
    for (let i = 0; i < parsedLyrics.length; i++) {
      if (targetTime >= parsedLyrics[i].time) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [playbackClock, parsedLyrics, isExpanded, showLyricsColumn, lyricsMode]);

  const currentLineIndex = useSyncExternalStore(
    playbackClock.subscribe,
    getCurrentLineIndex
  );

  const prevLyricsOpenRef = useRef(false);
  const prevLyricsTrackIdRef = useRef<string | null>(null);
  const prevLyricsLoadingRef = useRef(false);

  const scrollToActiveLine = useCallback((_instant = false) => {}, []);

  useLayoutEffect(() => {
    const isOpen = isExpanded && showLyricsColumn;
    const trackIdStr = track ? String(track.id) : null;
    const trackChanged = prevLyricsTrackIdRef.current !== trackIdStr;
    const justOpened = isOpen && !prevLyricsOpenRef.current;
    const finishedLoading = prevLyricsLoadingRef.current && !lyricsLoading;

    if (trackChanged && lyricsContainerRef.current) {
      lyricsContainerRef.current.scrollTop = 0;
    }

    if (isOpen && lyricsMode === "karaoke" && !lyricsLoading) {
      const shouldSnap = justOpened || trackChanged || finishedLoading;
      scrollToActiveLine(shouldSnap);
    }

    prevLyricsOpenRef.current = isOpen;
    prevLyricsTrackIdRef.current = trackIdStr;
    prevLyricsLoadingRef.current = lyricsLoading;
  }, [track?.id, currentLineIndex, isExpanded, showLyricsColumn, lyricsMode, lyricsLoading, parsedLyrics.length, scrollToActiveLine]);

  useEffect(() => {
    if (!track) return;

    let cancelled = false;
    let settleTimer: number | null = null;

    if (isRapidSkipRef.current) {
      loadingTrackRef.current = true;
      setLoading(true);
      const audio = audioRef.current;
      if (audio) {
        if (switchingTimerRef.current !== null) {
          window.clearTimeout(switchingTimerRef.current);
          switchingTimerRef.current = null;
        }
        audio.dataset.switching = "1";
        delete audio.dataset.trackId;
        if (!audio.paused) {
          audio.pause();
        }
      }
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        if (!cancelled) {
          void loadStreamUrl(false);
        }
      }, RAPID_SKIP_SETTLE_MS);
    } else if (playIntentRef.current) {
      void loadStreamUrl(false);
    } else {
      loadingTrackRef.current = true;

      queueMicrotask(() => {
        if (!cancelled) {
          void loadStreamUrl(false);
        }
      });
    }

    return () => {
      cancelled = true;
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
      }
      loadingTrackRef.current = false;
      activeRequestIdRef.current += 1;

      if (switchingTimerRef.current !== null) {
        window.clearTimeout(switchingTimerRef.current);
        switchingTimerRef.current = null;
      }
    };
  }, [track?.id]);

  useLayoutEffect(() => {
    setLyricsResult(null);
    setLyricsSpinnerTrackId(null);

    if (!track) return;

    const trackId = String(track.id);
    const now = performance.now();
    if (lastSwitchTrackIdRef.current !== trackId) {
      const prevId = lastSwitchTrackIdRef.current;
      const prevAt = lastTrackSwitchAtRef.current;
      isRapidSkipRef.current =
        prevId !== null && prevAt > 0 && now - prevAt < RAPID_SKIP_WINDOW_MS;
      lastSwitchTrackIdRef.current = trackId;
      lastTrackSwitchAtRef.current = now;
    }
    const artist = track.artists?.map((a) => a.name).join(", ") || "";

    let preferred = "yandex";
    try {
      preferred = localStorage.getItem("wyandexmusic_preferred_lyrics_provider") || "yandex";
    } catch {}

    let cancelled = false;
    let completed = false;
    let previewShown = false;
    let cacheMiss = false;
    let fetchStarted = false;
    let lyricsTimer: number | null = null;
    let settleTimer: number | null = null;

    const clearLyricsTimer = () => {
      if (lyricsTimer !== null) {
        window.clearTimeout(lyricsTimer);
        lyricsTimer = null;
      }
    };

    const selectInitial = (data: LyricsData) => {
      const preferredProv = data.providers?.find((p) => p.source === preferred);
      const syncedProv = data.providers?.find((p) => p.syncedLyrics);
      const chosen = (preferredProv?.syncedLyrics ? preferredProv : null) || syncedProv || preferredProv || data.providers?.[0];

      if (chosen) {
        setSelectedProvider(chosen.source);
        setLyricsMode(chosen.syncedLyrics ? "karaoke" : "plain");
      } else {
        setLyricsMode("plain");
      }
    };

    const showPreview = (data: LyricsData) => {
      if (cancelled || completed || previewShown) return;
      if (!data.providers?.some((provider) => provider.syncedLyrics)) return;

      previewShown = true;
      clearLyricsTimer();
      selectInitial(data);
      setLyricsResult({ trackId, data });
      setLyricsSpinnerTrackId(null);
    };

    const finish = (data: LyricsData | null) => {
      if (cancelled || completed) return;
      completed = true;
      clearLyricsTimer();

      if (data) {
        if (!previewShown) selectInitial(data);
        setLyricsResult({ trackId, data });
      } else if (!previewShown) {
        setLyricsResult({ trackId, data: null });
      }

      setLyricsSpinnerTrackId(null);
    };

    const fetchMissing = () => {
      if (cancelled || completed || previewShown || fetchStarted || !cacheMiss) return;
      fetchStarted = true;

      void invoke<LyricsData>("get_lyrics", {
        trackId,
        artist,
        title: track.title,
        durationMs: track.durationMs || 0,
        preferred,
        onPreview: new Channel<LyricsData>(showPreview),
      }).then(finish, () => finish(null));
    };

    const startLyricsLookup = () => {
      if (cancelled || completed) return;

      lyricsTimer = window.setTimeout(() => {
        lyricsTimer = null;
        if (cancelled || completed || previewShown) return;
        setLyricsSpinnerTrackId(trackId);
      }, 350);

      queueMicrotask(() => {
        if (cancelled || completed) return;

        void invoke<LyricsData | null>("get_ready_lyrics", {
          trackId,
          preferred,
          onPreview: new Channel<LyricsData>(showPreview),
        }).then(
          (data) => {
            if (cancelled || completed) return;
            if (data !== null || previewShown) {
              finish(data);
              return;
            }
            cacheMiss = true;
            fetchMissing();
          },
          () => {
            if (cancelled || completed) return;
            if (previewShown) {
              finish(null);
              return;
            }
            cacheMiss = true;
            fetchMissing();
          }
        );
      });
    };

    if (isRapidSkipRef.current) {
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        startLyricsLookup();
      }, RAPID_SKIP_SETTLE_MS);
    } else {
      startLyricsLookup();
    }

    return () => {
      cancelled = true;
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
      }
      clearLyricsTimer();
    };
  }, [track?.id, track?.durationMs]);

  useEffect(() => {
    if (!("mediaSession" in navigator) || navigator.userAgent.includes("Linux") || !track) return;

    const artistNames = track.artists?.map(a => a.name).join(", ") || "Неизвестный исполнитель";
    const coverUrl = coverUrlOf(track.coverUri, 300) ?? "";

    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: artistNames,
      album: "Wyandexmusic",
      artwork: coverUrl ? [{ src: coverUrl, sizes: "300x300", type: "image/jpeg" }] : []
    });

    navigator.mediaSession.setActionHandler("play", () => {
      if (audioRef.current?.paused) onPlayPauseRef.current();
    });
    navigator.mediaSession.setActionHandler("pause", () => {
      if (audioRef.current && !audioRef.current.paused) onPlayPauseRef.current();
    });
    navigator.mediaSession.setActionHandler("nexttrack", () => {
      onNextTrackRef.current(true);
    });
    navigator.mediaSession.setActionHandler("previoustrack", () => {
      onPrevTrackRef.current();
    });
    navigator.mediaSession.setActionHandler("seekto", (details) => {
      if (details.seekTime !== undefined && audioRef.current) {
        audioRef.current.currentTime = details.seekTime;
      }
    });

    return () => {
      navigator.mediaSession.setActionHandler("play", null);
      navigator.mediaSession.setActionHandler("pause", null);
      navigator.mediaSession.setActionHandler("nexttrack", null);
      navigator.mediaSession.setActionHandler("previoustrack", null);
      navigator.mediaSession.setActionHandler("seekto", null);
    };
  }, [track?.id, audioRef]);

  useEffect(() => {
    if (!("mediaSession" in navigator) || navigator.userAgent.includes("Linux") || !track) return;
    navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
  }, [isPlaying, track?.id]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = Math.pow(volume / 100, 3);
    }
  }, []);

  const handleLikeClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!track) return;
    await toggleLike(track.id);
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    if (onSeekSeconds) {
      onSeekSeconds(time);
    } else if (audioRef.current) {
      audioRef.current.currentTime = time;
    }
  };

  const handleLineClick = (time: number) => {
    if (onSeekSeconds) {
      onSeekSeconds(time);
    } else if (audioRef.current) {
      audioRef.current.currentTime = time;
    }
  };

  const handlePrevious = () => {
    onPrevTrack();
  };

  const getCoverUrl = (coverUri?: string) => {
    if (!coverUri) return undefined;
    return coverUrlOf(coverUri, 600);
  };

  const coverUrl = track ? getCoverUrl(track.coverUri) : undefined;

  const hasAnyLyrics = Boolean(currentLyrics.syncedLyrics || currentLyrics.plainLyrics);
  useEffect(() => {
    if (!lyricsTrackId || !lyricsReady) return;
    onLyricsAvailableChange?.(lyricsTrackId, hasAnyLyrics);
  }, [lyricsTrackId, lyricsReady, hasAnyLyrics, onLyricsAvailableChange]);

  if (!track) {
    return null;
  }

  const hasSynced = !!currentLyrics.syncedLyrics;
  const hasPlain = !!currentLyrics.plainLyrics;
  const artistNames = track.artists?.map((a) => a.name).join(", ") || "Неизвестный исполнитель";

  return (
    <>
    {renderExpanded && (
      <ExpandedPlayer
      isClosing={expandedClosing}
      title={track.title}
      artistNames={artistNames}
      artists={track.artists}
      coverUrl={coverUrl}
      isPlaying={isPlaying}
      repeat={repeat}
      trackIsLiked={trackIsLiked}
      playbackClock={playbackClock}
      duration={duration}
      volume={volume}
      onVolumeChange={onVolumeChange}
      isDraggingRef={isDraggingVolRef}
      showLyricsColumn={showLyricsColumn}
      lyricsMode={lyricsMode}
      setLyricsMode={setLyricsMode}
      lyricsLoading={lyricsLoading}
      lyricsChecking={lyricsChecking}
      parsedLyrics={parsedLyrics}
      plainLyrics={currentLyrics.plainLyrics}
      currentLineIndex={currentLineIndex}
      activeLineRef={activeLineRef}
      lyricsContainerRef={lyricsContainerRef}
      hasLyrics={hasPlain || hasSynced}
      hasSynced={hasSynced}
      hasPlain={hasPlain}
      providers={lyricsData?.providers || []}
      currentProvider={selectedProvider}
      onSelectProvider={(src) => {
        setSelectedProvider(src);
        const p = lyricsData?.providers?.find((x) => x.source === src);
        if (p?.syncedLyrics) {
          setLyricsMode("karaoke");
        } else if (p?.plainLyrics) {
          setLyricsMode("plain");
        }
      }}
      onClose={() => setIsExpanded(false)}
      onOpenQueue={onOpenQueue}
      onPrev={handlePrevious}
      onPlayPause={onPlayPause}
      onNext={() => onNextTrack(true)}
      onLikeClick={handleLikeClick}
      onRepeatToggle={onRepeatToggle}
      onToggleLyricsColumn={() => setShowLyricsColumn(!showLyricsColumn)}
      onArtistClick={onArtistClick}
      onSeek={handleSeek}
      onLineClick={handleLineClick}
      onTrackContextMenu={onTrackContextMenu}
      />
    )}

    {!hideBottomBar && (
      <BottomBar
      title={track.title}
      artistNames={artistNames}
      artists={track.artists}
      coverUrl={coverUrl}
      trackIsLiked={trackIsLiked}
      isPlaying={isPlaying}
      loading={loading}
      repeat={repeat}
      shuffle={shuffle}
      playbackClock={playbackClock}
      duration={duration}
      volume={volume}
      hasPlain={hasPlain}
      hasSynced={hasSynced}
      isDraggingRef={isDraggingVolRef}
      onExpand={() => {
        setIsExpanded(true);
        setShowLyricsColumn(false);
      }}
      onArtistClick={onArtistClick}
      onLikeClick={handleLikeClick}
      onShuffleToggle={onShuffleToggle}
      onPrev={handlePrevious}
      onPlayPause={onPlayPause}
      onNext={() => onNextTrack(true)}
      onRepeatToggle={onRepeatToggle}
      onSeek={handleSeek}
      onOpenPlainLyrics={() => {
        setLyricsMode("plain");
        setShowLyricsColumn(true);
        setIsExpanded(true);
      }}
      onOpenKaraokeLyrics={() => {
        setLyricsMode("karaoke");
        setShowLyricsColumn(true);
        setIsExpanded(true);
      }}
      onVolumeChange={onVolumeChange}
      onOpenQueue={onOpenQueue}
      onTrackContextMenu={onTrackContextMenu}
      />
    )}
    </>
  );
});

export default Player;
