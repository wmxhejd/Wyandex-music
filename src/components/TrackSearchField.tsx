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
      <div className="flex items-center gap-2.5 border-b border-white/[0.12] focus-within:border-white/55 pb-2 transition-colors">
        <Search className="text-white/35 w-4 h-4 aspect-square shrink-0" />
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="flex-1 min-w-0 bg-transparent text-sm font-medium text-white placeholder:text-white/28 focus:outline-none"
        />
        {isFiltering && (
          <button onClick={() => onChange("")} className="nx-bare-btn !p-0.5 text-white/38 hover:text-white">
            <X className="w-4 h-4 aspect-square shrink-0" />
          </button>
        )}
      </div>
      {showCounter && (
        <p className="text-[11px] text-white/34">
          {resultCount}
          {resultCount !== totalCount ? ` / ${totalCount}` : ""}
        </p>
      )}
    </div>
  );
}
