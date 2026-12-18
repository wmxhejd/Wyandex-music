import { useState, useEffect, useLayoutEffect, useRef, useMemo, forwardRef, useImperativeHandle, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Track } from "../types";
import { useLikes } from "../context/LikesContext";
import { parseLrc } from "../utils/lrcParser";
import ExpandedPlayer from "./player/ExpandedPlayer";
import BottomBar from "./player/BottomBar";
import { ProviderItem } from "./player/MoreMenu";
import { getCoverUrl as coverUrlOf } from "../utils/coverUrl";

interface PlayerProps {
  track: Track | null;
  isPlaying: boolean;
  currentTime: number;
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
  audioRef: React.RefObject<HTMLAudioElement | null>;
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
}

interface LyricsData {
  plainLyrics: string | null;
  syncedLyrics: string | null;
  providers?: ProviderItem[];
}

export interface PlayerHandle {
  openLyrics: () => void;
  openExpanded: () => void;
  closeExpanded: () => void;
  retryLoad: (autoPlay?: boolean) => void;
}

const Player = forwardRef<PlayerHandle, PlayerProps>(({
  track,
  isPlaying,
  currentTime,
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
}, ref) => {
  const [loading, setLoading] = useState(true);

  const [isExpanded, setIsExpanded] = useState(false);
  const [showLyricsColumn, setShowLyricsColumn] = useState(false);
  const [lyricsMode, setLyricsMode] = useState<"karaoke" | "plain">("karaoke");

  const [lyricsData, setLyricsData] = useState<LyricsData | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);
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
  const streamNonceRef = useRef(0);
  const switchingTimerRef = useRef<number | null>(null);
  const lyricsContainerRef = useRef<HTMLDivElement>(null);
  const activeLineRef = useRef<HTMLDivElement>(null);
  const { isLiked, toggleLike } = useLikes();

  const trackIsLiked = track ? isLiked(track.id) : false;

  useEffect(() => {
    onExpandedChange?.(isExpanded);
  }, [isExpanded, onExpandedChange]);

  const clearSwitchingFlag = useCallback((el: HTMLAudioElement | null) => {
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
      const quality = localStorage.getItem("wyandexmusic_audio_quality") || "lossless";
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

      const streamUrl = `${baseUrl}&v=${++streamNonceRef.current}`;
      el.volume = Math.pow(volumeRef.current / 100, 3);
      el.dataset.switching = "1";
      el.dataset.trackId = String(track.id);
      el.preload = "auto";
      el.src = streamUrl;
      el.load();

      switchingTimerRef.current = window.setTimeout(() => {
        if (el.dataset.trackId === String(track.id)) {
          delete el.dataset.switching;
        }
        switchingTimerRef.current = null;
      }, 400);

      if (playIntentRef.current) {
        el.play().catch((e) => {
          if (e.name !== "AbortError" && currentRequestId === activeRequestIdRef.current) {
            clearSwitchingFlag(el);
            onStreamError();
          }
        });
      } else {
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
  }), [loadStreamUrl]);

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

  const currentLineIndex = useMemo(() => {
    if (parsedLyrics.length === 0) return -1;
    const targetTime = currentTime + 0.15;
    let idx = -1;
    for (let i = 0; i < parsedLyrics.length; i++) {
      if (targetTime >= parsedLyrics[i].time) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [parsedLyrics, currentTime]);

  const prevLyricsOpenRef = useRef(false);
  const prevLyricsTrackIdRef = useRef<string | null>(null);
  const prevLyricsLoadingRef = useRef(false);

  const scrollToActiveLine = useCallback((instant = false) => {
    const container = lyricsContainerRef.current;
    if (!container) return;

    const activeEl = activeLineRef.current;
    if (!activeEl) {
      container.scrollTo({
        top: 0,
        behavior: instant ? "auto" : "smooth",
      });
      return;
    }

    const containerRect = container.getBoundingClientRect();
    const activeRect = activeEl.getBoundingClientRect();
    if (containerRect.height === 0 || activeRect.height === 0) return;

    const delta = (activeRect.top - containerRect.top) - (containerRect.height / 2) + (activeRect.height / 2);
    const targetTop = container.scrollTop + delta;

    container.scrollTo({
      top: Math.max(0, targetTop),
      behavior: instant ? "auto" : "smooth",
    });
  }, []);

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

    if (playIntentRef.current) {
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
      loadingTrackRef.current = false;
      activeRequestIdRef.current += 1;

      if (switchingTimerRef.current !== null) {
        window.clearTimeout(switchingTimerRef.current);
        switchingTimerRef.current = null;
      }
    };
  }, [track?.id]);

  useEffect(() => {
    if (!track) {
      setLyricsData(null);
      return;
    }

    let isCancelled = false;
    setLyricsLoading(true);
    setLyricsData(null);

    const artist = track.artists?.map((a) => a.name).join(", ") || "";

    const lyricsTimer = window.setTimeout(() => {
      if (isCancelled) return;

      invoke<LyricsData>("get_lyrics", {
      trackId: track.id,
      artist,
      title: track.title,
      durationMs: track.durationMs,
    })
    .then((data) => {
      if (!isCancelled) {
        setLyricsData(data);

        const preferred = localStorage.getItem("wyandexmusic_preferred_lyrics_provider") || "yandex";
        const preferredProv = data.providers?.find((p) => p.source === preferred);
        const syncedProv = data.providers?.find((p) => p.syncedLyrics);
        const chosen = (preferredProv?.syncedLyrics ? preferredProv : null) || syncedProv || preferredProv || data.providers?.[0];

        if (chosen) {
          setSelectedProvider(chosen.source);
          setLyricsMode(chosen.syncedLyrics ? "karaoke" : "plain");
        } else {
          setLyricsMode("plain");
        }
      }
    })
    .catch(() => {
      if (!isCancelled) {
        setLyricsData(null);
      }
    })
    .finally(() => {
      if (!isCancelled) {
        setLyricsLoading(false);
      }
      });
    }, 350);

    return () => {
      isCancelled = true;
      window.clearTimeout(lyricsTimer);
    };
  }, [track?.id, track?.durationMs]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsExpanded(false);
    };
    if (isExpanded) window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isExpanded]);

  useEffect(() => {
    if (!("mediaSession" in navigator) || !track) return;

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
    if (!("mediaSession" in navigator) || !track) return;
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

  if (!track) {
    return null;
  }

  const hasSynced = !!currentLyrics.syncedLyrics;
  const hasPlain = !!currentLyrics.plainLyrics;
  const artistNames = track.artists?.map((a) => a.name).join(", ") || "Неизвестный исполнитель";

  const handleArtistClickAction = () => {
    if (track.artists?.[0]?.id && onArtistClick) {
      setIsExpanded(false);
      onArtistClick(track.artists[0].id);
    }
  };

  return (
    <>
    {isExpanded && (
      <ExpandedPlayer
      title={track.title}
      artistNames={artistNames}
      coverUrl={coverUrl}
      isPlaying={isPlaying}
      repeat={repeat}
      trackIsLiked={trackIsLiked}
      currentTime={currentTime}
      duration={duration}
      volume={volume}
      onVolumeChange={onVolumeChange}
      isDraggingRef={isDraggingVolRef}
      showLyricsColumn={showLyricsColumn}
      lyricsMode={lyricsMode}
      setLyricsMode={setLyricsMode}
      lyricsLoading={lyricsLoading}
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
      onPrev={handlePrevious}
      onPlayPause={onPlayPause}
      onNext={() => onNextTrack(true)}
      onLikeClick={handleLikeClick}
      onRepeatToggle={onRepeatToggle}
      onToggleLyricsColumn={() => setShowLyricsColumn(!showLyricsColumn)}
      onArtistClick={handleArtistClickAction}
      onSeek={handleSeek}
      onLineClick={handleLineClick}
      onTrackContextMenu={onTrackContextMenu}
      />
    )}

    {!hideBottomBar && (
      <BottomBar
      title={track.title}
      artistNames={artistNames}
      coverUrl={coverUrl}
      trackIsLiked={trackIsLiked}
      isPlaying={isPlaying}
      loading={loading}
      repeat={repeat}
      shuffle={shuffle}
      currentTime={currentTime}
      duration={duration}
      volume={volume}
      hasPlain={hasPlain}
      hasSynced={hasSynced}
      isDraggingRef={isDraggingVolRef}
      onExpand={() => {
        setIsExpanded(true);
        setShowLyricsColumn(false);
      }}
      onArtistClick={handleArtistClickAction}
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
