import { afterEach, describe, expect, mock, test } from "bun:test";
import type { Address, PublicClient, WalletClient } from "viem";
import type { PermitData } from "../src/types.ts";

// These tests run offline too: chain metadata and a tiny hook harness need no RPC/React renderer.
mock.module("viem/chains", () => ({ mainnet: { id: 1 }, gnosis: { id: 100 }, base: { id: 8453 }, arbitrum: { id: 42161 } }));
let hookStates: unknown[] = [];
mock.module("react", () => ({
  useState: (initial: unknown) => {
    const index = hookStates.push(initial) - 1;
    return [
      initial,
      (update: unknown) => {
        hookStates[index] = typeof update === "function" ? update(hookStates[index]) : update;
      },
    ];
  },
  useRef: (current: unknown) => ({ current }),
}));
const { getCowSwapQuote, quotePermitRewards, submitCowSwapOrder } = await import("../src/utils/cowswap-utils.ts");
const { loadRewardPreference, saveRewardPreference } = await import("../src/utils/reward-preference.ts");
const { usePermitClaiming } = await import("../src/hooks/use-permit-claiming.ts");
const { getSettlementToken, getSupportedRewardTokensForChain } = await import("../src/constants/supported-reward-tokens.ts");

const UUSD = getSettlementToken(100)!.address;
const USDT = getSupportedRewardTokensForChain(100).find((token) => token.symbol === "USDT")!.address;
const WALLET: Address = "0x1111111111111111111111111111111111111111";
const OTHER: Address = "0x2222222222222222222222222222222222222222";
const HASH = `0x${"ab".repeat(32)}` as const;
const ORDER_ID = `0x${"cd".repeat(56)}`;
const AMOUNT = 100n * 10n ** 18n;
const params = { tokenIn: UUSD, tokenOut: USDT, amountIn: AMOUNT, userAddress: WALLET, receiver: WALLET, chainId: 100 };
const permit: PermitData = {
  amount: AMOUNT,
  nonce: "1",
  networkId: 100,
  beneficiary: WALLET,
  owner: OTHER,
  deadline: "2000000000",
  signature: "0x1234",
  type: "erc20-permit",
  tokenAddress: UUSD,
  githubCommentUrl: "",
  permit2Address: "0xd635918A75356D133d5840eE5c9ED070302C9C60",
  status: "Valid",
};
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function api(options: { quoteError?: boolean; orderError?: boolean; mutateQuote?: (quote: Record<string, unknown>) => void } = {}) {
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  const events: string[] = [];
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push({ path, body });
    if (path.endsWith("record-claim")) return Response.json({ ok: true });
    if (path.endsWith("/orders")) {
      events.push("order");
      return options.orderError ? new Response("Order rejected", { status: 400 }) : Response.json(ORDER_ID);
    }
    events.push("quote");
    if (options.quoteError) return new Response("No liquidity", { status: 400 });
    const quote: Record<string, unknown> = {
      sellToken: body.sellToken,
      buyToken: body.buyToken,
      receiver: body.receiver,
      sellAmount: (BigInt(body.sellAmountBeforeFee as string) - 10n ** 18n).toString(),
      buyAmount: "99500000",
      feeAmount: (10n ** 18n).toString(),
      validTo: body.validTo,
      appData: body.appData,
      kind: "sell",
      partiallyFillable: false,
      sellTokenBalance: "erc20",
      buyTokenBalance: "erc20",
    };
    options.mutateQuote?.(quote);
    return Response.json({ quote, id: 42, expiration: new Date(Date.now() + 60000).toISOString() });
  }) as typeof fetch;
  return { requests, events };
}

