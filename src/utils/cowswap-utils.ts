import type { Address, Hex, PublicClient, WalletClient } from "viem";
import { getSettlementToken, getTokenInfo } from "../constants/supported-reward-tokens.ts";
import type { PermitData } from "../types.ts";

const SETTLEMENT: Address = "0x9008D19f58AAbD9eD0D60971565AA8510560ab41";
const VAULT_RELAYER: Address = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110";
const APP_DATA: Hex = `0x${"00".repeat(32)}`;
// Precomputed keccak256 UTF-8 hashes for the only enum values accepted below.
const KIND_SELL: Hex = "0xf3b277728b3fee749481eb3e0b3b48980dbbab78658fc419025cb16eee346775";
const BALANCE_ERC20: Hex = "0x5a28e9363bb942b639270062aa6bb295f434bcdfc42c97267bf003f272060dc9";
const SLIPPAGE_BPS = 50n; // 0.5%; the signed buy amount is the minimum received.
const API_NETWORKS: Record<number, string> = { 1: "mainnet", 100: "xdai", 42161: "arbitrum_one" };
const erc20Abi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }],
    outputs: [{ type: "bool" }],
  },
] as const;
const orderTypes = {
  Order: [
    { name: "sellToken", type: "address" },
    { name: "buyToken", type: "address" },
    { name: "receiver", type: "address" },
    { name: "sellAmount", type: "uint256" },
    { name: "buyAmount", type: "uint256" },
    { name: "validTo", type: "uint32" },
    { name: "appData", type: "bytes32" },
    { name: "feeAmount", type: "uint256" },
    { name: "kind", type: "bytes32" },
    { name: "partiallyFillable", type: "bool" },
    { name: "sellTokenBalance", type: "bytes32" },
    { name: "buyTokenBalance", type: "bytes32" },
  ],
} as const;

export interface CowSwapQuoteParams {
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  userAddress: Address;
  receiver: Address;
  chainId: number;
}

interface CowSwapOrder {
  sellToken: Address;
  buyToken: Address;
  receiver: Address;
  sellAmount: string;
  buyAmount: string;
  validTo: number;
  appData: Hex;
  feeAmount: string;
  kind: "sell";
  partiallyFillable: false;
  sellTokenBalance: "erc20";
  buyTokenBalance: "erc20";
}

export interface CowSwapQuoteResult {
  estimatedAmountOut: bigint;
  feeAmount: bigint;
  order: CowSwapOrder;
  quoteId: number;
  expiration: string;
}

function apiUrl(chainId: number): string {
  const network = API_NETWORKS[chainId];
  if (!network) throw new Error(`CoW Swap is not supported on network ${chainId}`);
  return `https://api.cow.fi/${network}/api/v1`;
}

