import { Search, X } from "lucide-react";

interface TrackSearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  resultCount?: number;
  totalCount?: number;
}

export default function TrackSearchField({
  value,
  onChange,
  placeholder = "Поиск по названию или исполнителю",
  resultCount,
  totalCount,
}: TrackSearchFieldProps) {
  const isFiltering = value.trim().length > 0;
  const showCounter = isFiltering && resultCount !== undefined && totalCount !== undefined;

  return (
    <div className="space-y-1.5">
    <div className="relative border-b border-white/10 focus-within:border-[#ffcc00] transition-colors pb-2">
    <Search className="absolute left-0 top-1/2 -translate-y-1/2 text-white/40 w-4 h-4 sm:w-5 sm:h-5 aspect-square shrink-0" />
    <input
    type="text"
    value={value}
    onChange={(e) => onChange(e.target.value)}
    placeholder={placeholder}
    className="w-full bg-transparent pl-6 sm:pl-8 pr-8 py-1 text-sm sm:text-base font-semibold text-white placeholder:text-white/25 focus:outline-none"
    />
    {isFiltering && (
      <button
      onClick={() => onChange("")}
      className="absolute right-0 top-1/2 -translate-y-1/2 text-white/40 hover:text-white transition"
      >
      <X className="w-4 h-4 sm:w-5 sm:h-5 aspect-square shrink-0" />
      </button>
    )}
    </div>

    {showCounter && (
      <p className="text-[11px] sm:text-xs text-white/35">
      Найдено {resultCount}
      {resultCount !== totalCount ? ` из ${totalCount}` : ""}
      </p>
    )}
    </div>
  );
}
