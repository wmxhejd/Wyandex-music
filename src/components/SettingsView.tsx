import {
    createContext as createAccountContext,
    useContext as useAccountContext,
    useCallback as useAccountCallback,
    useRef as useAccountRef,
    type ReactNode as AccountChildren,
} from "react";
import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LogOut, Sun, Image as ImageIcon, ArrowLeft, ChevronRight, Radio, Heart, ListMusic, History, Search, Settings as SettingsIcon, Sparkles, Activity, Gauge, Maximize2, Mic2, Check, Type, X, Volume2, Orbit } from "lucide-react";
import { readFont, saveFont, filterFonts, getFontStack, paginateFonts, FONT_PAGE_SIZE, DEFAULT_FONT_NAME } from "../utils/fonts";
import { useBgSettings, saveBgSettings, type AuraStyle } from "../utils/bgSettings";
import EditableNumber from "./EditableNumber";

interface SettingsViewProps {
    onLogout: () => void;
}

interface AccountData {
    uid: number | string | null;
    login: string;
    displayName?: string;
    avatarUrl?: string;
    hasPlus?: boolean;
}


interface AccountContextValue {
    account: AccountData | null;
    refresh: () => void;
    failed: boolean;
}

const ACCOUNT_REFRESH_MS = 5 * 60 * 1000;

const AccountContext = createAccountContext<AccountContextValue | null>(null);

export function AccountProvider({ children }: { children: AccountChildren }) {
    const [account, setAccount] = useState<AccountData | null>(null);
    const [failed, setFailed] = useState(false);
    const requestRef = useAccountRef<Promise<void> | null>(null);
    const loadedAtRef = useAccountRef(0);
    const mountedRef = useAccountRef(true);
    const avatarRef = useAccountRef<HTMLImageElement | null>(null);

    const refresh = useAccountCallback(() => {
        if (requestRef.current) return;
        if (loadedAtRef.current && Date.now() - loadedAtRef.current < ACCOUNT_REFRESH_MS) return;

        setFailed(false);

        const request = invoke<AccountData>("get_account_info")
            .then((data) => {
                if (!mountedRef.current) return;

                loadedAtRef.current = Date.now();
                setAccount(data);

                if (data.avatarUrl) {
                    const avatar = new Image();
                    avatar.decoding = "async";
                    avatar.src = data.avatarUrl;
                    avatarRef.current = avatar;
                } else {
                    avatarRef.current = null;
                }
            })
            .catch(() => {
                if (mountedRef.current) setFailed(true);
            })
            .finally(() => {
                if (requestRef.current === request) {
                    requestRef.current = null;
                }
            });

        requestRef.current = request;
    }, []);

    useEffect(() => {
        mountedRef.current = true;
        refresh();

        return () => {
            mountedRef.current = false;
        };
    }, [refresh]);

    return (
        <AccountContext.Provider value={{ account, refresh, failed }}>
            {children}
        </AccountContext.Provider>
    );
}

function useAccount() {
    const context = useAccountContext(AccountContext);
    if (!context) throw new Error("AccountProvider is missing");
    return context;
}

interface TabGlowConfig {
    glowEnabled: boolean;
    cosmosEnabled: boolean;
    brightness: number;
}

type TabKey = "wave" | "expanded" | "liked" | "playlists" | "history" | "search" | "settings" | "lyrics" | "fonts" | "audio" | "aura" | "cosmos";

const DEFAULT_CONFIGS: Record<Exclude<TabKey, "lyrics" | "fonts" | "audio" | "aura" | "cosmos">, TabGlowConfig> = {
    wave: { glowEnabled: true, cosmosEnabled: true, brightness: 100 },
    expanded: { glowEnabled: true, cosmosEnabled: true, brightness: 100 },
    liked: { glowEnabled: true, cosmosEnabled: true, brightness: 100 },
    playlists: { glowEnabled: true, cosmosEnabled: true, brightness: 100 },
    history: { glowEnabled: true, cosmosEnabled: true, brightness: 100 },
    search: { glowEnabled: true, cosmosEnabled: true, brightness: 100 },
    settings: { glowEnabled: true, cosmosEnabled: true, brightness: 100 },
};

