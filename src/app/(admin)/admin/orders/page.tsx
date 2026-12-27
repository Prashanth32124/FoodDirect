import type { Metadata } from "next";
import { AdminShell } from "../admin-shell";
import { OrdersClient } from "./orders-client";

export const metadata: Metadata = {
  title: "Live Order Monitor",
};

export default function AdminOrdersPage() {
  return (
    <AdminShell>
      <OrdersClient />
    </AdminShell>
  );
}