async function post<T>(chainId: number, path: string, body: unknown): Promise<T> {
  const response = await fetch(`${apiUrl(chainId)}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`CoW Swap ${path} failed (${response.status}): ${await response.text()}`);
  return response.json() as Promise<T>;
}

export function minimumCowSwapPayout(estimatedAmountOut: bigint): bigint {
  return (estimatedAmountOut * (10000n - SLIPPAGE_BPS)) / 10000n;
}

/** A sell quote includes fees in amountIn, so cash-out never spends more than the permit. */
export async function getCowSwapQuote(params: CowSwapQuoteParams): Promise<CowSwapQuoteResult> {
  apiUrl(params.chainId);
  const settlementToken = getSettlementToken(params.chainId);
  if (!settlementToken || settlementToken.address.toLowerCase() !== params.tokenIn.toLowerCase()) {
    throw new Error("Cash-out only supports UUSD settlements on this network");
  }
  if (!getTokenInfo(params.chainId, params.tokenOut)) throw new Error("Unsupported payout token");
  if (params.tokenIn.toLowerCase() === params.tokenOut.toLowerCase()) throw new Error("No swap is needed for UUSD payouts");
  if (params.amountIn <= 0n) throw new Error("Cash-out amount must be positive");
  if (![params.userAddress, params.receiver].every((address) => /^0x[0-9a-f]{40}$/i.test(address) && !/^0x0{40}$/i.test(address))) {
    throw new Error("A valid wallet and beneficiary are required");
  }

  const validTo = Math.floor(Date.now() / 1000) + 1200;
  const { quote, id, expiration } = await post<{ quote: CowSwapOrder; id: number; expiration: string }>(params.chainId, "quote", {
    sellToken: params.tokenIn,
    buyToken: params.tokenOut,
    sellAmountBeforeFee: params.amountIn.toString(),
    from: params.userAddress,
    receiver: params.receiver,
    kind: "sell",
    validTo,
    appData: APP_DATA,
    partiallyFillable: false,
    sellTokenBalance: "erc20",
    buyTokenBalance: "erc20",
    signingScheme: "eip712",
  });

  // Never sign a response that changes the recipient, tokens, budget or order semantics.
  if (
    !quote ||
    quote.sellToken?.toLowerCase() !== params.tokenIn.toLowerCase() ||
    quote.buyToken?.toLowerCase() !== params.tokenOut.toLowerCase() ||
    quote.receiver?.toLowerCase() !== params.receiver.toLowerCase() ||
    quote.appData !== APP_DATA ||
    quote.kind !== "sell" ||
    quote.partiallyFillable !== false ||
    quote.sellTokenBalance !== "erc20" ||
    quote.buyTokenBalance !== "erc20" ||
    !Number.isInteger(quote.validTo) ||
    quote.validTo > validTo ||
    quote.validTo <= Date.now() / 1000 ||
    !Number.isSafeInteger(id) ||
    !(Date.parse(expiration) > Date.now()) ||
    ![quote.sellAmount, quote.buyAmount, quote.feeAmount].every((amount) => /^\d+$/.test(amount)) ||
    BigInt(quote.sellAmount) <= 0n ||
    BigInt(quote.buyAmount) <= 0n ||
    BigInt(quote.sellAmount) + BigInt(quote.feeAmount) !== params.amountIn
  ) {
    throw new Error("Invalid CoW Swap quote");
  }

  if (minimumCowSwapPayout(BigInt(quote.buyAmount)) <= 0n) throw new Error("Payout is too small to swap");

  // Copy only order fields, excluding any untrusted extra fields from the API.
  const order: CowSwapOrder = {
    sellToken: params.tokenIn,
    buyToken: params.tokenOut,
    receiver: params.receiver,
    sellAmount: quote.sellAmount,
    buyAmount: quote.buyAmount,
    validTo: quote.validTo,
    appData: APP_DATA,
    feeAmount: quote.feeAmount,
    kind: "sell",
    partiallyFillable: false,
    sellTokenBalance: "erc20",
    buyTokenBalance: "erc20",
  };
  return { estimatedAmountOut: BigInt(order.buyAmount), feeAmount: BigInt(order.feeAmount), order, quoteId: id, expiration };
}

/** Called only after the permit transfer has a successful receipt. Submission is not settlement. */
export async function submitCowSwapOrder(
  params: CowSwapQuoteParams,
  publicClient: PublicClient,
  walletClient: WalletClient,
  minimumAmountOut = 0n
): Promise<string> {
  const chain = publicClient.chain;
  if (!chain || chain.id !== params.chainId) throw new Error("Public client is not on the permit network");
  const checkChain = async () => {
    if ((await walletClient.getChainId()) !== params.chainId) {
      throw new Error("Switch back to the permit network before cashing out");
    }
  };
  await checkChain();
  let quote = await getCowSwapQuote(params);
  if (quote.estimatedAmountOut < minimumAmountOut) throw new Error("Payout quote changed beyond the slippage limit");
  const balance = await publicClient.readContract({ address: params.tokenIn, abi: erc20Abi, functionName: "balanceOf", args: [params.userAddress] });
  if (balance < params.amountIn) throw new Error("Insufficient UUSD balance for cash-out");
  const allowance = await publicClient.readContract({
    address: params.tokenIn,
    abi: erc20Abi,
    functionName: "allowance",
    args: [params.userAddress, VAULT_RELAYER],
  });
  // Preserve allowance reserved by earlier, still-open Claim All orders. Grant only
  // this order's additional budget, capped by the wallet balance (never unlimited).
  if (allowance < balance) {
    const approvalAmount = allowance + params.amountIn < balance ? allowance + params.amountIn : balance;
    const hash = await walletClient.writeContract({
      address: params.tokenIn,
      abi: erc20Abi,
      functionName: "approve",
      args: [VAULT_RELAYER, approvalAmount],
      account: params.userAddress,
      chain,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error("UUSD approval failed");
  }
  // Approval may have taken longer than the quote's lifetime.
  if (Date.parse(quote.expiration) <= Date.now() + 5000) quote = await getCowSwapQuote(params);
  await checkChain();
  const currentMinimum = minimumCowSwapPayout(quote.estimatedAmountOut);
  const minimumBuyAmount = currentMinimum > minimumAmountOut ? currentMinimum : minimumAmountOut;
  if (quote.estimatedAmountOut < minimumBuyAmount) throw new Error("Payout quote changed beyond the slippage limit");
  const order = { ...quote.order, buyAmount: minimumBuyAmount.toString() };
  const signature = await walletClient.signTypedData({
    account: params.userAddress,
    domain: { name: "Gnosis Protocol", version: "v2", chainId: params.chainId, verifyingContract: SETTLEMENT },
    types: orderTypes,
    primaryType: "Order",
    message: {
      ...order,
      sellAmount: BigInt(order.sellAmount),
      buyAmount: minimumBuyAmount,
      feeAmount: BigInt(order.feeAmount),
      kind: KIND_SELL,
      sellTokenBalance: BALANCE_ERC20,
      buyTokenBalance: BALANCE_ERC20,
    },
  });
  // Do not post a signature if the wallet changed networks while signing.
  await checkChain();
  if (Date.parse(quote.expiration) <= Date.now() || order.validTo <= Date.now() / 1000) throw new Error("CoW Swap quote expired; UUSD remains in your wallet");
  const orderId = await post<string>(params.chainId, "orders", {
    ...order,
    from: params.userAddress,
    signature,
    signingScheme: "eip712",
    quoteId: quote.quoteId,
  });
  if (typeof orderId !== "string" || !/^0x[0-9a-f]{112}$/i.test(orderId)) {
    throw new Error("CoW order submission could not be confirmed; check your open orders");
  }
  return orderId;
}

/** Quote each permit separately: fees for a combined order cannot price individual claims. */
export async function quotePermitRewards(
  permits: Map<string, PermitData>,
  tokenOut: Address | null,
  address: Address | undefined,
  chainId: number | undefined
): Promise<Map<string, PermitData>> {
  return new Map(
    await Promise.all(
      Array.from(permits, async ([key, original]): Promise<[string, PermitData]> => {
        const permit = { ...original, estimatedAmountOut: undefined, quoteError: null, quoteTokenAddress: tokenOut ?? undefined };
        if (
          !tokenOut ||
          !address ||
          permit.networkId !== chainId ||
          permit.beneficiary.toLowerCase() !== address.toLowerCase() ||
          !permit.tokenAddress ||
          permit.tokenAddress.toLowerCase() === tokenOut.toLowerCase() ||
          permit.type !== "erc20-permit" ||
          permit.status === "Claimed" ||
          permit.isNonceUsed ||
          permit.claimStatus === "Success" ||
          permit.claimStatus === "Pending"
        ) {
          return [key, permit];
        }
        try {
          const quote = await getCowSwapQuote({
            tokenIn: permit.tokenAddress as Address,
            tokenOut,
            amountIn: permit.amount,
            userAddress: address,
            receiver: permit.beneficiary as Address,
            chainId: permit.networkId,
          });
          return [key, { ...permit, estimatedAmountOut: quote.estimatedAmountOut.toString() }];
        } catch (error) {
          return [key, { ...permit, quoteError: error instanceof Error ? error.message : String(error) }];
        }
      })
    )
  );
}
