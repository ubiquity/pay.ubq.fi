import type { Address } from "viem";
import { getSettlementToken, getTokenInfo } from "../constants/supported-reward-tokens.ts";

const KEY = "preferredRewardToken";

export function loadRewardPreference(chainId: number | undefined, storage?: Pick<Storage, "getItem">): Address | null {
  if (!chainId || !getSettlementToken(chainId)) return null;
  try {
    const local = storage ?? globalThis.localStorage;
    // Keep compatibility with the original selector's single-address preference.
    const address = local.getItem(`${KEY}:${chainId}`) ?? local.getItem(KEY);
    const token = getTokenInfo(chainId, address as Address | null);
    return token?.symbol === "UUSD" ? null : token?.address ?? null;
  } catch {
    return null; // Storage may be unavailable in private browsing.
  }
}

export function saveRewardPreference(chainId: number | undefined, address: Address | null, storage?: Pick<Storage, "setItem" | "removeItem">): void {
  if (!chainId) return;
  try {
    const local = storage ?? globalThis.localStorage;
    // An empty value overrides a legacy preference when choosing the default UUSD payout.
    local.setItem(`${KEY}:${chainId}`, address ?? "");
    local.removeItem(KEY);
  } catch {
    // The current session's preference still works when persistence is blocked.
  }
}
