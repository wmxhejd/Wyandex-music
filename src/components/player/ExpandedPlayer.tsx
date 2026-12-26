import ArtistLinks from "../ArtistLinks";
import SmoothCover from "../SmoothCover";
import type { Artist } from "../../types";
import type { PlaybackClock } from "../../utils/playbackTime";
import { useState, useEffect } from "react";
import { ChevronDown, FileText, ListMusic } from "lucide-react";
import CoverOverlay from "./CoverOverlay";
import KaraokeLyricsView from "./KaraokeLyricsView";
import ProgressBar from "./ProgressBar";
import VolumeSlider from "./VolumeSlider";
import WindowControls from "./WindowControls";
import AuraBackground from "./AuraBackground";
import { LyricLine } from "../../utils/lrcParser";
import { ProviderItem } from "./MoreMenu";
import { useCoverColors } from "../../hooks/useCoverColors";

interface ExpandedPlayerProps {
  title: string;
  artistNames: string;
  artists: Artist[];
  coverUrl?: string;
  isPlaying: boolean;
  repeat: boolean;
  trackIsLiked: boolean;
  playbackClock: PlaybackClock;
  duration: number;
  volume: number;
  onVolumeChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  isDraggingRef: React.MutableRefObject<boolean>;
  showLyricsColumn: boolean;
  lyricsMode: "karaoke" | "plain";
  setLyricsMode: (mode: "karaoke" | "plain") => void;
  lyricsLoading: boolean;
  lyricsChecking: boolean;
  parsedLyrics: LyricLine[];
  plainLyrics?: string | null;
  currentLineIndex: number;
  activeLineRef: React.RefObject<HTMLDivElement | null>;
  lyricsContainerRef: React.RefObject<HTMLDivElement | null>;
  hasLyrics: boolean;
  hasSynced: boolean;
  hasPlain: boolean;
  providers: ProviderItem[];
  currentProvider: string;
  onSelectProvider: (source: string) => void;
  onClose: () => void;
  onOpenQueue?: () => void;
  onPrev: () => void;
  onPlayPause: () => void;
  onNext: () => void;
  onLikeClick: (e: React.MouseEvent) => void;
  onRepeatToggle: () => void;
  onToggleLyricsColumn: () => void;
  onArtistClick?: (artistId: number) => void;
  onSeek: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onLineClick: (time: number) => void;
  onTrackContextMenu?: (e: React.MouseEvent) => void;
  isClosing?: boolean;
}