export default function SettingsView({ onLogout }: SettingsViewProps) {
    const { account, refresh, failed } = useAccount();
    const bg = useBgSettings();
    const [currentSubpage, setCurrentSubpage] = useState<"main" | TabKey>("main");

    const [masterEnabled, setMasterEnabled] = useState<boolean>(() => {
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

    const [coverBrightness, setCoverBrightness] = useState<number>(() => {
        const saved = localStorage.getItem("wyandexmusic_cover_brightness");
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

    const [selectedFont, setSelectedFont] = useState<string>(() => readFont());
    const [fonts, setFonts] = useState<string[]>([]);
    const [fontsLoading, setFontsLoading] = useState(true);
    const [fontsError, setFontsError] = useState("");
    const [fontQuery, setFontQuery] = useState("");
    const [visibleCount, setVisibleCount] = useState(FONT_PAGE_SIZE);
    const sentinelRef = useRef<HTMLDivElement | null>(null);

    const [preferredProvider, setPreferredProvider] = useState<string>(() => {
        return localStorage.getItem("wyandexmusic_preferred_lyrics_provider") || "yandex";
    });

    const [audioQuality, setAudioQuality] = useState<string>(() => {
        return localStorage.getItem("wyandexmusic_audio_quality") || "lossless";
    });

    const [tabConfigs, setTabConfigs] = useState<Record<string, TabGlowConfig>>(() => {
        const saved = localStorage.getItem("wyandexmusic_tab_glow_configs");
        if (saved) {
            try {
                const parsed = JSON.parse(saved);
                const result: Record<string, TabGlowConfig> = {};
                for (const [k, v] of Object.entries(parsed)) {
                    const item = v as any;
                    result[k] = {
                        glowEnabled: item.glowEnabled !== undefined ? item.glowEnabled : (item.enabled !== undefined ? item.enabled : true),
                        cosmosEnabled: item.cosmosEnabled !== undefined ? item.cosmosEnabled : true,
                        brightness: item.brightness ?? 100,
                    };
                }
                return { ...DEFAULT_CONFIGS, ...result };
            } catch {}
        }
        return DEFAULT_CONFIGS;
    });

    useEffect(() => {
        refresh();
    }, [refresh]);

    useEffect(() => {
        let cancelled = false;

        invoke<string[]>("list_system_fonts")
        .then((list) => {
            if (!cancelled) setFonts(list);
        })
        .catch((err) => {
            if (!cancelled) setFontsError(String(err) || "Не удалось получить список шрифтов");
        })
        .finally(() => {
            if (!cancelled) setFontsLoading(false);
        });

        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        const node = sentinelRef.current;
        if (!node) return;

        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    setVisibleCount((count) => count + FONT_PAGE_SIZE);
                }
            },
            { rootMargin: "240px 0px" },
        );

        observer.observe(node);
        return () => observer.disconnect();
    }, [currentSubpage, fontQuery, fonts.length]);

    const handleMasterToggle = () => {
        const next = !masterEnabled;
        setMasterEnabled(next);
        localStorage.setItem("wyandexmusic_aura_master_enabled", String(next));
        window.dispatchEvent(new Event("aura-settings-updated"));
    };

    const handleCosmosToggle = () => {
        const next = !cosmosEnabled;
        setCosmosEnabled(next);
        localStorage.setItem("wyandexmusic_cosmos_enabled", String(next));
        window.dispatchEvent(new Event("aura-settings-updated"));
    };

    const handleMasterBrightnessChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = parseInt(e.target.value, 10);
        setMasterBrightness(val);
        localStorage.setItem("wyandexmusic_aura_brightness", String(val));
        window.dispatchEvent(new Event("aura-settings-updated"));
    };

    const handleCoverBrightnessChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = parseInt(e.target.value, 10);
        setCoverBrightness(val);
        localStorage.setItem("wyandexmusic_cover_brightness", String(val));
        window.dispatchEvent(new Event("cover-settings-updated"));
    };

    const handleTransitionChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = parseFloat(e.target.value);
        setTransitionDuration(val);
        localStorage.setItem("wyandexmusic_aura_transition", String(val));
        window.dispatchEvent(new Event("aura-settings-updated"));
    };

    const handleAnimSpeedChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = parseFloat(e.target.value);
        setAnimSpeed(val);
        localStorage.setItem("wyandexmusic_aura_anim_speed", String(val));
        window.dispatchEvent(new Event("aura-settings-updated"));
    };

    const handleSelectPreferredProvider = (src: string) => {
        setPreferredProvider(src);
        localStorage.setItem("wyandexmusic_preferred_lyrics_provider", src);
    };

    const updateTabConfig = (tab: string, partial: Partial<TabGlowConfig>) => {
        const current = tabConfigs[tab] || { glowEnabled: true, cosmosEnabled: true, brightness: 100 };
        const updated = {
            ...tabConfigs,
            [tab]: { ...current, ...partial },
        };
        setTabConfigs(updated);
        localStorage.setItem("wyandexmusic_tab_glow_configs", JSON.stringify(updated));
        window.dispatchEvent(new Event("aura-settings-updated"));
    };

    const name = account?.displayName || account?.login || "Пользователь";

    const subpages: { key: TabKey; label: string; icon: any }[] = [
        { key: "aura" as TabKey, label: "Аура", icon: Sparkles },
        { key: "cosmos" as TabKey, label: "Космос", icon: Orbit },
        { key: "wave", label: "Моя волна", icon: Radio },
        { key: "expanded", label: "Полноэкранный плеер", icon: Maximize2 },
        { key: "lyrics", label: "Тексты и караоке", icon: Mic2 },
        { key: "fonts", label: "Шрифт", icon: Type },
        { key: "liked", label: "Любимые треки", icon: Heart },
        { key: "playlists", label: "Плейлисты", icon: ListMusic },
        { key: "history", label: "История", icon: History },
        { key: "search", label: "Поиск", icon: Search },
        { key: "settings", label: "Настройки", icon: SettingsIcon },
    ];

    const lyricsProvidersList = [
        { id: "yandex", name: "Яндекс Музыка (Официальный источник)" },
        { id: "lrclib", name: "LRCLIB (FOSS-архив с караоке)" },
        { id: "netease", name: "NetEase Cloud (Синхронизированные таймкоды)" },
        { id: "kugou", name: "KuGou Music (Большая база LRC)" },
        { id: "karalyr", name: "Karalyr (Построчные тайминги)" },
        { id: "lyricsovh", name: "Lyrics.ovh (Текстовая база)" },
    ];

    if (currentSubpage === "aura") {
        const styles: { id: AuraStyle; name: string }[] = [
            { id: "silk", name: "Шёлк" },
            { id: "horizon", name: "Горизонт" },
            { id: "corona", name: "Корона" },
            { id: "minimal", name: "Дымка" },
        ];
        const rangeRow = (label: string, val: number, min: number, max: number, step: number, unit: string, onChange: (v: number) => void) => (
            <div className="space-y-2 py-1.5">
            <div className="flex items-center justify-between">
            <span className="text-xs sm:text-sm text-white/75">{label}</span>
            <EditableNumber value={val} min={min} max={max} step={step} unit={unit} onChange={onChange} className="text-xs font-mono text-white/65 hover:text-white transition-colors cursor-text" />
            </div>
            <input type="range" min={min} max={max} step={step} value={val} onChange={(e) => onChange(parseFloat(e.target.value))} className="w-full nx-range-white" />
            </div>
        );
        return (
            <div className="max-w-xl space-y-7 select-none pt-4 pb-24">
            <button onClick={() => setCurrentSubpage("main")} className="flex items-center gap-2 text-white/50 hover:text-white transition-colors cursor-pointer">
            <ArrowLeft className="w-4 h-4 aspect-square shrink-0" />
            <span className="text-xs sm:text-sm font-medium">Назад</span>
            </button>
            <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">Аура</h1>
            <div className="space-y-4 pt-4 border-t border-white/[0.08]">
            <div className="flex flex-wrap gap-5 border-b border-white/[0.08]">
            {styles.map((st) => (
                <button
                key={st.id}
                type="button"
                onClick={() => saveBgSettings({ auraStyle: st.id })}
                className={`pb-2.5 text-sm font-semibold transition-colors cursor-pointer bg-transparent border-none ${bg.auraStyle === st.id ? "text-white" : "text-white/40 hover:text-white/80"}`}
                style={{ borderBottom: bg.auraStyle === st.id ? "2px solid #ffffff" : "2px solid transparent" }}
                >
                <span>{st.name}</span>
                </button>
            ))}
            </div>
            {rangeRow("Насыщенность", bg.auraSaturation, 40, 160, 2, "%", (v) => saveBgSettings({ auraSaturation: v }))}
            {rangeRow("Остаток света на паузе", bg.auraPauseDim, 0, 100, 2, "%", (v) => saveBgSettings({ auraPauseDim: v }))}
            </div>
            </div>
        );
    }

    if (currentSubpage === "cosmos") {
        const toggleRow = (label: string, val: boolean, onClick: () => void) => (
            <div onClick={onClick} className="flex items-center justify-between py-2.5 cursor-pointer">
            <span className="text-sm font-medium text-white/90">{label}</span>
            <div className={`w-10 h-5 rounded-full transition-colors flex items-center px-0.5 shrink-0 ${val ? "bg-white" : "bg-white/15"}`}>
            <div className={`w-4 h-4 rounded-full transition-transform ${val ? "translate-x-5 bg-black" : "translate-x-0 bg-white/55"}`} />
            </div>
            </div>
        );
        const rangeRow = (label: string, val: number, min: number, max: number, step: number, unit: string, onChange: (v: number) => void) => (
            <div className="space-y-2 py-1.5">
            <div className="flex items-center justify-between">
            <span className="text-xs sm:text-sm text-white/75">{label}</span>
            <EditableNumber value={val} min={min} max={max} step={step} unit={unit} onChange={onChange} className="text-xs font-mono text-white/65 hover:text-white transition-colors cursor-text" />
            </div>
            <input type="range" min={min} max={max} step={step} value={val} onChange={(e) => onChange(parseFloat(e.target.value))} className="w-full nx-range-white" />
            </div>
        );
        return (
            <div className="max-w-xl space-y-7 select-none pt-4 pb-24">
            <button onClick={() => setCurrentSubpage("main")} className="flex items-center gap-2 text-white/50 hover:text-white transition-colors cursor-pointer">
            <ArrowLeft className="w-4 h-4 aspect-square shrink-0" />
            <span className="text-xs sm:text-sm font-medium">Назад</span>
            </button>
            <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">Космос</h1>
            <div className="space-y-3 pt-4 border-t border-white/[0.08]">
            {rangeRow("Плотность звёзд", bg.cosmosDensity, 25, 240, 5, "", (v) => saveBgSettings({ cosmosDensity: v }))}
            {rangeRow("Яркость звёзд", bg.cosmosBrightness, 15, 130, 5, "%", (v) => saveBgSettings({ cosmosBrightness: v }))}
            {rangeRow("Звёзды сквозь ауру", bg.starOverAura, 0, 100, 5, "%", (v) => saveBgSettings({ starOverAura: v }))}
            {rangeRow("Дрейф неба", bg.cosmosDrift, 0, 2, 0.1, "x", (v) => saveBgSettings({ cosmosDrift: v }))}
            {toggleRow("Метеоры", bg.cosmosMeteors, () => saveBgSettings({ cosmosMeteors: !bg.cosmosMeteors }))}
            {toggleRow("Туманность", bg.cosmosNebula, () => saveBgSettings({ cosmosNebula: !bg.cosmosNebula }))}
            {toggleRow("Плёночное зерно", bg.cosmosGrain, () => saveBgSettings({ cosmosGrain: !bg.cosmosGrain }))}
            </div>
            </div>
        );
    }

    if (currentSubpage === "audio") {
        const qualities = [
            { id: "lossless", name: "Lossless (FLAC / Максимальное)" },
            { id: "hq", name: "Высокое (HQ)" },
            { id: "nq", name: "Стандартное (NQ)" },
            { id: "lq", name: "Экономия трафика (LQ)" },
        ];
        return (
            <div className="max-w-xl space-y-6 sm:space-y-8 select-none pt-4 pb-20">
            <button
            onClick={() => setCurrentSubpage("main")}
            className="flex items-center space-x-2 text-white/50 hover:text-white transition-colors"
            >
            <ArrowLeft className="w-4 h-4 aspect-square shrink-0" />
            <span className="text-xs sm:text-sm font-medium">Назад к настройкам</span>
            </button>

            <div className="flex items-center space-x-3 sm:space-x-4">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-white/[0.06] flex items-center justify-center text-[#ffcc00] shrink-0">
            <Volume2 className="w-5 h-5 aspect-square shrink-0" />
            </div>
            <div>
            <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">Качество звука</h1>
            <p className="text-[11px] sm:text-xs text-white/40 mt-0.5">Применится со следующего трека</p>
            </div>
            </div>

            <div className="space-y-1.5 sm:space-y-2 pt-4 border-t border-white/[0.06]">
            {qualities.map((q) => {
                const isSelected = audioQuality === q.id;
                return (
                    <div
                    key={q.id}
                    onClick={() => {
                        setAudioQuality(q.id);
                        localStorage.setItem("wyandexmusic_audio_quality", q.id);
                    }}
                    className={`flex items-center justify-between py-3 cursor-pointer transition-all border-b border-white/[0.06] ${
                        isSelected
                        ? "bg-white/[0.08] text-white border border-white/15"
                        : "bg-white/[0.02] text-white/60 hover:text-white hover:bg-white/[0.04] border border-transparent"
                    }`}
                    >
                    <span className="text-xs sm:text-sm font-semibold">{q.name}</span>
                    {isSelected && <Check className="w-4 h-4 sm:w-4.5 sm:h-4.5 aspect-square text-[#ffcc00] shrink-0" />}
                    </div>
                );
            })}
            </div>
            </div>
        );
    }

    if (currentSubpage === "fonts") {
        const matched = filterFonts(fonts, fontQuery);
        const visible = paginateFonts(matched, visibleCount);
        const hiddenCount = matched.length - visible.length;

        return (
            <div className="max-w-xl select-none pb-20">
            <div className="sticky top-0 z-20 -mx-4 sm:-mx-6 lg:-mx-8 px-4 sm:px-6 lg:px-8 pb-3 bg-[#07070a]/95 backdrop-blur-xl border-b border-white/[0.06]">
            <div className="h-10" data-tauri-drag-region />
            <div className="space-y-4">
            <button
            onClick={() => setCurrentSubpage("main")}
            className="flex items-center space-x-2 text-white/50 hover:text-white transition-colors"
            >
            <ArrowLeft className="w-4 h-4 aspect-square shrink-0" />
            <span className="text-xs sm:text-sm font-medium">Назад к настройкам</span>
            </button>

            <div className="flex items-center space-x-3 sm:space-x-4">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-white/[0.06] flex items-center justify-center text-[#ffcc00] shrink-0">
            <Type className="w-5 h-5 aspect-square shrink-0" />
            </div>
            <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">Шрифт</h1>
            <p className="text-[11px] sm:text-xs text-white/40 mt-0.5">
            {fontsError || `Установлено шрифтов: ${fonts.length}`}
            </p>
            </div>
            </div>

            <div className="relative border-b border-white/10 focus-within:border-[#ffcc00] transition-colors pb-2">
            <Search className="absolute left-0 top-1/2 -translate-y-1/2 text-white/40 w-4 h-4 aspect-square shrink-0" />
            <input
            type="text"
            value={fontQuery}
            onChange={(e) => {
                setFontQuery(e.target.value);
                setVisibleCount(FONT_PAGE_SIZE);
            }}
            placeholder="Поиск шрифта"
            className="w-full bg-transparent pl-6 pr-6 py-1 text-sm font-semibold text-white placeholder:text-white/25 focus:outline-none"
            />
            {fontQuery && (
                <button
                onClick={() => setFontQuery("")}
                className="absolute right-0 top-1/2 -translate-y-1/2 text-white/40 hover:text-white transition"
                >
                <X className="w-4 h-4 aspect-square shrink-0" />
                </button>
            )}
            </div>
            </div>
            </div>

            <div className="space-y-1 pt-3">
            <div
            onClick={() => {
                setSelectedFont("");
                saveFont("");
            }}
            className={`flex items-center justify-between px-3 py-2.5 rounded-xl cursor-pointer transition border ${
                selectedFont === ""
                ? "bg-white/[0.08] text-white border-white/15"
                : "text-white/60 hover:text-white hover:bg-white/[0.04] border-transparent"
            }`}
            >
            <div className="min-w-0">
            <span className="text-xs sm:text-sm font-semibold block truncate">
            По умолчанию — {DEFAULT_FONT_NAME}
            </span>
            <span className="text-[10px] sm:text-xs text-white/35 block mt-0.5">
            Встроенный выбор приложения
            </span>
            </div>
            {selectedFont === "" && <Check className="w-4 h-4 aspect-square text-[#ffcc00] shrink-0 ml-2" />}
            </div>

            {fontsLoading && (
                <div className="flex items-center justify-center py-10">
                <div className="w-6 h-6 border-2 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />
                </div>
            )}

            {!fontsLoading && matched.length === 0 && (
                <div className="text-center py-10 text-white/30 text-xs">
                {fontsError || "Шрифты не найдены"}
                </div>
            )}

            {visible.map((font) => {
                const isSelected = selectedFont === font;
                return (
                    <div
                    key={font}
                    onClick={() => {
                        setSelectedFont(font);
                        saveFont(font);
                    }}
                    className={`flex items-center justify-between px-3 py-2.5 rounded-xl cursor-pointer transition border ${
                        isSelected
                        ? "bg-white/[0.08] text-white border-white/15"
                        : "text-white/60 hover:text-white hover:bg-white/[0.04] border-transparent"
                    }`}
                    >
                    <div className="min-w-0">
                    <span className="text-xs sm:text-sm font-semibold block truncate" style={{ fontFamily: getFontStack(font) }}>
                    {font}
                    </span>
                    <span
                    className="text-[10px] sm:text-xs text-white/35 block mt-0.5 tabular-nums"
                    style={{ fontFamily: getFontStack(font) }}
                    >
                    0:00 / 3:45 — ABC 12 345
                    </span>
                    </div>
                    {isSelected && <Check className="w-4 h-4 aspect-square text-[#ffcc00] shrink-0 ml-2" />}
                    </div>
                );
            })}

            {hiddenCount > 0 && (
                <div ref={sentinelRef} className="flex items-center justify-center py-4">
                <div className="w-5 h-5 border-2 border-[#ffcc00] border-t-transparent rounded-full animate-spin" />
                <span className="ml-2 text-[11px] text-white/35">Загрузка…</span>
                </div>
            )}
            </div>
            </div>
        );
    }

    if (currentSubpage === "lyrics") {
        return (
            <div className="max-w-xl space-y-6 sm:space-y-8 select-none pt-4 pb-20">
            <button
            onClick={() => setCurrentSubpage("main")}
            className="flex items-center space-x-2 text-white/50 hover:text-white transition-colors"
            >
            <ArrowLeft className="w-4 h-4 aspect-square shrink-0" />
            <span className="text-xs sm:text-sm font-medium">Назад к настройкам</span>
            </button>

            <div className="flex items-center space-x-3 sm:space-x-4">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-white/[0.06] flex items-center justify-center text-[#ffcc00] shrink-0">
            <Mic2 className="w-5 h-5 aspect-square shrink-0" />
            </div>
            <div>
            <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">Тексты и караоке</h1>
            <p className="text-[11px] sm:text-xs text-white/40 mt-0.5">Выбор приоритетного провайдера текста</p>
            </div>
            </div>

            <div className="space-y-3 pt-4 border-t border-white/[0.06]">
            <span className="text-xs uppercase tracking-wider text-white/40 font-bold block mb-2">
            Приоритетный источник
            </span>

            <div className="space-y-1.5 sm:space-y-2">
            {lyricsProvidersList.map((p) => {
                const isSelected = preferredProvider === p.id;
                return (
                    <div
                    key={p.id}
                    onClick={() => handleSelectPreferredProvider(p.id)}
                    className={`flex items-center justify-between py-3 cursor-pointer transition-all border-b border-white/[0.06] ${
                        isSelected
                        ? "bg-white/[0.08] text-white border border-white/15"
                        : "bg-white/[0.02] text-white/60 hover:text-white hover:bg-white/[0.04] border border-transparent"
                    }`}
                    >
                    <span className="text-xs sm:text-sm font-semibold">{p.name}</span>
                    {isSelected && <Check className="w-4 h-4 sm:w-4.5 sm:h-4.5 aspect-square text-[#ffcc00] shrink-0" />}
                    </div>
                );
            })}
            </div>
            </div>
            </div>
        );
    }

    if (currentSubpage !== "main") {
        const activeInfo = subpages.find((s) => s.key === currentSubpage)!;
        const Icon = activeInfo.icon;
        const rawCfg = tabConfigs[currentSubpage];
        const currentCfg = {
            glowEnabled: rawCfg?.glowEnabled ?? true,
            cosmosEnabled: rawCfg?.cosmosEnabled ?? true,
            brightness: rawCfg?.brightness ?? 100,
        };

        return (
            <div className="max-w-xl space-y-6 sm:space-y-8 select-none pt-4 pb-20">
            <button
            onClick={() => setCurrentSubpage("main")}
            className="flex items-center space-x-2 text-white/50 hover:text-white transition-colors"
            >
            <ArrowLeft className="w-4 h-4 aspect-square shrink-0" />
            <span className="text-xs sm:text-sm font-medium">Назад к настройкам</span>
            </button>

            <div className="flex items-center space-x-3 sm:space-x-4">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-white/[0.06] flex items-center justify-center text-[#ffcc00] shrink-0">
            <Icon className="w-5 h-5 aspect-square shrink-0" />
            </div>
            <div>
            <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">{activeInfo.label}</h1>
            <p className="text-[11px] sm:text-xs text-white/40 mt-0.5">Индивидуальные параметры раздела</p>
            </div>
            </div>

            <div className="space-y-4 sm:space-y-6 pt-4 border-t border-white/[0.06]">
            <div
            onClick={() => updateTabConfig(currentSubpage, { glowEnabled: !currentCfg.glowEnabled })}
            className="flex items-center justify-between py-2 cursor-pointer"
            >
            <div className="flex items-center space-x-3">
            <Sparkles className="w-4 h-4 sm:w-5 sm:h-5 aspect-square text-[#ffcc00] shrink-0" />
            <div>
            <span className="text-xs sm:text-sm text-white font-semibold block">Фоновое свечение</span>
            <p className="text-[11px] sm:text-xs text-white/40 mt-0.5">Эффект цветной ауры раздела</p>
            </div>
            </div>

            <div
            className={`w-10 sm:w-11 h-5 sm:h-6 rounded-full transition-colors flex items-center px-1 shrink-0 ${
                currentCfg.glowEnabled ? "bg-[#ffcc00]" : "bg-white/10"
            }`}
            >
            <div
            className={`w-3.5 sm:w-4 h-3.5 sm:h-4 aspect-square rounded-full bg-black transition-transform ${
                currentCfg.glowEnabled ? "translate-x-4 sm:translate-x-5" : "translate-x-0 bg-white/40"
            }`}
            />
            </div>
            </div>

            <div
            onClick={() => updateTabConfig(currentSubpage, { cosmosEnabled: !currentCfg.cosmosEnabled })}
            className="flex items-center justify-between py-2 cursor-pointer"
            >
            <div className="flex items-center space-x-3">
            <Orbit className="w-4 h-4 sm:w-5 sm:h-5 aspect-square text-[#ffcc00] shrink-0" />
            <div>
            <span className="text-xs sm:text-sm text-white font-semibold block">Фоновый космос</span>
            <p className="text-[11px] sm:text-xs text-white/40 mt-0.5">Звездное небо во время тишины или без ауры</p>
            </div>
            </div>

            <div
            className={`w-10 sm:w-11 h-5 sm:h-6 rounded-full transition-colors flex items-center px-1 shrink-0 ${
                currentCfg.cosmosEnabled ? "bg-[#ffcc00]" : "bg-white/10"
            }`}
            >
            <div
            className={`w-3.5 sm:w-4 h-3.5 sm:h-4 aspect-square rounded-full bg-black transition-transform ${
                currentCfg.cosmosEnabled ? "translate-x-4 sm:translate-x-5" : "translate-x-0 bg-white/40"
            }`}
            />
            </div>
            </div>

            {currentCfg.glowEnabled && (
                <div className="space-y-2.5 sm:space-y-3 pt-2">
                <div className="flex items-center justify-between">
                <span className="text-xs text-white/70">Яркость свечения</span>
                <EditableNumber value={currentCfg.brightness} min={0} max={100} step={1} unit="%" onChange={(v) => updateTabConfig(currentSubpage, { brightness: v })} className="text-xs font-mono font-bold text-white/75 hover:text-white transition-colors cursor-text" />
                </div>
                <input
                type="range"
                min="0"
                max="100"
                value={currentCfg.brightness}
                onChange={(e) => updateTabConfig(currentSubpage, { brightness: parseInt(e.target.value, 10) })}
                className="w-full h-1 sm:h-1.5 bg-white/10 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:h-3.5 sm:[&::-webkit-slider-thumb]:w-4 sm:[&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#ffcc00] [&::-webkit-slider-thumb]:shadow-[0_0_10px_rgba(255,204,0,0.5)]"
                />
                </div>
            )}
            </div>
            </div>
        );
    }

    return (
        <div className="max-w-xl space-y-8 sm:space-y-10 select-none pt-4 pb-20">
        <div>
        <h1 className="text-3xl sm:text-4xl font-black text-white tracking-tight">
        Настройки
        </h1>
        </div>



        <div className="flex items-center space-x-4 sm:space-x-5">
        {account?.avatarUrl ? (
            <img
            src={account.avatarUrl}
            alt={name}
            className="w-12 h-12 sm:w-16 sm:h-16 aspect-square rounded-full object-cover shadow-[0_0_25px_rgba(255,255,255,0.15)] border border-white/20 shrink-0"
            />
        ) : (
            <div className="w-12 h-12 sm:w-16 sm:h-16 aspect-square rounded-full bg-gradient-to-tr from-amber-400 to-yellow-300 flex items-center justify-center text-black font-extrabold text-xl sm:text-2xl shadow-[0_0_25px_rgba(255,204,0,0.4)] shrink-0">
            {name.charAt(0).toUpperCase()}
            </div>
        )}
        <div>
        <h2 className="text-lg sm:text-xl font-bold text-white">
        {name}
        </h2>
        <p className={`text-[11px] sm:text-xs font-semibold mt-0.5 ${account?.hasPlus ? "text-[#ffcc00]" : "text-white/45"}`}>
        {account ? (
            account.hasPlus ? "Яндекс Плюс активен" : "Без подписки Плюс (доступно только превью)"
        ) : failed ? (
            <button
                type="button"
                onClick={refresh}
                className="hover:text-[#ffcc00] transition-colors cursor-pointer"
            >
                Не удалось загрузить профиль · Повторить
            </button>
        ) : "Загрузка..."}
        </p>
        </div>
        </div>

        <div className="space-y-4 sm:space-y-6 pt-4 border-t border-white/[0.06]">
        <div
        onClick={handleMasterToggle}
        className="flex items-center justify-between py-2 cursor-pointer"
        >
        <div className="flex items-center space-x-3">
        <Sparkles className="w-4.5 h-4.5 sm:w-5 sm:h-5 aspect-square text-[#ffcc00] shrink-0" />
        <div>
        <span className="text-sm sm:text-base text-white font-bold block">Фоновое свечение (Аура)</span>
        <p className="text-[11px] sm:text-xs text-white/40 mt-0.5">Главный выключатель эффекта во всём приложении</p>
        </div>
        </div>

        <div
        className={`w-10 sm:w-11 h-5 sm:h-6 rounded-full transition-colors flex items-center px-1 shrink-0 ${
            masterEnabled ? "bg-[#ffcc00]" : "bg-white/10"
        }`}
        >
        <div
        className={`w-3.5 sm:w-4 h-3.5 sm:h-4 aspect-square rounded-full bg-black transition-transform ${
            masterEnabled ? "translate-x-4 sm:translate-x-5" : "translate-x-0 bg-white/40"
        }`}
        />
        </div>
        </div>

        <div
        onClick={handleCosmosToggle}
        className="flex items-center justify-between py-2 cursor-pointer"
        >
        <div className="flex items-center space-x-3">
        <Orbit className="w-4.5 h-4.5 sm:w-5 sm:h-5 aspect-square text-[#ffcc00] shrink-0" />
        <div>
        <span className="text-sm sm:text-base text-white font-bold block">Фоновый космос</span>
        <p className="text-[11px] sm:text-xs text-white/40 mt-0.5">Главный переключатель звездного неба</p>
        </div>
        </div>

        <div
        className={`w-10 sm:w-11 h-5 sm:h-6 rounded-full transition-colors flex items-center px-1 shrink-0 ${
            cosmosEnabled ? "bg-[#ffcc00]" : "bg-white/10"
        }`}
        >
        <div
        className={`w-3.5 sm:w-4 h-3.5 sm:h-4 aspect-square rounded-full bg-black transition-transform ${
            cosmosEnabled ? "translate-x-4 sm:translate-x-5" : "translate-x-0 bg-white/40"
        }`}
        />
        </div>
        </div>

        {masterEnabled && (
            <div className="space-y-2 sm:space-y-3 pt-1">
            <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2 text-white/80">
            <Sun className="w-4 h-4 sm:w-4.5 sm:h-4.5 aspect-square text-[#ffcc00] shrink-0" />
            <span className="text-xs sm:text-sm font-semibold">Общая яркость фонового свечения</span>
            </div>
            <EditableNumber value={masterBrightness} min={0} max={100} step={1} unit="%" onChange={(v) => { setMasterBrightness(v); localStorage.setItem("wyandexmusic_aura_brightness", String(v)); window.dispatchEvent(new Event("aura-settings-updated")); }} className="text-xs font-mono font-bold text-white/75 hover:text-white transition-colors cursor-text" />
            </div>

            <input
            type="range"
            min="0"
            max="100"
            value={masterBrightness}
            onChange={handleMasterBrightnessChange}
            className="w-full h-1 sm:h-1.5 bg-white/10 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:h-3.5 sm:[&::-webkit-slider-thumb]:w-4 sm:[&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#ffcc00] [&::-webkit-slider-thumb]:shadow-[0_0_10px_rgba(255,204,0,0.5)]"
            />
            </div>
        )}

        <div className="space-y-2 sm:space-y-3 pt-1">
        <div className="flex items-center justify-between">
        <div className="flex items-center space-x-2 text-white/80">
        <ImageIcon className="w-4 h-4 sm:w-4.5 sm:h-4.5 aspect-square text-[#ffcc00] shrink-0" />
        <span className="text-xs sm:text-sm font-semibold">Яркость обложек треков</span>
        </div>
        <EditableNumber value={coverBrightness} min={0} max={100} step={1} unit="%" onChange={(v) => { setCoverBrightness(v); localStorage.setItem("wyandexmusic_cover_brightness", String(v)); window.dispatchEvent(new Event("cover-settings-updated")); }} className="text-xs font-mono font-bold text-white/75 hover:text-white transition-colors cursor-text" />
        </div>

        <input
        type="range"
        min="0"
        max="100"
        value={coverBrightness}
        onChange={handleCoverBrightnessChange}
        className="w-full h-1 sm:h-1.5 bg-white/10 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:h-3.5 sm:[&::-webkit-slider-thumb]:w-4 sm:[&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#ffcc00] [&::-webkit-slider-thumb]:shadow-[0_0_10px_rgba(255,204,0,0.5)]"
        />
        </div>

        {masterEnabled && (
            <>
            <div className="space-y-2 sm:space-y-3 pt-1">
            <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2 text-white/80">
            <Activity className="w-4 h-4 sm:w-4.5 sm:h-4.5 aspect-square text-[#ffcc00] shrink-0" />
            <span className="text-xs sm:text-sm font-semibold">Скорость смены цвета фона</span>
            </div>
            <EditableNumber value={transitionDuration} min={0.5} max={5} step={0.5} unit=" сек" onChange={(v) => { setTransitionDuration(v); localStorage.setItem("wyandexmusic_aura_transition", String(v)); window.dispatchEvent(new Event("aura-settings-updated")); }} className="text-xs font-mono font-bold text-white/75 hover:text-white transition-colors cursor-text" />
            </div>

            <input
            type="range"
            min="0.5"
            max="5"
            step="0.5"
            value={transitionDuration}
            onChange={handleTransitionChange}
            className="w-full h-1 sm:h-1.5 bg-white/10 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:h-3.5 sm:[&::-webkit-slider-thumb]:w-4 sm:[&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#ffcc00] [&::-webkit-slider-thumb]:shadow-[0_0_10px_rgba(255,204,0,0.5)]"
            />
            </div>

            <div className="space-y-2 sm:space-y-3 pt-1">
            <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2 text-white/80">
            <Gauge className="w-4 h-4 sm:w-4.5 sm:h-4.5 aspect-square text-[#ffcc00] shrink-0" />
            <span className="text-xs sm:text-sm font-semibold">Скорость анимации движения ауры</span>
            </div>
            <EditableNumber value={animSpeed} min={0.5} max={2.5} step={0.25} unit="x" onChange={(v) => { setAnimSpeed(v); localStorage.setItem("wyandexmusic_aura_anim_speed", String(v)); window.dispatchEvent(new Event("aura-settings-updated")); }} className="text-xs font-mono font-bold text-white/75 hover:text-white transition-colors cursor-text" />
            </div>

            <input
            type="range"
            min="0.5"
            max="2.5"
            step="0.25"
            value={animSpeed}
            onChange={handleAnimSpeedChange}
            className="w-full h-1 sm:h-1.5 bg-white/10 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:h-3.5 sm:[&::-webkit-slider-thumb]:w-4 sm:[&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#ffcc00] [&::-webkit-slider-thumb]:shadow-[0_0_10px_rgba(255,204,0,0.5)]"
            />
            </div>
            </>
        )}

        <div className="space-y-2 pt-4 border-t border-white/[0.06]">
        <span className="text-xs uppercase tracking-wider text-white/40 font-bold block mb-2 sm:mb-3">
        Настройки разделов
        </span>

        <div className="space-y-1">
        {subpages.map((item) => {
            const Icon = item.icon;
            return (
                <div
                key={item.key}
                onClick={() => setCurrentSubpage(item.key)}
                className="flex items-center justify-between py-2.5 border-b border-white/[0.045] hover:translate-x-1 transition-all cursor-pointer group"
                >
                <div className="flex items-center space-x-3 sm:space-x-4">
                <Icon className="w-4.5 h-4.5 sm:w-5 sm:h-5 aspect-square text-white/40 group-hover:text-[#ffcc00] transition-colors shrink-0" />
                <span className="text-xs sm:text-sm font-semibold text-white/80 group-hover:text-white transition-colors">
                {item.label}
                </span>
                </div>

                <ChevronRight className="w-4 h-4 sm:w-4.5 sm:h-4.5 aspect-square text-white/20 group-hover:text-white group-hover:translate-x-0.5 transition shrink-0" />
                </div>
            );
        })}
        </div>
        </div>
        </div>


        <div className="pt-4 border-t border-white/[0.06]">
        <button
        onClick={onLogout}
        className="group flex items-center space-x-2.5 px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-semibold text-red-400 hover:text-white bg-red-500/10 hover:bg-red-500/20 transition-all duration-200 border border-red-500/15"
        >
        <LogOut className="w-4 h-4 aspect-square transition-transform group-hover:-translate-x-0.5 shrink-0" />
        <span>Выйти из аккаунта</span>
        </button>
        </div>
        </div>
    );
}
