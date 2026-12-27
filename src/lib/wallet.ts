import "server-only";

import { z } from "zod";
import { assertPositiveInt } from "@/lib/money";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CreditWalletEntryType, WalletLedgerRow } from "@/types/database";

export type WalletErrorCode =
  | "INVALID_INPUT"
  | "INSUFFICIENT_WALLET_BALANCE"
  | "INSUFFICIENT_HELD_BALANCE"
  | "RPC_ERROR";

export class WalletError extends Error {
  readonly code: WalletErrorCode;

  constructor(code: WalletErrorCode, message: string) {
    super(message);
    this.name = "WalletError";
    this.code = code;
  }
}

export interface WalletRpcClient {
  rpc(
    fn: string,
    args: Record<string, unknown>
  ): PromiseLike<{
    data: unknown;
    error: { message: string } | null;
  }>;
}

const uuidSchema = z.string().uuid();
const idempotencyKeySchema = z.string().trim().min(1).max(200);
const creditEntryTypeSchema = z.enum(["CREDIT", "TRAVEL_COMP", "DRIVER_EARNING"]);

const baseWalletMutationSchema = z.object({
  userId: uuidSchema,
  amountPaise: z.number(),
  orderId: uuidSchema.nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  idempotencyKey: idempotencyKeySchema,
});

const creditWalletSchema = baseWalletMutationSchema.extend({
  entryType: creditEntryTypeSchema,
});

export interface BaseWalletMutationInput {
  userId: string;
  amountPaise: number;
  orderId?: string | null;
  note?: string | null;
  idempotencyKey: string;
}

export interface CreditWalletInput extends BaseWalletMutationInput {
  entryType: CreditWalletEntryType;
}

function validateBaseInput(input: BaseWalletMutationInput) {
  let amountPaise: number;
  try {
    assertPositiveInt(input.amountPaise, "amountPaise");
    amountPaise = input.amountPaise;
  } catch (err) {
    throw new WalletError(
      "INVALID_INPUT",
      err instanceof Error ? err.message : "Invalid amountPaise"
    );
  }

  const parsed = baseWalletMutationSchema.safeParse({
    ...input,
    amountPaise,
  });

  if (!parsed.success) {
    throw new WalletError(
      "INVALID_INPUT",
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
    );
  }

  return parsed.data;
}

function mapRpcError(message: string): WalletError {
  if (message.includes("INSUFFICIENT_WALLET_BALANCE")) {
    return new WalletError("INSUFFICIENT_WALLET_BALANCE", message);
  }
  if (message.includes("INSUFFICIENT_HELD_BALANCE")) {
    return new WalletError("INSUFFICIENT_HELD_BALANCE", message);
  }
  if (message.includes("INVALID_INPUT")) {
    return new WalletError("INVALID_INPUT", message);
  }
  return new WalletError("RPC_ERROR", message);
}

async function callWalletRpc(
  fn: string,
  args: Record<string, unknown>,
  client?: WalletRpcClient
): Promise<WalletLedgerRow> {
  const rpcClient: WalletRpcClient = client ?? createAdminClient();
  const { data, error } = await rpcClient.rpc(fn, args);

  if (error) {
    throw mapRpcError(error.message);
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") {
    throw new WalletError("RPC_ERROR", `Wallet RPC ${fn} returned empty result.`);
  }

  return row as WalletLedgerRow;
}

export async function creditWalletAtomic(
  input: CreditWalletInput,
  client?: WalletRpcClient
): Promise<WalletLedgerRow> {
  const base = validateBaseInput(input);
  const parsed = creditWalletSchema.safeParse({
    ...base,
    entryType: input.entryType,
  });

  if (!parsed.success) {
    throw new WalletError(
      "INVALID_INPUT",
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
    );
  }

  return callWalletRpc(
    "credit_wallet_atomic",
    {
      p_user_id: parsed.data.userId,
      p_amount_paise: parsed.data.amountPaise,
      p_entry_type: parsed.data.entryType,
      p_order_id: parsed.data.orderId ?? null,
      p_note: parsed.data.note ?? null,
      p_idempotency_key: parsed.data.idempotencyKey,
    },
    client
  );
}

export async function holdWalletAtomic(
  input: BaseWalletMutationInput,
  client?: WalletRpcClient
): Promise<WalletLedgerRow> {
  const base = validateBaseInput(input);

  return callWalletRpc(
    "hold_wallet_atomic",
    {
      p_user_id: base.userId,
      p_amount_paise: base.amountPaise,
      p_order_id: base.orderId ?? null,
      p_note: base.note ?? null,
      p_idempotency_key: base.idempotencyKey,
    },
    client
  );
}

export async function releaseWalletHoldAtomic(
  input: BaseWalletMutationInput,
  client?: WalletRpcClient
): Promise<WalletLedgerRow> {
  const base = validateBaseInput(input);

  return callWalletRpc(
    "release_wallet_hold_atomic",
    {
      p_user_id: base.userId,
      p_amount_paise: base.amountPaise,
      p_order_id: base.orderId ?? null,
      p_note: base.note ?? null,
      p_idempotency_key: base.idempotencyKey,
    },
    client
  );
}

export async function captureWalletHoldAtomic(
  input: BaseWalletMutationInput,
  client?: WalletRpcClient
): Promise<WalletLedgerRow> {
  const base = validateBaseInput(input);

  return callWalletRpc(
    "capture_wallet_hold_atomic",
    {
      p_user_id: base.userId,
      p_amount_paise: base.amountPaise,
      p_order_id: base.orderId ?? null,
      p_note: base.note ?? null,
      p_idempotency_key: base.idempotencyKey,
    },
    client
  );
}
