import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { z } from "zod";
import { apiGet } from "@/lib/api";

export interface ActiveDriverOrderSummary {
  id: string;
  order_code: string;
  status: string;
}

const activeOrderPollSchema = z.object({
  active_order: z
    .object({
      id: z.string(),
      order_code: z.string(),
      status: z.string(),
    })
    .nullable(),
});

interface DriverActiveOrderContextValue {
  activeOrderSummary: ActiveDriverOrderSummary | null;
  setActiveOrderSummary: (order: ActiveDriverOrderSummary | null) => void;
}

const DriverActiveOrderContext =
  createContext<DriverActiveOrderContextValue | null>(null);

export function DriverActiveOrderProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [activeOrderSummary, setActiveOrderSummaryState] =
    useState<ActiveDriverOrderSummary | null>(null);

  const setActiveOrderSummary = useCallback(
    (order: ActiveDriverOrderSummary | null) => {
      setActiveOrderSummaryState(order);
    },
    []
  );

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const res = await apiGet("/api/driver/jobs", {
          schema: activeOrderPollSchema,
        });
        if (!active) return;
        setActiveOrderSummaryState(res.active_order);
      } catch {
        // Ignore transient network errors
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 10_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  return (
    <DriverActiveOrderContext.Provider
      value={{ activeOrderSummary, setActiveOrderSummary }}
    >
      {children}
    </DriverActiveOrderContext.Provider>
  );
}

export function useDriverActiveOrder(): DriverActiveOrderContextValue {
  const ctx = useContext(DriverActiveOrderContext);
  if (!ctx) {
    return {
      activeOrderSummary: null,
      setActiveOrderSummary: () => undefined,
    };
  }
  return ctx;
}
