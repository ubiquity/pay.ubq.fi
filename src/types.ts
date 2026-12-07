import type { Tables } from "./database.types.ts";

// Only the columns selected by the permit queries are available on joined rows.
export type PermitRow = Tables<"permits"> & {
  token: Pick<Tables<"tokens">, "address" | "network"> | null;
  partner: { wallet: Pick<Tables<"wallets">, "address"> | null } | null;
  location: Pick<Tables<"locations">, "node_url"> | null;
  users: { wallets: Pick<Tables<"wallets">, "address"> };
};

type TokenInfo = Pick<Tables<"tokens">, "address" | "network"> & { decimals?: number };

type PartnerInfo = {
  wallet?: { address: NonNullable<Tables<"wallets">["address"]> };
};

export interface AllowanceAndBalance {
  networkId: number;
  permit2Address: string;
  tokenAddress: string;
  owner: string;
  balance?: bigint;
  allowance?: bigint;
  maxClaimable?: bigint; // Maximum claimable amount based on allowance and balance
  error?: string;
}

export interface PermitData {
  nonce: Tables<"permits">["nonce"];
  amount: bigint;
  token_id?: Tables<"permits">["token_id"];
  networkId: number;
  beneficiary: string;
  beneficiaryUserId?: Tables<"users">["id"]; // GitHub user ID for username lookup
  deadline: Tables<"permits">["deadline"];
  signature: Tables<"permits">["signature"];
  type: "erc20-permit" | "erc721-permit";
  owner: string; // Funder
  tokenAddress?: string;
  githubCommentUrl: string;
  token?: TokenInfo;
  partner?: PartnerInfo;
  permit2Address: `0x${string}`;

  // Frontend-specific statuses for validation/testing
  status?: "Valid" | "Claimed" | "Expired" | "Invalid" | "Fetching" | "Testing";
  testError?: string; // For storing error messages during claim testing

  // Frontend-specific statuses for actual claiming
  claimStatus?: "Idle" | "Pending" | "Success" | "Error";
  claimError?: string;
  transactionHash?: string; // Store claim tx hash

  // Frontend-specific checks for prerequisites (balance/allowance)
  ownerBalanceSufficient?: boolean;
  permit2AllowanceSufficient?: boolean;
  checkError?: string; // Error during balance/allowance check
  isNonceUsed?: boolean; // Added for nonce check result

  // Estimated value (potentially added by backend)
  usdValue?: number;

  // --- Fields for CowSwap Quote Estimation ---
  estimatedAmountOut?: string; // Store as string (wei) to handle large numbers
  quoteError?: string | null; // Error message if quote fetching fails for this permit's group
}
