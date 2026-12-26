import { useEffect, useRef, useState } from "react";

interface EditableNumberProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (value: number) => void;
  className?: string;
}

export default function EditableNumber({
  value,
  min,
  max,
  step = 1,
  unit = "",
  onChange,
  className = "text-xs font-mono text-white/70 hover:text-white transition-colors cursor-text",
}: EditableNumberProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(value));
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!editing) setDraft(String(value));
  }, [value, editing]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const clamp = (n: number) => {
    const decimals = (String(step).split(".")[1] || "").length;
    const c = Math.max(min, Math.min(max, n));
    return decimals > 0 ? Number(c.toFixed(decimals)) : Math.round(c);
  };

  const commit = () => {
    setEditing(false);
    const normalized = draft.replace(",", ".").trim();
    const parsed = parseFloat(normalized);
    if (Number.isFinite(parsed)) {
      const next = clamp(parsed);
      if (next !== value) onChange(next);
      setDraft(String(next));
    } else {
      setDraft(String(value));
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const bigStep = max - min >= 50 && step === 1 ? 5 : step;
    const next = clamp(value + (e.deltaY < 0 ? 1 : -1) * bigStep);
    if (next !== value) onChange(next);
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onWheel={handleWheel}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") {
            setDraft(String(value));
            setEditing(false);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            const n = clamp((parseFloat(draft.replace(",", ".")) || value) + step);
            setDraft(String(n));
            onChange(n);
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            const n = clamp((parseFloat(draft.replace(",", ".")) || value) - step);
            setDraft(String(n));
            onChange(n);
          }
        }}
        className="w-12 text-right text-xs font-mono font-semibold text-white bg-transparent border-none p-0 leading-none focus:outline-none caret-white selection:bg-white/18 selection:text-white"
      />
    );
  }

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        setDraft(String(value));
        setEditing(true);
      }}
      onWheel={handleWheel}
      className={`bg-transparent border-none p-0 leading-none ${className}`}
    >
      <span>{value}{unit}</span>
    </button>
  );
}
