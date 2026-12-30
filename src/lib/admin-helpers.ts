export type RefundAction =
  | "ASSIGN_FAULT_ONLY"
  | "APPROVE"
  | "REFUND_WALLET"
  | "REFUND_SOURCE"
  | "MARK_CREDITED"
  | "REJECT";

export type FaultParty = "RESTAURANT" | "RIDER" | "PLATFORM" | "CUSTOMER";

export function isRefundTicketResolved(status: string): boolean {
  const normalized = status.trim().toUpperCase();
  return normalized === "CREDITED" || normalized === "REJECTED";
}

export function canTriggerRefundAction(
  status: string,
  action: RefundAction,
  rrnDraft?: string
): { allowed: boolean; reason?: string } {
  if (isRefundTicketResolved(status)) {
    return {
      allowed: false,
      reason: "Ticket is already resolved.",
    };
  }

  if (action === "REFUND_SOURCE" && !(rrnDraft?.trim() ?? "")) {
    return {
      allowed: false,
      reason: "Enter bank/PG RRN before triggering a Source Refund.",
    };
  }

  return { allowed: true };
}

export function buildRefundResolvePayload(input: {
  action: RefundAction;
  faultParty?: FaultParty;
  rrnNumber?: string;
  notes?: string;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    action: input.action,
  };

  if (input.faultParty) {
    payload.fault_party = input.faultParty;
  }

  const trimmedNotes = input.notes?.trim() ?? "";
  if (trimmedNotes.length > 0) {
    payload.notes = trimmedNotes;
  }

  if (input.action !== "ASSIGN_FAULT_ONLY") {
    const trimmedRrn = input.rrnNumber?.trim() ?? "";
    if (trimmedRrn.length > 0) {
      payload.rrn_number = trimmedRrn;
    }
  }

  return payload;
}

export function buildAdminOrdersQueryParams(opts: {
  status?: string;
  search?: string;
  limit?: number;
  offset?: number;
}): string {
  const params = new URLSearchParams();
  const status = opts.status?.trim().toUpperCase() ?? "";
  if (status.length > 0 && status !== "ALL") {
    params.set("status", status);
  }

  const search = opts.search?.trim() ?? "";
  if (search.length > 0) {
    params.set("search", search);
  }

  const limitRaw =
    typeof opts.limit === "number" && Number.isFinite(opts.limit)
      ? Math.floor(opts.limit)
      : 50;
  const limit = Math.max(1, Math.min(100, limitRaw));
  params.set("limit", String(limit));

  if (
    typeof opts.offset === "number" &&
    Number.isFinite(opts.offset) &&
    Math.floor(opts.offset) > 0
  ) {
    params.set("offset", String(Math.floor(opts.offset)));
  }

  return params.toString();
}

export function filterSupportRefundTickets<
  T extends {
    status: string;
    priority: string | number;
    issue_type: string;
    rrn_number?: string | null;
    order?: { order_code?: string } | null;
    customer?: { full_name?: string | null; phone?: string } | null;
    driver?: { full_name?: string | null; phone?: string } | null;
  },
>(
  tickets: T[],
  opts: { search?: string; status?: string; priority?: string }
): T[] {
  const q = opts.search?.trim().toLowerCase() ?? "";
  const statusFilter = opts.status?.trim().toUpperCase() ?? "ALL";
  const priorityFilter = opts.priority?.trim().toUpperCase() ?? "ALL";

  return tickets.filter((ticket) => {
    const tStatus = ticket.status.trim().toUpperCase();
    if (statusFilter === "OPEN") {
      if (isRefundTicketResolved(tStatus)) return false;
    } else if (statusFilter !== "ALL" && tStatus !== statusFilter) {
      return false;
    }

    const ticketPriority =
      typeof ticket.priority === "number"
        ? `P${ticket.priority}`
        : ticket.priority.trim().toUpperCase();
    if (priorityFilter !== "ALL" && ticketPriority !== priorityFilter) {
      return false;
    }

    if (!q) return true;

    const fields = [
      ticket.order?.order_code,
      ticket.issue_type,
      ticket.rrn_number,
      ticket.customer?.full_name,
      ticket.customer?.phone,
      ticket.driver?.full_name,
      ticket.driver?.phone,
    ];
    return fields.some((value) => (value ?? "").toLowerCase().includes(q));
  });
}