function clients(
  events: string[],
  options: {
    balance?: bigint;
    allowance?: bigint;
    approvalFails?: boolean;
    claimFails?: boolean;
    chainId?: number;
    claimReceipt?: "reverted" | "missing";
    rejectSignature?: boolean;
  } = {}
) {
  const readContract = mock(async ({ functionName }: { functionName: string }) =>
    functionName === "balanceOf" ? (options.balance ?? AMOUNT) : (options.allowance ?? 0n)
  );
  const simulateContract = mock(async (request: unknown) => {
    events.push("simulate");
    if (options.claimFails) throw new Error("Insufficient funder balance");
    return { request };
  });
  const writeContract = mock(async ({ functionName }: { functionName: string }) => {
    events.push(functionName === "approve" ? "approve" : "claim");
    return HASH;
  });
  const waitForTransactionReceipt = mock(async () => {
    if (events.at(-1) === "claim") {
      if (options.claimReceipt === "missing") throw new Error("RPC unavailable");
      events.push("claimed");
      return { status: options.claimReceipt === "reverted" ? "reverted" : "success" };
    }
    events.push("approved");
    return { status: options.approvalFails ? "reverted" : "success" };
  });
  const signTypedData = mock(async (_request: unknown) => {
    events.push("sign");
    if (options.rejectSignature) throw new Error("User rejected signature");
    return `0x${"ef".repeat(65)}`;
  });
  return {
    publicClient: { chain: { id: 100 }, readContract, simulateContract, waitForTransactionReceipt } as unknown as PublicClient,
    walletClient: { chain: { id: 100 }, getChainId: async () => options.chainId ?? 100, writeContract, signTypedData } as unknown as WalletClient,
    readContract,
    simulateContract,
    writeContract,
    signTypedData,
  };
}

function claimHarness(client: ReturnType<typeof clients>, tokenOut: Address | null = USDT, initialPermits = [permit]) {
  hookStates = [];
  let permits = initialPermits;
  let error: string | null = null;
  const updates: Partial<PermitData>[] = [];
  const actions = usePermitClaiming({
    permits,
    preferredRewardTokenAddress: tokenOut,
    setPermits: (update) => {
      permits = typeof update === "function" ? update(permits) : update;
    },
    setError: (update) => {
      error = typeof update === "function" ? update(error) : update;
    },
    updatePermitStatusCache: (_key, status) => {
      updates.push(status);
    },
    publicClient: client.publicClient,
    walletClient: client.walletClient,
    address: WALLET,
    chain: { id: 100 } as Parameters<typeof usePermitClaiming>[0]["chain"],
    setBalancesAndAllowances: () => {},
  });
  return {
    actions,
    permits: () => permits,
    updates,
    error: () => error,
    swapStatus: () => hookStates[2] as Record<string, { status: string; message: string }>,
  };
}

