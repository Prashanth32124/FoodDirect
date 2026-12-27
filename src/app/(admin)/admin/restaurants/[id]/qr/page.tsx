import type { Metadata } from "next";
import { QrStandeeClient } from "./qr-standee-client";

export const metadata: Metadata = {
  title: "Counter QR Standee",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function RestaurantQrPage({ params }: PageProps) {
  const { id } = await params;
  return <QrStandeeClient restaurantId={id} />;
}
