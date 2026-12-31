export interface CheckoutWalletState {
  availableWalletPaise: number;
  showCreditToggle: boolean;
  shouldUseWallet: boolean;
  walletAppliedPaise: number;
  remainingUpiPaise: number;
}

/**
 * Pure integer-paise calculation for Checkout Refund Credits toggle and net UPI payable amount.
 */
export function computeCheckoutWalletState(params: {
  cachedBalancePaise: number | null | undefined;
  grandTotalPaise: number | null | undefined;
  useWallet: boolean;
}): CheckoutWalletState {
  const availableWalletPaise = Math.max(
    0,
    Math.trunc(
      params.cachedBalancePaise != null &&
        Number.isFinite(params.cachedBalancePaise)
        ? Number(params.cachedBalancePaise)
        : 0
    )
  );
  const showCreditToggle = availableWalletPaise > 0;
  const shouldUseWallet = params.useWallet && showCreditToggle;
  const totalPaise =
    params.grandTotalPaise != null && Number.isFinite(params.grandTotalPaise)
      ? Math.max(0, Math.trunc(params.grandTotalPaise))
      : null;
  const walletAppliedPaise =
    totalPaise !== null && shouldUseWallet
      ? Math.min(availableWalletPaise, totalPaise)
      : 0;
  const remainingUpiPaise =
    totalPaise !== null ? Math.max(0, totalPaise - walletAppliedPaise) : 0;

  return {
    availableWalletPaise,
    showCreditToggle,
    shouldUseWallet,
    walletAppliedPaise,
    remainingUpiPaise,
  };
}