describe("CoW quotes and payout preferences", () => {
  test("uses fee-inclusive UUSD input and the beneficiary's receiver", async () => {
    const { requests } = api();
    const quote = await getCowSwapQuote({ ...params, receiver: OTHER });
    expect(quote.estimatedAmountOut).toBe(99500000n);
    expect(BigInt(quote.order.sellAmount) + quote.feeAmount).toBe(AMOUNT);
    expect(requests[0].path).toBe("https://api.cow.fi/xdai/api/v1/quote");
    expect(requests[0].body).toMatchObject({ sellAmountBeforeFee: AMOUNT.toString(), receiver: OTHER, from: WALLET });
  });

  test("rejects unsupported sources, networks, output assets and nonpositive amounts without an API request", async () => {
    const { requests } = api();
    for (const invalid of [{ tokenIn: USDT }, { chainId: 8453 }, { tokenOut: OTHER }, { amountIn: 0n }, { amountIn: -1n }, { tokenOut: UUSD }]) {
      await expect(getCowSwapQuote({ ...params, ...invalid })).rejects.toThrow();
    }
    expect(requests).toHaveLength(0);
    expect(getSettlementToken(1)).toBeUndefined(); // Placeholder deployments must never fund an order.
  });

  test("rejects quotes with changed recipients, budgets or semantics", async () => {
    for (
      const change of [{ receiver: OTHER }, { sellToken: USDT }, { feeAmount: AMOUNT.toString() }, { buyAmount: "0" }, { validTo: 1 }, {
        partiallyFillable: true,
      }]
    ) {
      api({ mutateQuote: (quote) => Object.assign(quote, change) });
      await expect(getCowSwapQuote(params)).rejects.toThrow("Invalid CoW Swap quote");
    }
  });

  test("quotes individual permits and clears stale/cross-network estimates without mutating inputs", async () => {
    const { requests } = api();
    const old = { ...permit, estimatedAmountOut: "1", quoteError: "old" };
    const otherNetwork = { ...permit, signature: "other", networkId: 1, estimatedAmountOut: "2" };
    const map = new Map([[permit.signature, old], ["second", { ...permit, signature: "second" }], ["other", otherNetwork]]);
    const quoted = await quotePermitRewards(map, USDT, WALLET, 100);
    expect(quoted.get(permit.signature)?.estimatedAmountOut).toBe("99500000");
    expect(quoted.get("second")?.estimatedAmountOut).toBe("99500000");
    expect(quoted.get("other")?.estimatedAmountOut).toBeUndefined();
    expect(requests).toHaveLength(2);
    expect(old.estimatedAmountOut).toBe("1");
    const cleared = await quotePermitRewards(map, null, WALLET, 100);
    expect(cleared.get(permit.signature)?.estimatedAmountOut).toBeUndefined();
    expect(cleared.get(permit.signature)?.quoteError).toBeNull();
  });

  test("persists, validates and restores a preference without erasing it on a network switch", () => {
    const values = new Map<string, string>([["preferredRewardToken", USDT.toLowerCase()]]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
    expect(loadRewardPreference(undefined, storage)).toBeNull();
    expect(loadRewardPreference(100, storage)).toBe(USDT);
    saveRewardPreference(100, USDT, storage);
    expect(loadRewardPreference(1, storage)).toBeNull();
    expect(loadRewardPreference(100, storage)).toBe(USDT);
    saveRewardPreference(100, null, storage);
    expect(loadRewardPreference(100, storage)).toBeNull();
    values.set("preferredRewardToken:100", OTHER);
    expect(loadRewardPreference(100, storage)).toBeNull();
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
    };
    expect(loadRewardPreference(100, blocked)).toBeNull();
  });
});