export function filterSupportEscalations<
  T extends {
    status: string;
    priority: string | number;
    category: string;
    summary?: string | null;
    subject?: string | null;
    description?: string | null;
    order?: { order_code?: string } | null;
    reporter?: { full_name?: string | null; phone?: string } | null;
  },
>(
  tickets: T[],
  opts: { search?: string; status?: string; priority?: string }
): T[] {
  const q = opts.search?.trim().toLowerCase() ?? "";
  const statusFilter = opts.status?.trim().toUpperCase() ?? "ALL";
  const priorityFilter = opts.priority?.trim().toUpperCase() ?? "ALL";

  return tickets.filter((ticket) => {
    const tStatus = ticket.status.trim().toUpperCase();
    if (statusFilter === "OPEN") {
      if (tStatus !== "OPEN" && tStatus !== "IN_PROGRESS") return false;
    } else if (statusFilter === "RESOLVED") {
      if (tStatus !== "RESOLVED" && tStatus !== "FORCE_CLOSED") return false;
    } else if (statusFilter !== "ALL" && tStatus !== statusFilter) {
      return false;
    }

    const ticketPriority =
      typeof ticket.priority === "number"
        ? `P${ticket.priority}`
        : ticket.priority.trim().toUpperCase();
    if (priorityFilter !== "ALL" && ticketPriority !== priorityFilter) {
      return false;
    }

    if (!q) return true;

    const fields = [
      ticket.order?.order_code,
      ticket.category,
      ticket.summary,
      ticket.subject,
      ticket.description,
      ticket.reporter?.full_name,
      ticket.reporter?.phone,
    ];
    return fields.some((value) => (value ?? "").toLowerCase().includes(q));
  });
}

export function filterPartnerApplications<
  T extends {
    full_name?: string | null;
    phone?: string | null;
    email?: string | null;
    driver_vehicle_number?: string | null;
    driver_license_number?: string | null;
    merchant_restaurant_name?: string | null;
    merchant_area?: string | null;
  },
>(apps: T[], search: string): T[] {
  const q = search.trim().toLowerCase();
  if (!q) return apps;

  return apps.filter((app) => {
    const fields = [
      app.full_name,
      app.phone,
      app.email,
      app.driver_vehicle_number,
      app.driver_license_number,
      app.merchant_restaurant_name,
      app.merchant_area,
    ];
    return fields.some((value) => (value ?? "").toLowerCase().includes(q));
  });
}

export function filterFinancePayouts<
  T extends {
    order_code: string;
    restaurant_name: string;
    pg_transfer_ref?: string | null;
    status: string;
  },
>(payouts: T[], opts: { search?: string; status?: string }): T[] {
  const q = opts.search?.trim().toLowerCase() ?? "";
  const statusFilter = opts.status?.trim().toUpperCase() ?? "ALL";

  return payouts.filter((payout) => {
    if (
      statusFilter !== "ALL" &&
      payout.status.trim().toUpperCase() !== statusFilter
    ) {
      return false;
    }

    if (!q) return true;

    return (
      payout.order_code.toLowerCase().includes(q) ||
      payout.restaurant_name.toLowerCase().includes(q) ||
      (payout.pg_transfer_ref ?? "").toLowerCase().includes(q)
    );
  });
}

export function paginateItems<T>(
  items: T[],
  visibleCount: number
): { items: T[]; hasMore: boolean; remaining: number } {
  const safeCount = Math.max(0, Math.floor(visibleCount));
  const slice = items.slice(0, safeCount);
  const remaining = Math.max(0, items.length - slice.length);
  return {
    items: slice,
    hasMore: remaining > 0,
    remaining,
  };
}
