import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AdminShell } from "../../admin-shell";
import { RestaurantManager } from "./restaurant-manager";

export const metadata: Metadata = {
  title: "Manage Restaurant Menu",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function RestaurantDetailPage({ params }: PageProps) {
  const { id } = await params;

  return (
    <AdminShell>
      <div className="mb-4">
        <Link
          href="/admin"
          className="inline-flex items-center gap-1.5 rounded-full bg-[#F4F5F7] px-3 py-1.5 text-[12px] font-bold text-[#111827] hover:bg-[#EAECEF]"
        >
          <ArrowLeft className="size-3.5" />
          <span>Back to Restaurants</span>
        </Link>
      </div>
      <RestaurantManager restaurantId={id} />
    </AdminShell>
  );
}