describe("CoW order submission", () => {
  test("approves the vault relayer, then signs and submits a slippage-protected order", async () => {
    const { requests, events } = api();
    const client = clients(events);
    expect(await submitCowSwapOrder(params, client.publicClient, client.walletClient)).toBe(ORDER_ID);
    expect(events).toEqual(["quote", "approve", "approved", "sign", "order"]);
    const approval = client.writeContract.mock.calls[0][0] as unknown as { args: [Address, bigint] };
    expect(approval.args).toEqual(["0xC92E8bdf79f0507f65a392b0ab4667716BFE0110", AMOUNT]);
    const signed = client.signTypedData.mock.calls[0][0] as { domain: { chainId: number }; message: { receiver: Address; buyAmount: bigint } };
    expect(signed.domain.chainId).toBe(100);
    expect(signed.message.receiver).toBe(WALLET);
    expect(signed.message.buyAmount).toBe(99002500n);
    expect(requests.at(-1)?.body).toMatchObject({
      receiver: WALLET,
      buyAmount: "99002500",
      quoteId: 42,
      signingScheme: "eip712",
      feeAmount: (10n ** 18n).toString(),
    });
  });

  test("signs bytes32 enum hashes while preserving string enums in API requests", async () => {
    const { requests, events } = api();
    const client = clients(events);
    await submitCowSwapOrder(params, client.publicClient, client.walletClient);
    const signed = client.signTypedData.mock.calls[0][0] as {
      types: { Order: { name: string; type: string }[] };
      message: Record<string, unknown>;
    };
    const enumFields = ["kind", "sellTokenBalance", "buyTokenBalance"];
    expect(signed.types.Order.filter(({ name }) => enumFields.includes(name))).toEqual([
      { name: "kind", type: "bytes32" },
      { name: "sellTokenBalance", type: "bytes32" },
      { name: "buyTokenBalance", type: "bytes32" },
    ]);
    // Keccak-256 of the UTF-8 strings "sell" and "erc20", not their hex text.
    expect(signed.message).toMatchObject({
      kind: "0xf3b277728b3fee749481eb3e0b3b48980dbbab78658fc419025cb16eee346775",
      sellTokenBalance: "0x5a28e9363bb942b639270062aa6bb295f434bcdfc42c97267bf003f272060dc9",
      buyTokenBalance: "0x5a28e9363bb942b639270062aa6bb295f434bcdfc42c97267bf003f272060dc9",
    });
    for (const { body } of requests) {
      expect(body).toMatchObject({ kind: "sell", sellTokenBalance: "erc20", buyTokenBalance: "erc20" });
    }
  });

  test("does not reapprove an adequate allowance", async () => {
    const { events } = api();
    const client = clients(events, { allowance: AMOUNT });
    await submitCowSwapOrder(params, client.publicClient, client.walletClient);
    expect(client.writeContract).not.toHaveBeenCalled();
  });

  test("adds allowance for another open order without approving the entire balance", async () => {
    const { events } = api();
    const client = clients(events, { allowance: AMOUNT, balance: AMOUNT * 3n });
    await submitCowSwapOrder(params, client.publicClient, client.walletClient);
    const approval = client.writeContract.mock.calls[0][0] as unknown as { args: [Address, bigint] };
    expect(approval.args[1]).toBe(AMOUNT * 2n);
  });

  test("does not lower the minimum payout if the market moves after claiming", async () => {
    const { requests, events } = api();
    const client = clients(events);
    await expect(submitCowSwapOrder(params, client.publicClient, client.walletClient, 100000000n)).rejects.toThrow("slippage limit");
    expect(client.writeContract).not.toHaveBeenCalled();
    expect(client.signTypedData).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });

  test("never signs or submits with insufficient funds, a reverted approval, or a wrong chain", async () => {
    for (const options of [{ balance: AMOUNT - 1n }, { approvalFails: true }, { chainId: 1 }]) {
      const { requests, events } = api();
      const client = clients(events, options);
      await expect(submitCowSwapOrder(params, client.publicClient, client.walletClient)).rejects.toThrow();
      expect(client.signTypedData).not.toHaveBeenCalled();
      expect(requests.some((request) => request.path.endsWith("/orders"))).toBe(false);
    }
  });
});

