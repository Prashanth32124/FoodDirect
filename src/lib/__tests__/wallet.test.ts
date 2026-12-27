import { describe, expect, it } from "vitest";
import {
  captureWalletHoldAtomic,
  creditWalletAtomic,
  holdWalletAtomic,
  releaseWalletHoldAtomic,
  WalletError,
  type WalletRpcClient,
} from "@/lib/wallet";
import type { WalletLedgerRow } from "@/types/database";

const TEST_USER_ID = "22222222-2222-4222-8222-222222222222";
const TEST_ORDER_ID = "55555555-5555-4555-8555-555555555555";

function createInMemoryWalletRpc(): {
  client: WalletRpcClient;
  getAccount: (userId: string) => { cached: number; held: number };
  getLedgerCount: () => number;
} {
  const accounts = new Map<string, { id: string; cached: number; held: number }>();
  const ledgerByKey = new Map<string, WalletLedgerRow>();
  let seq = 0;

  const ensureAccount = (userId: string) => {
    let account = accounts.get(userId);
    if (!account) {
      account = { id: `wallet-${userId}`, cached: 0, held: 0 };
      accounts.set(userId, account);
    }
    return account;
  };

  const client: WalletRpcClient = {
    async rpc(fn, args) {
      const userId = String(args.p_user_id);
      const amount = Number(args.p_amount_paise);
      const orderId = (args.p_order_id as string | null) ?? null;
      const note = (args.p_note as string | null) ?? null;
      const idempotencyKey = String(args.p_idempotency_key);

      const account = ensureAccount(userId);

      // Mirrors Safeguard #1: check idempotency AFTER locking wallet_accounts
      const existing = ledgerByKey.get(idempotencyKey);
      if (existing) {
        return { data: existing, error: null };
      }

      if (fn === "credit_wallet_atomic") {
        account.cached += amount;
        const row: WalletLedgerRow = {
          id: `ledger-${++seq}`,
          wallet_id: account.id,
          order_id: orderId,
          entry_type: args.p_entry_type as WalletLedgerRow["entry_type"],
          amount_paise: amount,
          balance_after_paise: account.cached,
          note,
          idempotency_key: idempotencyKey,
          created_at: new Date().toISOString(),
        };
        ledgerByKey.set(idempotencyKey, row);
        return { data: row, error: null };
      }

      if (fn === "hold_wallet_atomic") {
        if (account.cached < amount) {
          return {
            data: null,
            error: {
              message: `INSUFFICIENT_WALLET_BALANCE: available ${account.cached} paise, requested ${amount} paise`,
            },
          };
        }
        account.cached -= amount;
        account.held += amount;
        const row: WalletLedgerRow = {
          id: `ledger-${++seq}`,
          wallet_id: account.id,
          order_id: orderId,
          entry_type: "HOLD",
          amount_paise: amount,
          balance_after_paise: account.cached,
          note,
          idempotency_key: idempotencyKey,
          created_at: new Date().toISOString(),
        };
        ledgerByKey.set(idempotencyKey, row);
        return { data: row, error: null };
      }

      if (fn === "release_wallet_hold_atomic") {
        if (account.held < amount) {
          return {
            data: null,
            error: {
              message: `INSUFFICIENT_HELD_BALANCE: held ${account.held} paise, requested ${amount} paise`,
            },
          };
        }
        account.held -= amount;
        account.cached += amount;
        const row: WalletLedgerRow = {
          id: `ledger-${++seq}`,
          wallet_id: account.id,
          order_id: orderId,
          entry_type: "RELEASE",
          amount_paise: amount,
          balance_after_paise: account.cached,
          note,
          idempotency_key: idempotencyKey,
          created_at: new Date().toISOString(),
        };
        ledgerByKey.set(idempotencyKey, row);
        return { data: row, error: null };
      }

      if (fn === "capture_wallet_hold_atomic") {
        if (account.held < amount) {
          return {
            data: null,
            error: {
              message: `INSUFFICIENT_HELD_BALANCE: held ${account.held} paise, requested ${amount} paise`,
            },
          };
        }
        account.held -= amount;
        const row: WalletLedgerRow = {
          id: `ledger-${++seq}`,
          wallet_id: account.id,
          order_id: orderId,
          entry_type: "DEBIT",
          amount_paise: amount,
          balance_after_paise: account.cached,
          note,
          idempotency_key: idempotencyKey,
          created_at: new Date().toISOString(),
        };
        ledgerByKey.set(idempotencyKey, row);
        return { data: row, error: null };
      }

      return { data: null, error: { message: `Unknown RPC ${fn}` } };
    },
  };

  return {
    client,
    getAccount: (userId) => {
      const a = ensureAccount(userId);
      return { cached: a.cached, held: a.held };
    },
    getLedgerCount: () => ledgerByKey.size,
  };
}

