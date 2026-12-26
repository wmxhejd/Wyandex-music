import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Sparkles } from "lucide-react";
import WindowControls from "./player/WindowControls";
import AuraBackground from "./player/AuraBackground";
import appLogo from "../../src-tauri/icons/app-icon.png";

interface LoginScreenProps {
  onLoginSuccess: () => void;
}

export default function LoginScreen({ onLoginSuccess }: LoginScreenProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const unlisten = listen("auth-success", () => {
      setLoading(false);
      onLoginSuccess();
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, [onLoginSuccess]);

  const handleLogin = async () => {
    setLoading(true);
    setError("");

    try {
      await invoke("open_auth_window");
    } catch (err) {
      console.error(err);
      setError(String(err) || "Не удалось открыть окно авторизации");
      setLoading(false);
    }
  };

  return (
    <div className="relative flex items-center justify-center h-screen w-screen overflow-hidden bg-[#060609] select-none">
      <AuraBackground
        colors={{ c1: "#ffcc00", c2: "#5e35b1", c3: "#2979ff" }}
        isPlaying={false}
        brightness={70}
        glowEnabled={false}
        cosmosEnabled={true}
      />
      <div data-tauri-drag-region className="absolute top-0 left-0 right-16 h-10 z-30" />
      <div className="absolute top-2.5 right-3.5 z-40 flex items-center pointer-events-auto">
        <WindowControls />
      </div>

      <div className="relative z-10 w-full max-w-xs mx-auto flex flex-col items-center text-center px-6 nx-view-in">
        <img
          src={appLogo}
          alt="Wyandexmusic"
          className="w-16 h-16 aspect-square object-contain mb-5 shrink-0"
        />
        <h1 className="text-3xl font-semibold text-white tracking-[-0.03em] mb-8">
          Wyandexmusic
        </h1>

        {error && (
          <div className="mb-5 w-full bg-rose-500/10 border border-rose-400/20 rounded-xl p-3 text-rose-300 text-xs">
            {error}
          </div>
        )}

        <button
          onClick={handleLogin}
          disabled={loading}
          className="w-full rounded-xl bg-[#ffcc00] hover:bg-[#ffd633] active:scale-[0.98] text-black font-bold py-3 px-5 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 text-sm cursor-pointer"
        >
          {loading ? (
            <>
              <span className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin shrink-0" />
              <span>Вход...</span>
            </>
          ) : (
            <>
              <span>Войти через Яндекс</span>
              <Sparkles className="w-4 h-4 aspect-square shrink-0" />
            </>
          )}
        </button>
      </div>
    </div>
  );
}
