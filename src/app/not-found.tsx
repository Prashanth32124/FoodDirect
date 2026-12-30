import Link from "next/link";
import { ArrowLeft, Headphones, SearchX } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-[#F4F5F7] px-4 py-12 text-[#111827]">
      <div className="w-full max-w-md space-y-5 rounded-3xl border border-[#EAECEF] bg-white p-8 text-center shadow-sm">
        <div className="flex items-center justify-center gap-2.5">
          <BrandLogo size={40} priority />
          <span className="text-xl font-extrabold tracking-tight text-[#111827]">
            Food Direct
          </span>
        </div>

        <div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-[#00A859]/10 text-[#00A859]">
          <SearchX className="size-7" />
        </div>

        <div className="space-y-1.5">
          <p className="text-[11px] font-extrabold tracking-widest text-[#008F4C] uppercase">
            404 • Not Found
          </p>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#111827]">
            Page not found
          </h1>
          <p className="text-[13px] leading-relaxed text-[#686B78]">
            The page you&apos;re looking for may have moved or no longer exists.
            Head back to browse verified Vijayawada kitchens at exact dine-in
            prices.
          </p>
        </div>

        <div className="flex flex-col gap-2.5 pt-1 sm:flex-row">
          <Link
            href="/"
            className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#00A859] px-4 text-[13px] font-bold text-white transition-colors hover:bg-[#008F4C]"
          >
            <ArrowLeft className="size-4" />
            <span>Browse Vijayawada Kitchens</span>
          </Link>
          <Link
            href="/contact"
            className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-4 text-[13px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
          >
            <Headphones className="size-4 text-[#00A859]" />
            <span>Contact Support</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
