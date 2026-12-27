import Link from "next/link";

export function CustomerFooter() {
  return (
    <footer className="mt-8 border-t border-[#EAECEF] bg-white py-6">
      <div className="mx-auto flex w-full max-w-md flex-col items-center gap-3 px-4 text-center text-[12px] text-[#686B78] md:max-w-5xl">
        <nav
          aria-label="Legal and support"
          className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 font-semibold text-[#111827]"
        >
          <Link href="/privacy" className="hover:text-[#00A859]">
            Privacy Policy
          </Link>
          <Link href="/terms" className="hover:text-[#00A859]">
            Terms &amp; Conditions
          </Link>
          <Link href="/refund-policy" className="hover:text-[#00A859]">
            Refund Policy
          </Link>
          <Link href="/contact" className="hover:text-[#00A859]">
            Contact Us
          </Link>
        </nav>

        <nav
          aria-label="Partner portals"
          className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] font-medium text-[#686B78]"
        >
          <Link
            href="/merchant"
            prefetch={false}
            className="hover:text-[#111827]"
          >
            Partner Kitchen
          </Link>
          <span>•</span>
          <Link href="/driver" prefetch={false} className="hover:text-[#111827]">
            Delivery Partner
          </Link>
          <span>•</span>
          <Link href="/admin" prefetch={false} className="hover:text-[#111827]">
            Admin
          </Link>
        </nav>

        <p className="text-[11px] text-[#686B78]">
          © 2026 Food Direct. Owned and operated by MUDUNURI PRASHANTH.
        </p>
      </div>
    </footer>
  );
}
