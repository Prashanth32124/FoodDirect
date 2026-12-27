"use client";

import { BadgePercent, Clock, Sparkles, Tag } from "lucide-react";
import { VegNonVegIcon } from "./VegNonVegIcon";

export type FilterKey =
  | "under99"
  | "menuPrice"
  | "zeroPlatformFee"
  | "pureVeg"
  | "fastDelivery";

interface FilterPillsProps {
  activeFilters: Set<FilterKey>;
  onToggleFilter: (key: FilterKey) => void;
}

export function FilterPills({ activeFilters, onToggleFilter }: FilterPillsProps) {
  const pills: Array<{
    key: FilterKey;
    label: string;
    activeClass: string;
    inactiveAccent?: string;
    icon: React.ReactNode;
  }> = [
    {
      key: "under99",
      label: "Under ₹99",
      activeClass: "border-[#FF2E7E] bg-[#FF2E7E] text-white",
      inactiveAccent: "text-[#FF2E7E]",
      icon: <Tag className="size-3.5" />,
    },
    {
      key: "menuPrice",
      label: "Menu Price Only",
      activeClass: "border-[#00A859] bg-[#00A859] text-white",
      icon: <BadgePercent className="size-3.5" />,
    },
    {
      key: "zeroPlatformFee",
      label: "Zero Platform Fee",
      activeClass: "border-[#00A859] bg-[#00A859] text-white",
      icon: <Sparkles className="size-3.5" />,
    },
    {
      key: "pureVeg",
      label: "Pure Veg",
      activeClass: "border-[#0F8A65] bg-[#0F8A65] text-white",
      icon: <VegNonVegIcon isVeg={true} size={13} />,
    },
    {
      key: "fastDelivery",
      label: "Fast Delivery",
      activeClass: "border-[#00A859] bg-[#00A859] text-white",
      icon: <Clock className="size-3.5" />,
    },
  ];

  return (
    <div
      className="no-scrollbar flex items-center gap-2 overflow-x-auto py-1"
      role="group"
      aria-label="Filter restaurants"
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
    </div>
  );
}
