import { useEffect, useRef } from "react";
import { Volume2, VolumeX } from "lucide-react";

interface VolumeSliderProps {
  volume: number;
  onVolumeChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  isDraggingRef: React.MutableRefObject<boolean>;
}

export default function VolumeSlider({ volume, onVolumeChange, isDraggingRef }: VolumeSliderProps) {
  const pct = Math.max(0, Math.min(100, volume));
  const prevVolRef = useRef(volume > 0 ? volume : 80);
  useEffect(() => {
    if (volume > 0) prevVolRef.current = volume;
  }, [volume]);
  const handleToggleMute = () => {
    const next = volume > 0 ? 0 : (prevVolRef.current > 0 ? prevVolRef.current : 80);
    if (volume > 0) prevVolRef.current = volume;
    onVolumeChange({ target: { value: String(next) }, currentTarget: { value: String(next) } } as unknown as React.ChangeEvent<HTMLInputElement>);
  };
  const isMuted = pct === 0;

  return (
    <div data-wheel-range="1" className="flex items-center gap-2 shrink-0 group">
      <button type="button" onClick={handleToggleMute} aria-label={isMuted ? "Включить звук" : "Выключить звук"} className="text-white/72 hover:text-white transition-colors cursor-pointer shrink-0 flex items-center justify-center">
        {isMuted ? <VolumeX className="w-4 h-4 aspect-square shrink-0" /> : <Volume2 className="w-4 h-4 aspect-square shrink-0" />}
      </button>
      <div className="relative w-20 sm:w-24 h-6 flex items-center">
        <div className="w-full h-[4px] rounded-full bg-white/[0.2] overflow-hidden pointer-events-none">
          <div className="h-full rounded-full bg-white/90 group-hover:bg-white transition-[background-color]" style={{ width: String(pct) + "%" }} />
        </div>
        <div
          className="w-3 h-3 rounded-full bg-white shadow-[0_1px_6px_rgba(0,0,0,0.5)] absolute -translate-x-1/2 opacity-85 group-hover:opacity-100 group-hover:scale-110 transition-all pointer-events-none"
          style={{ left: String(pct) + "%" }}
        />
        <input
          type="range"
          min="0"
          max="100"
          step="1"
          value={volume}
          onMouseDown={() => { isDraggingRef.current = true; }}
          onTouchStart={() => { isDraggingRef.current = true; }}
          onMouseUp={() => { isDraggingRef.current = false; }}
          onTouchEnd={() => { isDraggingRef.current = false; }}
          onChange={onVolumeChange}
          aria-label={`Громкость: ${Math.round(volume)}%`}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
      </div>
    </div>
  );
}
