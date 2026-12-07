import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as React from "react";
import type { Address, Chain, PublicClient, WalletClient } from "viem";
import { usePermitInvalidation } from "../src/hooks/use-permit-invalidation.ts";
import type { PermitData } from "../src/types.ts";

// Exercise the hook's async transaction flow without requiring a mounted dashboard.
const state: { current: Record<string, boolean> } = { current: {} };
const originalUseCallback = React.useCallback;
const originalUseState = React.useState;

const owner: Address = "0x00000000000000000000000000000000000000aa";
const beneficiary: Address = "0x00000000000000000000000000000000000000bb";
const txHash = `0x${"ab".repeat(32)}`;
const permit: PermitData = {
  owner,
  beneficiary,
  nonce: "257",
  amount: 100n,
  networkId: 1,
  deadline: "2000000000",
  signature: "0x1234",
  type: "erc20-permit",
  tokenAddress: "0x00000000000000000000000000000000000000cc",
  permit2Address: "0x00000000000000000000000000000000000000dd",
  githubCommentUrl: "",
  ownerBalanceSufficient: false,
  permit2AllowanceSufficient: false,
};

function setup({ address = beneficiary, chainId = 1, publicChainId = chainId, walletChainId = chainId, status = "success" } = {}) {
  state.current = {};
  let permits = [permit];
  const setError = mock();
  const updatePermitStatusCache = mock();
  const request = { account: address };
  const simulateContract = mock(async () => ({ request }));
  const writeContract = mock(async () => txHash);
  const waitForTransactionReceipt = mock(async () => ({ status }));
  const hook = usePermitInvalidation({
    address,
    chain: { id: chainId } as Chain,
    publicClient: { chain: { id: publicChainId }, simulateContract, waitForTransactionReceipt } as unknown as PublicClient,
    walletClient: { chain: { id: walletChainId }, writeContract } as unknown as WalletClient,
    setPermits: (update) => {
      permits = typeof update === "function" ? update(permits) : update;
    },
    setError,
    updatePermitStatusCache,
  });
  return { ...hook, setError, updatePermitStatusCache, simulateContract, writeContract, waitForTransactionReceipt, request, getPermits: () => permits };
}

