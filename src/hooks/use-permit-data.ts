import { useCallback, useEffect, useRef, useState } from "react";
import { type Address } from "viem";
import type { AllowanceAndBalance, PermitData } from "../types.ts";
import { quotePermitRewards } from "../utils/cowswap-utils.ts";
import { applyPermitStatusOverrides, loadPermitStatusCache, upsertPermitStatusOverride } from "../utils/permit-status-cache.ts";
import type { WorkerResponse } from "../workers/permit-checker.worker.ts";
import { getPermitCheckerWorker, type PermitCheckerWorker } from "../workers/permit-worker-client.ts";

interface UsePermitDataProps {
  address: Address | undefined;
  isConnected: boolean;
  preferredRewardTokenAddress: Address | null;
  chainId: number | undefined;
}

export function usePermitData({ address, isConnected, preferredRewardTokenAddress, chainId }: UsePermitDataProps) {
  const [permits, setPermits] = useState<PermitData[]>([]);
  const [balancesAndAllowances, setBalancesAndAllowances] = useState<Map<string, AllowanceAndBalance>>(new Map());
  const [isLoading, setIsLoading] = useState(true);
  const [isQuoting, setIsQuoting] = useState(false);
  const [isFundingWallet, setIsFundingWallet] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [worker, setWorker] = useState<PermitCheckerWorker | null>(null);
  const allPermitsRef = useRef<Map<string, PermitData>>(new Map());
  const requestIdRef = useRef(0);
  const lastAddressRef = useRef<string | null>(null);

  const filterPermits = useCallback(
    (permitsMap: Map<string, PermitData>) => {
      const normalizedAddress = address?.toLowerCase();
      let fundingWallet = false;
      if (normalizedAddress) {
        for (const permit of permitsMap.values()) {
          if (permit.owner.toLowerCase() === normalizedAddress) {
            fundingWallet = true;
            break;
          }
        }
      }
      setIsFundingWallet(fundingWallet);

      const filtered: PermitData[] = [];
      permitsMap.forEach((permit) => {
        const nonceCheckFailed = !!(permit.checkError && permit.checkError.toLowerCase().includes("nonce"));
        const shouldFilter = permit.isNonceUsed === true || nonceCheckFailed || permit.status === "Claimed";
        if (!shouldFilter) filtered.push(permit);
      });
      setPermits(filtered);
    },
    [address]
  );

  const fetchQuotes = useCallback(
    (permitsMap: Map<string, PermitData>) => quotePermitRewards(permitsMap, preferredRewardTokenAddress, address, chainId),
    [preferredRewardTokenAddress, address, chainId]
  );

  useEffect(() => {
    let cancelled = false;

    const initWorker = async () => {
      try {
        const { worker, ready } = getPermitCheckerWorker();
        await ready;
        if (cancelled) return;
        setWorker(worker);
      } catch (e: unknown) {
        if (cancelled) return;
        const message = e instanceof Error ? e.message : String(e);
        console.warn("[use-permit-data] Worker initialization failed:", message);
        setError(message);
        setWorker(null);
        setIsLoading(false);
        setIsFundingWallet(false);
      }
    };

    void initWorker();

    return () => {
      cancelled = true;
      setWorker(null);
    };
  }, []);

  useEffect(() => {
    if (!worker) return;

    const onMessage = (event: MessageEvent<WorkerResponse>) => {
      const data = event.data;
      switch (data.type) {
        case "NEW_PERMITS_VALIDATED": {
          if (data.requestId !== requestIdRef.current) return;
          const normalizedAddress = address?.toLowerCase();
          if (!normalizedAddress) return;
          const validated: PermitData[] = data.permits || [];

          const statusOverrides = loadPermitStatusCache(normalizedAddress);
          const newPermits = new Map<string, PermitData>();
          validated.forEach((permit) => {
            newPermits.set(permit.signature, applyPermitStatusOverrides(permit, statusOverrides));
          });

          setBalancesAndAllowances(data.balancesAndAllowances);
          allPermitsRef.current = newPermits;
          filterPermits(newPermits);
          setIsLoading(false);
          break;
        }
        case "PERMITS_ERROR": {
          if (data.requestId !== requestIdRef.current) return;
          const normalizedAddress = address?.toLowerCase();
          if (!normalizedAddress) return;
          setError(`Error processing permits: ${data.error}`);
          setIsLoading(false);
          break;
        }
      }
    };

    const onError = (event: ErrorEvent) => {
      console.error("[use-permit-data] Worker error:", event);
      setError(`Worker error: ${event.message}`);
      setIsLoading(false);
      setWorker(null);
    };

    worker.addEventListener("message", onMessage as EventListener);
    worker.addEventListener("error", onError as EventListener);

    return () => {
      worker.removeEventListener("message", onMessage as EventListener);
      worker.removeEventListener("error", onError as EventListener);
    };
  }, [worker, address, filterPermits]);

  useEffect(() => {
    const normalizedAddress = address?.toLowerCase() ?? null;

    if (!isConnected || !address) {
      lastAddressRef.current = null;
      requestIdRef.current += 1;
      allPermitsRef.current.clear();
      setPermits([]);
      setBalancesAndAllowances(new Map());
      setIsLoading(false);
      setIsFundingWallet(false);
      return;
    }

    if (lastAddressRef.current && normalizedAddress && lastAddressRef.current !== normalizedAddress) {
      requestIdRef.current += 1;
      allPermitsRef.current.clear();
      setPermits([]);
      setBalancesAndAllowances(new Map());
      setIsFundingWallet(false);
    }
    lastAddressRef.current = normalizedAddress;

    if (!worker) return;

    requestIdRef.current += 1;
    const requestId = requestIdRef.current;
    setIsLoading(true);
    setError(null);
    worker.postMessage({ type: "FETCH_NEW_PERMITS", payload: { address, requestId } });
  }, [isConnected, address, worker]);

  useEffect(() => {
    let cancelled = false;
    if (isConnected && address && chainId && worker && !isLoading) {
      setIsQuoting(true);
      fetchQuotes(new Map(allPermitsRef.current))
        .then((mapWithQuotes) => {
          if (cancelled) return; // A newer preference/account/network must win over stale quotes.
          // Quote requests can overlap a claim. Merge only quote fields into the
          // latest records so a completed/pending claim is never made claimable again.
          mapWithQuotes.forEach((quoted, key) => {
            const current = allPermitsRef.current.get(key);
            if (current) {
              allPermitsRef.current.set(key, {
                ...current,
                estimatedAmountOut: quoted.estimatedAmountOut,
                quoteError: quoted.quoteError,
                quoteTokenAddress: quoted.quoteTokenAddress,
              });
            }
          });
          filterPermits(allPermitsRef.current);
        })
        .catch((e: unknown) => {
          if (!cancelled) setError(`Failed to update swap quotes: ${e instanceof Error ? e.message : String(e)}`);
        })
        .finally(() => {
          if (!cancelled) setIsQuoting(false);
        });
    } else {
      setIsQuoting(false);
    }
    return () => {
      cancelled = true;
    };
  }, [isConnected, address, chainId, worker, isLoading, fetchQuotes, filterPermits]);

  const updatePermitStatusCache = useCallback(
    (permitKey: string, statusUpdate: Partial<PermitData>) => {
      const walletAddress = address?.toLowerCase();
      if (!walletAddress) return;

      upsertPermitStatusOverride(walletAddress, permitKey, {
        status: statusUpdate.status,
        isNonceUsed: statusUpdate.isNonceUsed,
        transactionHash: statusUpdate.transactionHash,
      });

      const normalizedKey = permitKey.toLowerCase();
      let existingKey: string | undefined;

      if (allPermitsRef.current.has(permitKey)) {
        existingKey = permitKey;
      } else if (allPermitsRef.current.has(normalizedKey)) {
        existingKey = normalizedKey;
      } else {
        for (const key of allPermitsRef.current.keys()) {
          if (key.toLowerCase() === normalizedKey) {
            existingKey = key;
            break;
          }
        }
      }

      if (!existingKey) return;
      const existing = allPermitsRef.current.get(existingKey);
      if (!existing) return;

      allPermitsRef.current.set(existingKey, { ...existing, ...statusUpdate });
      filterPermits(allPermitsRef.current);
    },
    [address, filterPermits]
  );

  return {
    permits,
    setPermits,
    balancesAndAllowances,
    setBalancesAndAllowances,
    isLoading,
    error,
    setError,
    isWorkerInitialized: !!worker,
    updatePermitStatusCache,
    isQuoting,
    isFundingWallet,
  };
}