export default function ExpandedPlayer({
  title,
  artistNames,
  artists,
  coverUrl,
  isPlaying,
  repeat,
  trackIsLiked,
  playbackClock,
  duration,
  volume,
  onVolumeChange,
  isDraggingRef,
  showLyricsColumn,
  lyricsMode,
  setLyricsMode,
  lyricsLoading,
  lyricsChecking,
  parsedLyrics,
  plainLyrics,
  currentLineIndex,
  activeLineRef,
  lyricsContainerRef,
  hasLyrics,
  hasSynced,
  hasPlain,
  providers,
  currentProvider,
  onSelectProvider,
  onClose,
  onOpenQueue,
  onPrev,
  onPlayPause,
  onNext,
  onLikeClick,
  onRepeatToggle,
  onToggleLyricsColumn,
  onArtistClick,
  onSeek,
  onLineClick,
  onTrackContextMenu,
  isClosing = false,
}: ExpandedPlayerProps) {
  const colors = useCoverColors(coverUrl, `${title}-${artistNames}`);
  const [topActive, setTopActive] = useState(true);
  useEffect(() => {
    const onFocus = () => setTopActive(true);
    const onBlur = () => setTopActive(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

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

  const [coverBrightness, setCoverBrightness] = useState<number>(() => {
    const saved = localStorage.getItem("wyandexmusic_cover_brightness");
    const parsed = saved !== null ? parseInt(saved, 10) : NaN;
    return Number.isFinite(parsed) ? parsed : 100;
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
    const update = () => {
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

    const updateCover = () => {
      const saved = localStorage.getItem("wyandexmusic_cover_brightness");
      if (saved !== null) {
        const parsed = parseInt(saved, 10);
        if (Number.isFinite(parsed)) setCoverBrightness(parsed);
      }
    };

    window.addEventListener("aura-settings-updated", update);
    window.addEventListener("cover-settings-updated", updateCover);
    return () => {
      window.removeEventListener("aura-settings-updated", update);
      window.removeEventListener("cover-settings-updated", updateCover);
    };
  }, []);

  const expandedCfg = tabGlowConfigs["expanded"];
  const glowEnabled = masterAuraEnabled && (expandedCfg ? (expandedCfg.glowEnabled ?? expandedCfg.enabled ?? true) : true);
  const tabCosmosEnabled = cosmosEnabled && (expandedCfg ? (expandedCfg.cosmosEnabled ?? true) : true);
  const effectiveBrightness = Math.round(masterBrightness * (expandedCfg ? (expandedCfg.brightness ?? 100) / 100 : 1));

  return (
    <div
      onMouseEnter={() => setTopActive(true)}
      onMouseLeave={() => setTopActive(false)}
      className={`fixed inset-0 z-50 flex flex-col bg-[#060609] overflow-hidden select-none ${isClosing ? "nx-expand-out pointer-events-none" : "nx-expand-in"}`}
    >
      <AuraBackground
        overlay
        colors={colors}
        isPlaying={isPlaying}
        position={showLyricsColumn ? "left" : "center"}
        brightness={effectiveBrightness}
        glowEnabled={glowEnabled}
        cosmosEnabled={tabCosmosEnabled}
        transitionDuration={transitionDuration}
        animSpeed={animSpeed}
      />

      <div
        data-tauri-drag-region
        className={`fixed top-0 left-0 right-0 h-12 flex items-center justify-between px-4 sm:px-6 z-30 transition-opacity duration-300 ${
          topActive ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <button
          onClick={onClose}
          className="nx-bare-btn text-white/60 hover:text-white pointer-events-auto"
        >
          <ChevronDown style={{ width: 22, height: 22 }} />
        </button>

        <div data-tauri-drag-region className="flex-1 h-full" />

        <div className="flex items-center gap-2 pointer-events-auto">
          {onOpenQueue && (
            <button
              type="button"
              onClick={onOpenQueue}
              data-tip="Очередь"
              className="nx-bare-btn text-white/60 hover:text-white"
            >
              <ListMusic style={{ width: 18, height: 18 }} />
            </button>
          )}
          <WindowControls />
        </div>
      </div>

      <div className="flex-1 flex flex-row items-center justify-center w-full h-full overflow-hidden relative z-10 min-h-0 px-6 sm:px-10">
        <div
          style={{
            transition: "width 540ms cubic-bezier(0.22, 1, 0.36, 1), transform 540ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
          className={`h-full shrink-0 flex flex-col items-center justify-center text-center min-h-0 ${
            showLyricsColumn ? "w-[44%] pr-4 sm:pr-8" : "w-full max-w-[38rem]"
          }`}
        >
          <div
            className="relative group rounded-2xl overflow-hidden border border-white/[0.12] aspect-square nx-cover-glow mb-6"
            style={
              {
                width: showLyricsColumn
                  ? "clamp(210px, min(58vh, 36vw), 520px)"
                  : "clamp(230px, min(62vh, 52vw), 540px)",
                transition:
                  "width 540ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 500ms ease",
                "--cover-glow": colors.c1,
              } as React.CSSProperties
            }
          >
            {coverUrl ? (
              <SmoothCover
                src={coverUrl}
                alt={title}
                className="w-full h-full object-cover transition-[filter] duration-300"
                style={{ filter: `brightness(${coverBrightness}%)` }}
              />
            ) : (
              <div className="w-full h-full bg-white/[0.04]" />
            )}

            <CoverOverlay
              isPlaying={isPlaying}
              repeat={repeat}
              trackIsLiked={trackIsLiked}
              hasLyrics={hasLyrics}
              showLyricsColumn={showLyricsColumn}
              title={title}
              artistNames={artistNames}
              artists={artists}
              onPrev={onPrev}
              onPlayPause={onPlayPause}
              onNext={onNext}
              onLikeClick={onLikeClick}
              onRepeatToggle={onRepeatToggle}
              onToggleLyricsColumn={onToggleLyricsColumn}
              onArtistClick={onArtistClick}
              lyricsMode={lyricsMode}
              onSetLyricsMode={setLyricsMode}
              hasSynced={hasSynced}
              hasPlain={hasPlain}
              providers={providers}
              currentProvider={currentProvider}
              onSelectProvider={onSelectProvider}
            />
          </div>

          <div key={title} className="w-full max-w-[30rem] px-2 mb-4 nx-text-swap">
            <h1
              onContextMenu={onTrackContextMenu}
              className="text-xl sm:text-2xl font-bold text-white tracking-[-0.02em] leading-snug truncate"
            >
              {title}
            </h1>
            <p className="text-sm sm:text-base text-white/48 font-medium truncate mt-0.5">
              <ArtistLinks artists={artists} fallback={artistNames} onArtistClick={onArtistClick} />
            </p>
          </div>

          <div
            className="w-full flex flex-col items-center gap-3"
            style={{
              maxWidth: showLyricsColumn
                ? "clamp(210px, min(58vh, 36vw), 520px)"
                : "clamp(230px, min(62vh, 52vw), 540px)",
              transition: "max-width 540ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
          >
            <ProgressBar
              playbackClock={playbackClock}
              duration={duration}
              onSeek={onSeek}
              maxWidth="max-w-full"
            />
            <div
              className="opacity-100"
            >
              <VolumeSlider
                volume={volume}
                onVolumeChange={onVolumeChange}
                isDraggingRef={isDraggingRef}
              />
            </div>
          </div>
        </div>

        <div
          style={{
            width: showLyricsColumn ? "56%" : "0%",
            opacity: showLyricsColumn ? 1 : 0,
            transform: showLyricsColumn ? "translate3d(0, 0, 0)" : "translate3d(28px, 0, 0)",
            transition:
              "width 480ms cubic-bezier(0.22, 1, 0.36, 1), opacity 320ms cubic-bezier(0.22, 1, 0.36, 1) 80ms, transform 480ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
          className={`h-full min-h-0 overflow-hidden shrink-0 ${
            showLyricsColumn ? "pointer-events-auto" : "pointer-events-none"
          }`}
        >
          <div
            ref={lyricsContainerRef}
            style={{ width: "calc(56vw - 3rem)", flexShrink: 0 }} className="h-full overflow-y-auto flex flex-col items-center justify-start relative min-h-0 px-2 sm:px-6 nx-lyrics-mask"
          >
            {lyricsChecking ? null : lyricsLoading ? (
              <div className="m-auto flex flex-col items-center justify-center">
                <div className="w-6 h-6 border-2 border-white/80 border-t-transparent rounded-full animate-spin" />
              </div>
            ) : lyricsMode === "karaoke" && parsedLyrics.length > 0 ? (
              <KaraokeLyricsView
                lyrics={parsedLyrics}
                currentLineIndex={currentLineIndex}
                activeLineRef={activeLineRef}
                onLineClick={onLineClick}
                playbackClock={playbackClock}
                isOpen={showLyricsColumn}
                isPlaying={isPlaying}
              />
            ) : plainLyrics ? (
              <div className="my-auto max-w-[40rem] py-[18vh] w-full text-center px-4">
                <div className="space-y-4">
                  {plainLyrics.split(/\r?\n/).map((line, idx) => {
                    const trimmed = line.trim();
                    if (!trimmed) return <div key={idx} className="h-4" />;
                    return (
                      <p key={idx} className="text-[clamp(1.1rem,1.8vw,1.65rem)] text-white/86 font-semibold leading-relaxed">
                        {trimmed}
                      </p>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="m-auto text-center">
                <FileText className="w-9 h-9 text-white/20 mx-auto mb-2 aspect-square shrink-0" />
                <p className="text-sm text-white/40">Текст песни не найден</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