describe("claim and cash-out integration", () => {
  test("consumes the permit successfully before approving and submitting the order", async () => {
    const { events } = api();
    const harness = claimHarness(clients(events));
    expect((await harness.actions.handleClaimPermit(permit)).success).toBe(true);
    expect(events).toEqual(["quote", "simulate", "claim", "claimed", "quote", "approve", "approved", "sign", "order"]);
    expect(harness.permits()[0]).toMatchObject({ status: "Claimed", claimStatus: "Success" });
    expect(harness.swapStatus()[permit.signature].status).toBe("submitted");
  });

  test("default UUSD claims do not quote, approve, or submit a swap", async () => {
    const { events } = api();
    const harness = claimHarness(clients(events), null);
    await harness.actions.handleClaimPermit(permit);
    expect(events).toEqual(["simulate", "claim", "claimed"]);
    expect(harness.swapStatus()).toEqual({});
  });

  test("failed quotes or insolvent funders cannot consume the permit", async () => {
    for (const quoteError of [true, false]) {
      const { events } = api({ quoteError });
      const client = clients(events, { claimFails: !quoteError });
      const harness = claimHarness(client);
      expect((await harness.actions.handleClaimPermit(permit)).success).toBe(false);
      expect(client.writeContract).not.toHaveBeenCalled();
      expect(harness.permits()[0].claimStatus).toBe("Error");
    }
  });

  test("never submits a swap for reverted or unconfirmed claim transactions", async () => {
    for (const claimReceipt of ["reverted", "missing"] as const) {
      const { requests, events } = api();
      const client = clients(events, { claimReceipt });
      const harness = claimHarness(client);
      await harness.actions.handleClaimPermit(permit);
      expect(client.signTypedData).not.toHaveBeenCalled();
      expect(requests.some((request) => request.path.endsWith("/orders"))).toBe(false);
    }
  });

  test("post-claim order rejection or signature cancellation never makes the permit claimable again", async () => {
    for (const rejectSignature of [true, false]) {
      const { events } = api({ orderError: !rejectSignature });
      const harness = claimHarness(clients(events, { rejectSignature }));
      expect((await harness.actions.handleClaimPermit(permit)).success).toBe(true);
      expect(harness.permits()[0]).toMatchObject({ status: "Claimed", claimStatus: "Success" });
      expect(harness.updates.at(-1)?.status).toBe("Claimed");
      expect(harness.swapStatus()[permit.signature]).toMatchObject({ status: "error" });
      expect(harness.swapStatus()[permit.signature].message).toContain("UUSD remains in your wallet");
    }
  });

  test("Claim All and legacy sequential claims use the same cash-out path", async () => {
    for (const method of ["handleClaimBatch", "handleClaimSequential"] as const) {
      const { events, requests } = api();
      const harness = claimHarness(clients(events));
      await harness.actions[method]([permit]);
      expect(events.indexOf("claimed")).toBeLessThan(events.indexOf("order"));
      expect(requests.filter((request) => request.path.endsWith("/orders"))).toHaveLength(1);
    }
  });

  test("rejects a price drop against the displayed quote before consuming the permit", async () => {
    const { events } = api();
    const client = clients(events);
    const harness = claimHarness(client);
    const result = await harness.actions.handleClaimPermit({ ...permit, estimatedAmountOut: "200000000", quoteTokenAddress: USDT });
    expect(result.success).toBe(false);
    expect(client.writeContract).not.toHaveBeenCalled();
    expect(harness.error()).toContain("refresh before claiming");
  });

  test("deduplicates overlapping clicks on the same permit", async () => {
    const { requests, events } = api();
    const harness = claimHarness(clients(events));
    const first = harness.actions.handleClaimPermit(permit);
    const second = harness.actions.handleClaimPermit(permit);
    expect((await second).success).toBe(false);
    expect((await first).success).toBe(true);
    expect(requests.filter((request) => request.path.endsWith("/orders"))).toHaveLength(1);
  });

  test("serializes cash-out approvals for different permits claimed concurrently", async () => {
    const { requests, events } = api();
    const second = { ...permit, signature: "0x5678", nonce: "2" };
    const harness = claimHarness(clients(events), USDT, [permit, second]);
    await Promise.all([harness.actions.handleClaimPermit(permit), harness.actions.handleClaimPermit(second)]);
    expect(requests.filter((request) => request.path.endsWith("/orders"))).toHaveLength(2);
    expect(events.indexOf("order")).toBeLessThan(events.lastIndexOf("approve"));
    expect(harness.permits().every((entry) => entry.status === "Claimed")).toBe(true);
  });

  test("rejects the wrong beneficiary or network before quoting or consuming a permit", async () => {
    const { events } = api();
    const client = clients(events);
    const harness = claimHarness(client);
    for (const change of [{ beneficiary: OTHER }, { networkId: 1 }]) {
      expect((await harness.actions.handleClaimPermit({ ...permit, ...change })).success).toBe(false);
    }
    expect(events).toEqual([]);
  });
});
