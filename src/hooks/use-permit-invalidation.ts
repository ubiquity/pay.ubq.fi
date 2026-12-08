import { useCallback, useState } from "react";
import type { Address, Chain, PublicClient, WalletClient } from "viem";
import permit2Abi from "../fixtures/permit2-abi.ts";
import type { PermitData } from "../types.ts";
import { deriveNonceBitmap, groupPermitsForInvalidation } from "../utils/permit-invalidation-utils.ts";

interface UsePermitInvalidationProps {
  setPermits: React.Dispatch<React.SetStateAction<PermitData[]>>;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  updatePermitStatusCache: (permitKey: string, status: Partial<PermitData>) => void;
  publicClient: PublicClient | null;
  walletClient: WalletClient | null;
  address: Address | undefined;
  chain: Chain | null;
}

export function usePermitInvalidation({
  setPermits,
  setError,
  updatePermitStatusCache,
  publicClient,
  walletClient,
  address,
  chain,
}: UsePermitInvalidationProps) {
  const [isInvalidating, setIsInvalidating] = useState<Record<string, boolean>>({});

  const handleInvalidatePermit = useCallback(
    async (permit: PermitData): Promise<{ success: boolean; txHash: string }> => {
      const permitKey = permit.signature;

      setIsInvalidating((prev) => ({ ...prev, [permitKey]: true }));

      if (!address || !chain || !walletClient || !publicClient) {
        setError("Wallet not connected or chain unavailable");
        setIsInvalidating((prev) => ({ ...prev, [permitKey]: false }));
        return { success: false, txHash: "" };
      }

      const isOwner = permit.owner.toLowerCase() === address.toLowerCase();
      if (!isOwner && permit.beneficiary.toLowerCase() !== address.toLowerCase()) {
        setError("You can only invalidate permits you own or receive");
        setIsInvalidating((prev) => ({ ...prev, [permitKey]: false }));
        return { success: false, txHash: "" };
      }

      try {
        if (
          chain.id !== permit.networkId ||
          (publicClient.chain && publicClient.chain.id !== permit.networkId) ||
          (walletClient.chain && walletClient.chain.id !== permit.networkId)
        ) {
          throw new Error("Switch to the permit's network before deleting it");
        }
        if (!isOwner && (permit.type !== "erc20-permit" || !permit.tokenAddress)) {
          throw new Error("Only ERC20 permits with a token address can be self-invalidated");
        }

        const { wordPos, bitMask } = deriveNonceBitmap(BigInt(permit.nonce));
        const { request } = isOwner
          ? await publicClient.simulateContract({
              address: permit.permit2Address,
              abi: permit2Abi,
              functionName: "invalidateUnorderedNonces",
              args: [wordPos, bitMask],
              account: address,
            })
          : await publicClient.simulateContract({
              address: permit.permit2Address,
              abi: permit2Abi,
              functionName: "permitTransferFrom",
              args: [
                {
                  permitted: { token: permit.tokenAddress, amount: permit.amount },
                  nonce: BigInt(permit.nonce),
                  deadline: BigInt(permit.deadline),
                },
                // Only the signed spender can consume the owner's nonce without claiming any tokens.
                { to: address, requestedAmount: 0n },
                permit.owner,
                permit.signature,
              ],
              account: address,
            });

        const txHash = await walletClient.writeContract(request);

        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
        if (receipt.status !== "success") {
          throw new Error(`Invalidation failed with status: ${receipt.status}`);
        }

        setPermits((prev) => prev.map((p) => (p.signature === permit.signature ? { ...p, status: "Claimed", isNonceUsed: true, transactionHash: txHash } : p)));
        updatePermitStatusCache(permit.signature, { status: "Claimed", isNonceUsed: true, transactionHash: txHash });

        setIsInvalidating((prev) => ({ ...prev, [permitKey]: false }));
        return { success: true, txHash };
      } catch (error) {
        console.error("Failed to invalidate permit:", error);
        const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";
        setError(`Failed to invalidate permit: ${errorMessage}`);
        setIsInvalidating((prev) => ({ ...prev, [permitKey]: false }));
        return { success: false, txHash: "" };
      }
    },
    [address, chain, walletClient, publicClient, setPermits, setError, updatePermitStatusCache]
  );

  const handleInvalidatePermitsBatch = useCallback(
    async (permits: PermitData[]): Promise<{ success: boolean; txHashes: string[] }> => {
      const permitKeys = Array.from(new Set(permits.map((p) => p.signature)));
      if (permitKeys.length === 0) return { success: false, txHashes: [] };

      setIsInvalidating((prev) => {
        const next = { ...prev };
        for (const key of permitKeys) next[key] = true;
        return next;
      });

      if (!address || !chain || !walletClient || !publicClient) {
        setError("Wallet not connected or chain unavailable");
        setIsInvalidating((prev) => {
          const next = { ...prev };
          for (const key of permitKeys) next[key] = false;
          return next;
        });
        return { success: false, txHashes: [] };
      }

      const normalizedAddress = address.toLowerCase();
      const notOwned = permits.filter((permit) => permit.owner.toLowerCase() !== normalizedAddress);
      if (notOwned.length > 0) {
        setError("You can only invalidate permits you own");
        setIsInvalidating((prev) => {
          const next = { ...prev };
          for (const key of permitKeys) next[key] = false;
          return next;
        });
        return { success: false, txHashes: [] };
      }

      const groups = groupPermitsForInvalidation(permits);

      const txHashes: string[] = [];
      let success = true;

      for (const group of groups) {
        const groupPermitKeys = Array.from(new Set(group.signatures));
        try {
          const { request } = await publicClient.simulateContract({
            address: group.permit2Address,
            abi: permit2Abi,
            functionName: "invalidateUnorderedNonces",
            args: [group.wordPos, group.mask],
            account: address,
          });

          const txHash = await walletClient.writeContract(request);

          const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
          if (receipt.status !== "success") {
            throw new Error(`Invalidation failed with status: ${receipt.status}`);
          }

          txHashes.push(String(txHash));

          setPermits((prev) =>
            prev.map((p) => (groupPermitKeys.includes(p.signature) ? { ...p, status: "Claimed", isNonceUsed: true, transactionHash: String(txHash) } : p))
          );

          for (const key of groupPermitKeys) {
            updatePermitStatusCache(key, { status: "Claimed", isNonceUsed: true, transactionHash: String(txHash) });
          }
        } catch (error) {
          console.error("Failed to batch invalidate permits:", error);
          const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";
          setError(`Failed to invalidate permits: ${errorMessage}`);
          success = false;
          break;
        } finally {
          setIsInvalidating((prev) => {
            const next = { ...prev };
            for (const key of groupPermitKeys) next[key] = false;
            return next;
          });
        }
      }

      if (!success) {
        setIsInvalidating((prev) => {
          const next = { ...prev };
          for (const key of permitKeys) next[key] = false;
          return next;
        });
      }

      return { success, txHashes };
    },
    [address, chain, walletClient, publicClient, setPermits, setError, updatePermitStatusCache]
  );

  return {
    handleInvalidatePermit,
    handleInvalidatePermitsBatch,
    isInvalidating,
  };
}
