import { Radio, Heart, ListMusic, History, Search, Settings as SettingsIcon } from "lucide-react";

interface SidebarProps {
  currentView: string;
  onViewChange: (view: "search" | "wave" | "liked" | "playlists" | "history" | "settings") => void;
}

export default function Sidebar({ currentView, onViewChange }: SidebarProps) {

  const items = [
    { key: "search", label: "Поиск", icon: Search, curve: "translate-x-14 hover:translate-x-16", arc: "md:translate-x-10 md:hover:translate-x-12" },
    { key: "wave", label: "Моя волна", icon: Radio, curve: "translate-x-8 hover:translate-x-10", arc: "md:translate-x-5 md:hover:translate-x-7" },
    { key: "liked", label: "Любимые треки", icon: Heart, curve: "translate-x-3 hover:translate-x-5", arc: "md:translate-x-1.5 md:hover:translate-x-3.5" },
    { key: "playlists", label: "Плейлисты", icon: ListMusic, curve: "translate-x-1 hover:translate-x-3", arc: "md:translate-x-1.5 md:hover:translate-x-3.5" },
    { key: "history", label: "История", icon: History, curve: "translate-x-6 hover:translate-x-8", arc: "md:translate-x-5 md:hover:translate-x-7" },
    { key: "settings", label: "Настройки", icon: SettingsIcon, curve: "translate-x-14 hover:translate-x-16", arc: "md:translate-x-10 md:hover:translate-x-12" },
  ] as const;

  return (
    <aside className="w-20 md:w-64 lg:w-72 h-full flex-shrink-0 z-30 flex flex-col justify-center select-none pointer-events-none pl-3 md:pl-5">
      <nav className="flex flex-col gap-4 sm:gap-4.5 pointer-events-auto">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = currentView === item.key;
          return (
            <button
              key={item.key}
              type="button"
              aria-label={item.label}
              onClick={() => onViewChange(item.key)}
              className={`group flex items-center gap-3.5 py-1.5 w-max transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] cursor-pointer bg-transparent border-none ${item.arc} ${
                isActive ? "text-white" : "text-white/36 hover:text-white"
              }`}
            >
              <Icon
                className={`w-[21px] h-[21px] aspect-square shrink-0 transition-all duration-250 ${
                  isActive
                    ? "text-white scale-105"
                    : "text-current group-hover:scale-105"
                }`}
                strokeWidth={isActive ? 2.3 : 1.75}
              />
              <span
                className={`hidden md:inline text-[15px] whitespace-nowrap transition-all duration-250 ${
                  isActive ? "font-bold text-white" : "font-medium"
                }`}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>
    </aside>
  );
}
