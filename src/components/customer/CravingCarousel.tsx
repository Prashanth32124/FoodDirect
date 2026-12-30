"use client";

import { CRAVINGS } from "@/lib/food-catalog";
import { FoodImage } from "./FoodImage";

interface CravingCarouselProps {
  selectedCraving: string | null;
  onSelectCraving: (id: string | null) => void;
  availableCravingIds?: ReadonlySet<string>;
  loading?: boolean;
}

export function CravingCarousel({
  selectedCraving,
  onSelectCraving,
  availableCravingIds,
  loading = false,
}: CravingCarouselProps) {
  if (loading) {
    return (
      <section aria-labelledby="cravings-heading" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2
            id="cravings-heading"
            className="text-[17px] font-extrabold tracking-tight text-[#111827]"
          >
            What&apos;s on your mind?
          </h2>
        </div>
        <div className="no-scrollbar flex gap-3.5 overflow-x-auto pb-1">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className="flex shrink-0 flex-col items-center gap-1.5"
              aria-hidden="true"
            >
              <div className="size-[72px] animate-pulse rounded-full bg-[#F4F5F7] sm:size-20" />
              <div className="h-3 w-12 animate-pulse rounded bg-[#F4F5F7]" />
            </div>
          ))}
        </div>
      </section>
    );
  }

  const visibleCravings = availableCravingIds
    ? CRAVINGS.filter((c) => availableCravingIds.has(c.id))
    : CRAVINGS;

  if (visibleCravings.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="cravings-heading" className="space-y-3">
      <div className="flex items-center justify-between">
        <h2
          id="cravings-heading"
          className="text-[17px] font-extrabold tracking-tight text-[#111827]"
        >
          What&apos;s on your mind?
        </h2>
        {selectedCraving && (
          <button
            type="button"
            onClick={() => onSelectCraving(null)}
            className="text-xs font-bold text-[#00A859] hover:text-[#008F4C]"
          >
            Clear
          </button>
        )}
      </div>

      <div className="no-scrollbar flex gap-3.5 overflow-x-auto pb-1">
        {visibleCravings.map((craving) => {
          const isActive = selectedCraving === craving.id;
          return (
            <button
              key={craving.id}
              type="button"
              onClick={() => onSelectCraving(isActive ? null : craving.id)}
              className="group flex shrink-0 flex-col items-center gap-1.5 focus:outline-none"
            >
              <div
                className={`relative size-[72px] overflow-hidden rounded-full bg-[#F4F5F7] transition-all sm:size-20 ${
                  isActive
                    ? "ring-2 ring-[#00A859] ring-offset-2"
                    : "ring-1 ring-[#EAECEF] group-hover:ring-[#00A859]/50"
                }`}
              >
                <FoodImage
                  src={craving.image}
                  alt={craving.label}
                  sizes="80px"
                  className="object-cover transition-transform duration-300 group-hover:scale-105"
                />
              </div>
              <span
                className={`text-[12px] tracking-tight ${
                  isActive
                    ? "font-extrabold text-[#00A859]"
                    : "font-semibold text-[#111827]"
                }`}
              >
                {craving.label}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
