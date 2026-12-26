import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, Square, X } from "lucide-react";

export default function WindowControls() {
  const appWindow = getCurrentWindow();

  return (
    <div className="flex items-center gap-0.5 select-none">
      <button
        onClick={() => appWindow.minimize()}
        className="w-8 h-7 flex items-center justify-center rounded-md text-white/42 hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
      >
        <Minus className="w-3.5 h-3.5 aspect-square shrink-0" />
      </button>
      <button
        onClick={() => appWindow.toggleMaximize()}
        className="w-8 h-7 flex items-center justify-center rounded-md text-white/42 hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
      >
        <Square className="w-2.5 h-2.5 aspect-square shrink-0" />
      </button>
      <button
        onClick={() => appWindow.close()}
        className="w-8 h-7 flex items-center justify-center rounded-md text-white/42 hover:text-white hover:bg-rose-500/85 transition cursor-pointer"
      >
        <X className="w-3.5 h-3.5 aspect-square shrink-0" />
      </button>
    </div>
  );
}
