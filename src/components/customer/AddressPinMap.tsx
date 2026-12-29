"use client";

import dynamic from "next/dynamic";
import type { AddressPinMapProps } from "./AddressPinMapInner";

const AddressPinMapDynamic = dynamic(() => import("./AddressPinMapInner"), {
  ssr: false,
  loading: () => (
    <div className="flex h-[200px] w-full animate-pulse items-center justify-center rounded-xl border border-[#EAECEF] bg-[#F4F5F7] text-[12px] font-medium text-[#686B78]">
      Loading map pin selector...
    </div>
  ),
});

export function AddressPinMap(props: AddressPinMapProps) {
  return <AddressPinMapDynamic {...props} />;
}
