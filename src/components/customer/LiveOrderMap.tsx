"use client";

import dynamic from "next/dynamic";
import type { LiveOrderMapProps } from "./LiveOrderMapInner";

const LiveOrderMapInner = dynamic(() => import("./LiveOrderMapInner"), {
  ssr: false,
  loading: () => (
    <div className="flex h-[260px] w-full items-center justify-center rounded-2xl border border-[#EAECEF] bg-[#F4F5F7] text-[12px] font-semibold text-[#686B78] md:h-[320px]">
      Loading live map...
    </div>
  ),
});

export function LiveOrderMap(props: LiveOrderMapProps) {
  return <LiveOrderMapInner {...props} />;
}