describe("permit self-invalidation", () => {
  beforeEach(() => {
    spyOn(React, "useCallback").mockImplementation((callback) => callback);
    spyOn(React, "useState").mockImplementation(
      (() => [
        state.current,
        (update: (previous: Record<string, boolean>) => Record<string, boolean>) => (state.current = update(state.current)),
      ]) as typeof React.useState
    );
    spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => mock.restore());

  test("beneficiary consumes the owner's signed nonce with zero requested tokens even without balance or allowance", async () => {
    const account = `0x${beneficiary.slice(2).toUpperCase()}` as Address;
    const flow = setup({ address: account });
    const pending = flow.handleInvalidatePermit(permit);
    expect(state.current[permit.signature]).toBe(true);
    expect(await pending).toEqual({ success: true, txHash });

    expect(flow.simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: permit.permit2Address,
        account,
        functionName: "permitTransferFrom",
        args: [
          {
            permitted: { token: permit.tokenAddress, amount: permit.amount },
            nonce: 257n,
            deadline: BigInt(permit.deadline),
          },
          { to: account, requestedAmount: 0n },
          owner,
          permit.signature,
        ],
      })
    );
    expect(flow.writeContract).toHaveBeenCalledWith(flow.request);
    expect(flow.waitForTransactionReceipt).toHaveBeenCalledWith({ hash: txHash });
    expect(flow.getPermits()[0]).toMatchObject({ status: "Claimed", isNonceUsed: true, transactionHash: txHash });
    expect(flow.updatePermitStatusCache).toHaveBeenCalledWith(permit.signature, { status: "Claimed", isNonceUsed: true, transactionHash: txHash });
    expect(flow.setError).not.toHaveBeenCalled();
    expect(state.current[permit.signature]).toBe(false);
  });

  test("funding wallet still invalidates its own nonce bitmap", async () => {
    const flow = setup({ address: `0x${owner.slice(2).toUpperCase()}` });
    expect(await flow.handleInvalidatePermit(permit)).toEqual({ success: true, txHash });
    expect(flow.simulateContract).toHaveBeenCalledWith(expect.objectContaining({ functionName: "invalidateUnorderedNonces", args: [1n, 2n] }));
  });

  test("an unrelated wallet cannot invalidate the owner's or beneficiary's permits", async () => {
    const flow = setup({ address: "0x00000000000000000000000000000000000000ee" });
    expect(await flow.handleInvalidatePermit(permit)).toEqual({ success: false, txHash: "" });
    expect(flow.setError).toHaveBeenCalledWith("You can only invalidate permits you own or receive");
    expect(flow.simulateContract).not.toHaveBeenCalled();
    expect(flow.updatePermitStatusCache).not.toHaveBeenCalled();
    expect(state.current[permit.signature]).toBe(false);
  });

  test.each([{ chainId: 100 }, { publicChainId: 100 }, { walletChainId: 100 }])(
    "rejects mismatched wallet or client networks without submitting a transaction",
    async (networks) => {
      const flow = setup(networks);
      expect(await flow.handleInvalidatePermit(permit)).toEqual({ success: false, txHash: "" });
      expect(flow.setError).toHaveBeenCalledWith(expect.stringContaining("Switch to the permit's network"));
      expect(flow.simulateContract).not.toHaveBeenCalled();
      expect(flow.updatePermitStatusCache).not.toHaveBeenCalled();
      expect(state.current[permit.signature]).toBe(false);
    }
  );

  test.each([{ ...permit, type: "erc721-permit" as const }, { ...permit, tokenAddress: undefined }])(
    "rejects unsupported or incomplete permits before asking for a transaction",
    async (invalidPermit) => {
      const flow = setup();
      expect(await flow.handleInvalidatePermit(invalidPermit)).toEqual({ success: false, txHash: "" });
      expect(flow.simulateContract).not.toHaveBeenCalled();
      expect(flow.updatePermitStatusCache).not.toHaveBeenCalled();
      expect(state.current[permit.signature]).toBe(false);
    }
  );

  test("does not mark the permit used before a successful receipt", async () => {
    const flow = setup();
    let confirm!: (receipt: { status: string }) => void;
    flow.waitForTransactionReceipt.mockImplementation(() => new Promise((resolve) => (confirm = resolve)));
    const pending = flow.handleInvalidatePermit(permit);
    await Promise.resolve();
    await Promise.resolve();
    expect(flow.getPermits()[0].isNonceUsed).toBeUndefined();
    expect(flow.updatePermitStatusCache).not.toHaveBeenCalled();
    confirm({ status: "success" });
    expect(await pending).toEqual({ success: true, txHash });
    expect(flow.getPermits()[0].isNonceUsed).toBe(true);
  });

  test("a reverted transaction leaves the permit visible and retryable", async () => {
    const flow = setup({ status: "reverted" });
    expect(await flow.handleInvalidatePermit(permit)).toEqual({ success: false, txHash: "" });
    expect(flow.getPermits()).toEqual([permit]);
    expect(flow.updatePermitStatusCache).not.toHaveBeenCalled();
    expect(flow.setError).toHaveBeenCalledWith(expect.stringContaining("Invalidation failed with status: reverted"));
    expect(state.current[permit.signature]).toBe(false);
  });

  test("simulation failure leaves the permit visible without requesting a transaction", async () => {
    const flow = setup();
    flow.simulateContract.mockRejectedValueOnce(new Error("Invalid signature"));
    expect(await flow.handleInvalidatePermit(permit)).toEqual({ success: false, txHash: "" });
    expect(flow.getPermits()).toEqual([permit]);
    expect(flow.writeContract).not.toHaveBeenCalled();
    expect(flow.updatePermitStatusCache).not.toHaveBeenCalled();
    expect(state.current[permit.signature]).toBe(false);
  });

  test("wallet rejection leaves the permit visible and clears pending state", async () => {
    const flow = setup();
    flow.writeContract.mockRejectedValueOnce(new Error("User rejected request"));
    expect(await flow.handleInvalidatePermit(permit)).toEqual({ success: false, txHash: "" });
    expect(flow.getPermits()).toEqual([permit]);
    expect(flow.updatePermitStatusCache).not.toHaveBeenCalled();
    expect(flow.waitForTransactionReceipt).not.toHaveBeenCalled();
    expect(flow.setError).toHaveBeenCalledWith(expect.stringContaining("User rejected request"));
    expect(state.current[permit.signature]).toBe(false);
  });
});

test("self-invalidation tests leave React hooks and other exports intact", () => {
  expect(React.useCallback).toBe(originalUseCallback);
  expect(React.useState).toBe(originalUseState);
  expect(typeof React.useRef).toBe("function");
});
