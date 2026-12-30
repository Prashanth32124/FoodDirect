"use client";

import { ArrowUpDown, BadgePercent, Clock, Sparkles, Store, Tag, X } from "lucide-react";
import type { FilterKey, SortMode } from "@/lib/restaurant-discovery";
import { VegNonVegIcon } from "./VegNonVegIcon";

export type { FilterKey, SortMode };

interface FilterPillsProps {
  activeFilters: Set<FilterKey>;
  onToggleFilter: (key: FilterKey) => void;
  sortMode: SortMode;
  onCycleSort: () => void;
  hasActiveControls?: boolean;
  onClearAll?: () => void;
}

export function FilterPills({
  activeFilters,
  onToggleFilter,
  sortMode,
  onCycleSort,
  hasActiveControls = false,
  onClearAll,
}: FilterPillsProps) {
  const pills: Array<{
    key: FilterKey;
    label: string;
    activeClass: string;
    inactiveAccent?: string;
    icon: React.ReactNode;
  }> = [
    {
      key: "openNow",
      label: "Open Now",
      activeClass: "border-[#00A859] bg-[#00A859] text-white",
      icon: <Store className="size-3.5" />,
    },
    {
      key: "under25Mins",
      label: "Under 25 mins",
      activeClass: "border-[#00A859] bg-[#00A859] text-white",
      icon: <Clock className="size-3.5" />,
    },
    {
      key: "pureVeg",
      label: "Pure Veg",
      activeClass: "border-[#0F8A65] bg-[#0F8A65] text-white",
      icon: <VegNonVegIcon isVeg={true} size={13} />,
    },
    {
      key: "under99",
      label: "Under ₹99",
      activeClass: "border-[#FF2E7E] bg-[#FF2E7E] text-white",
      inactiveAccent: "text-[#FF2E7E]",
      icon: <Tag className="size-3.5" />,
    },
  ];

  const sortLabel =
    sortMode === "priceLowToHigh" ? "Sort: Lowest Price" : "Sort: Nearest";

  return (
    <div className="space-y-2">
      {/* Static non-interactive platform guarantees */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 rounded-md bg-[#00A859]/10 px-2.5 py-1 text-[11px] font-bold text-[#008F4C]">
          <BadgePercent className="size-3.5" />
          <span>Menu Price Only</span>
        </span>
        <span className="inline-flex items-center gap-1 rounded-md bg-[#FF2E7E]/10 px-2.5 py-1 text-[11px] font-bold text-[#FF2E7E]">
          <Sparkles className="size-3.5" />
          <span>Zero Platform Fee</span>
        </span>
      </div>

      {/* Real interactive filters & sort */}
      <div
        className="no-scrollbar flex items-center gap-2 overflow-x-auto py-1"
        role="group"
        aria-label="Filter and sort restaurants"
      >
        {pills.map(({ key, label, activeClass, inactiveAccent, icon }) => {
          const isActive = activeFilters.has(key);
          return (
            <button
              key={key}
              type="button"
              onClick={() => onToggleFilter(key)}
              aria-pressed={isActive}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-[12px] font-bold tracking-tight transition-colors ${
                isActive
                  ? activeClass
                  : `border-[#EAECEF] bg-white hover:bg-[#F4F5F7] ${inactiveAccent ?? "text-[#111827]"}`
              }`}
            >
              <span className="shrink-0">{icon}</span>
              <span className={isActive ? "text-white" : "text-[#111827]"}>
                {label}
              </span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={onCycleSort}
          aria-pressed={sortMode !== "nearest"}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-[12px] font-bold tracking-tight transition-colors ${
            sortMode !== "nearest"
              ? "border-[#111827] bg-[#111827] text-white"
              : "border-[#EAECEF] bg-white text-[#111827] hover:bg-[#F4F5F7]"
          }`}
        >
          <ArrowUpDown className="size-3.5 shrink-0" />
          <span>{sortLabel}</span>
        </button>

        {hasActiveControls && onClearAll && (
          <button
            type="button"
            onClick={onClearAll}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#D32F2F]/30 bg-[#D32F2F]/5 px-3 py-2 text-[12px] font-bold text-[#D32F2F] transition-colors hover:bg-[#D32F2F]/10"
          >
            <X className="size-3.5 shrink-0" />
            <span>Clear filters</span>
          </button>
        )}
      </div>
    </div>
  );
}
