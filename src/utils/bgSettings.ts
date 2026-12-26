import { useEffect, useState } from "react";

export type AuraStyle = "silk" | "horizon" | "corona" | "minimal";

export interface BgSettings {
  auraStyle: AuraStyle;
  auraSaturation: number;
  auraPauseDim: number;
  cosmosDensity: number;
  cosmosBrightness: number;
  cosmosDrift: number;
  cosmosMeteors: boolean;
  cosmosNebula: boolean;
  cosmosGrain: boolean;
  starOverAura: number;
}

export const BG_SETTINGS_KEY = "wyandexmusic_bg_settings";
export const BG_SETTINGS_EVENT = "bg-settings-updated";

export const DEFAULT_BG_SETTINGS: BgSettings = {
  auraStyle: "silk",
  auraSaturation: 118,
  auraPauseDim: 22,
  cosmosDensity: 135,
  cosmosBrightness: 82,
  cosmosDrift: 0.7,
  cosmosMeteors: true,
  cosmosNebula: true,
  cosmosGrain: true,
  starOverAura: 45,
};

export function readBgSettings(): BgSettings {
  const raw = localStorage.getItem(BG_SETTINGS_KEY);
  if (!raw) return DEFAULT_BG_SETTINGS;
  try {
    const parsed = JSON.parse(raw) as Partial<BgSettings>;
    const style = parsed.auraStyle;
    return {
      auraStyle:
        style === "silk" || style === "horizon" || style === "corona" || style === "minimal"
          ? style
          : DEFAULT_BG_SETTINGS.auraStyle,
      auraSaturation:
        typeof parsed.auraSaturation === "number"
          ? Math.max(40, Math.min(160, parsed.auraSaturation))
          : DEFAULT_BG_SETTINGS.auraSaturation,
      auraPauseDim:
        typeof parsed.auraPauseDim === "number"
          ? Math.max(0, Math.min(100, parsed.auraPauseDim))
          : DEFAULT_BG_SETTINGS.auraPauseDim,
      cosmosDensity:
        typeof parsed.cosmosDensity === "number"
          ? Math.max(25, Math.min(240, Math.round(parsed.cosmosDensity)))
          : DEFAULT_BG_SETTINGS.cosmosDensity,
      cosmosBrightness:
        typeof parsed.cosmosBrightness === "number"
          ? Math.max(15, Math.min(130, parsed.cosmosBrightness))
          : DEFAULT_BG_SETTINGS.cosmosBrightness,
      cosmosDrift:
        typeof parsed.cosmosDrift === "number"
          ? Math.max(0, Math.min(2, parsed.cosmosDrift))
          : DEFAULT_BG_SETTINGS.cosmosDrift,
      cosmosMeteors:
        typeof parsed.cosmosMeteors === "boolean"
          ? parsed.cosmosMeteors
          : DEFAULT_BG_SETTINGS.cosmosMeteors,
      cosmosNebula:
        typeof parsed.cosmosNebula === "boolean"
          ? parsed.cosmosNebula
          : DEFAULT_BG_SETTINGS.cosmosNebula,
      cosmosGrain:
        typeof parsed.cosmosGrain === "boolean"
          ? parsed.cosmosGrain
          : DEFAULT_BG_SETTINGS.cosmosGrain,
      starOverAura:
        typeof parsed.starOverAura === "number"
          ? Math.max(0, Math.min(100, parsed.starOverAura))
          : DEFAULT_BG_SETTINGS.starOverAura,
    };
  } catch {
    return DEFAULT_BG_SETTINGS;
  }
}

export function saveBgSettings(partial: Partial<BgSettings>): BgSettings {
  const next = { ...readBgSettings(), ...partial };
  localStorage.setItem(BG_SETTINGS_KEY, JSON.stringify(next));
  window.dispatchEvent(new Event(BG_SETTINGS_EVENT));
  return next;
}

export function useBgSettings(): BgSettings {
  const [settings, setSettings] = useState<BgSettings>(() => readBgSettings());

  useEffect(() => {
    const sync = () => setSettings(readBgSettings());
    window.addEventListener(BG_SETTINGS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(BG_SETTINGS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return settings;
}