describe("wallet atomic RPC wrappers", () => {
  it("rejects floats, zero, negative amounts, and invalid keys/UUIDs", async () => {
    const { client } = createInMemoryWalletRpc();

    await expect(
      creditWalletAtomic(
        {
          userId: TEST_USER_ID,
          amountPaise: 100.5,
          entryType: "CREDIT",
          idempotencyKey: "k-float",
        },
        client
      )
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await expect(
      holdWalletAtomic(
        {
          userId: TEST_USER_ID,
          amountPaise: 0,
          idempotencyKey: "k-zero",
        },
        client
      )
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await expect(
      releaseWalletHoldAtomic(
        {
          userId: TEST_USER_ID,
          amountPaise: -500,
          idempotencyKey: "k-neg",
        },
        client
      )
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await expect(
      captureWalletHoldAtomic(
        {
          userId: "not-a-uuid",
          amountPaise: 100,
          idempotencyKey: "k-bad-uuid",
        },
        client
      )
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await expect(
      creditWalletAtomic(
        {
          userId: TEST_USER_ID,
          amountPaise: 500,
          entryType: "CREDIT",
          idempotencyKey: "   ",
        },
        client
      )
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("deduplicates repeated idempotency_key calls without double-crediting or double-debiting", async () => {
    const { client, getAccount, getLedgerCount } = createInMemoryWalletRpc();

    const firstCredit = await creditWalletAtomic(
      {
        userId: TEST_USER_ID,
        amountPaise: 50000,
        entryType: "CREDIT",
        note: "Initial credit",
        idempotencyKey: "seed_credit_1",
      },
      client
    );
    const duplicateCredit = await creditWalletAtomic(
      {
        userId: TEST_USER_ID,
        amountPaise: 50000,
        entryType: "CREDIT",
        note: "Initial credit retry",
        idempotencyKey: "seed_credit_1",
      },
      client
    );

    expect(duplicateCredit.id).toBe(firstCredit.id);
    expect(getAccount(TEST_USER_ID)).toEqual({ cached: 50000, held: 0 });
    expect(getLedgerCount()).toBe(1);

    const firstHold = await holdWalletAtomic(
      {
        userId: TEST_USER_ID,
        amountPaise: 18050,
        orderId: TEST_ORDER_ID,
        idempotencyKey: "hold_order_1",
      },
      client
    );
    const duplicateHold = await holdWalletAtomic(
      {
        userId: TEST_USER_ID,
        amountPaise: 18050,
        orderId: TEST_ORDER_ID,
        idempotencyKey: "hold_order_1",
      },
      client
    );

    expect(duplicateHold.id).toBe(firstHold.id);
    expect(getAccount(TEST_USER_ID)).toEqual({ cached: 31950, held: 18050 });
    expect(getLedgerCount()).toBe(2);
  });

  it("rejects hold_wallet_atomic on insufficient balance", async () => {
    const { client, getAccount } = createInMemoryWalletRpc();

    await creditWalletAtomic(
      {
        userId: TEST_USER_ID,
        amountPaise: 10000,
        entryType: "CREDIT",
        idempotencyKey: "small_credit",
      },
      client
    );

    await expect(
      holdWalletAtomic(
        {
          userId: TEST_USER_ID,
          amountPaise: 15000,
          idempotencyKey: "too_large_hold",
        },
        client
      )
    ).rejects.toBeInstanceOf(WalletError);

    await expect(
      holdWalletAtomic(
        {
          userId: TEST_USER_ID,
          amountPaise: 15000,
          idempotencyKey: "too_large_hold_2",
        },
        client
      )
    ).rejects.toMatchObject({ code: "INSUFFICIENT_WALLET_BALANCE" });

    expect(getAccount(TEST_USER_ID)).toEqual({ cached: 10000, held: 0 });
  });

  it("handles hold, release, and capture transitions and rejects insufficient held balance", async () => {
    const { client, getAccount } = createInMemoryWalletRpc();

    await creditWalletAtomic(
      {
        userId: TEST_USER_ID,
        amountPaise: 50000,
        entryType: "CREDIT",
        idempotencyKey: "topup_1",
      },
      client
    );
    await holdWalletAtomic(
      {
        userId: TEST_USER_ID,
        amountPaise: 20000,
        orderId: TEST_ORDER_ID,
        idempotencyKey: "hold_1",
      },
      client
    );
    expect(getAccount(TEST_USER_ID)).toEqual({ cached: 30000, held: 20000 });

    await releaseWalletHoldAtomic(
      {
        userId: TEST_USER_ID,
        amountPaise: 5000,
        orderId: TEST_ORDER_ID,
        idempotencyKey: "release_partial",
      },
      client
    );
    expect(getAccount(TEST_USER_ID)).toEqual({ cached: 35000, held: 15000 });

    await captureWalletHoldAtomic(
      {
        userId: TEST_USER_ID,
        amountPaise: 15000,
        orderId: TEST_ORDER_ID,
        idempotencyKey: "capture_final",
      },
      client
    );
    expect(getAccount(TEST_USER_ID)).toEqual({ cached: 35000, held: 0 });

    await expect(
      captureWalletHoldAtomic(
        {
          userId: TEST_USER_ID,
          amountPaise: 100,
          idempotencyKey: "capture_over",
        },
        client
      )
    ).rejects.toMatchObject({ code: "INSUFFICIENT_HELD_BALANCE" });
  });
});
