import type { Address } from "viem";
import { getSettlementToken, getSupportedRewardTokensForChain } from "../constants/supported-reward-tokens";

interface RewardPreferenceSelectorProps {
  chainId: number | undefined;
  selectedAddress: Address | null;
  onPreferenceChange: (selectedAddress: Address | null) => void;
}

export function RewardPreferenceSelector({ chainId, selectedAddress, onPreferenceChange }: RewardPreferenceSelectorProps) {
  const availableTokens = getSettlementToken(chainId) ? getSupportedRewardTokensForChain(chainId) : [];
  const isDisabled = availableTokens.length === 0;

  return (
    <div className="reward-preference-selector">
      <select
        id="reward-token-select"
        aria-label="Preferred payout asset"
        value={selectedAddress || ""}
        onChange={(event) => onPreferenceChange((event.target.value as Address) || null)}
        disabled={isDisabled}
        title={isDisabled ? "UUSD cash-out is not available on this network" : "Select your preferred payout asset (CoW Swap, 0.5% maximum slippage)"}
      >
        <option value="">{isDisabled ? "Claim original token" : "Claim UUSD (no swap)"}</option>
        {availableTokens
          .filter((token) => token.symbol !== "UUSD")
          .map((token) => (
            <option key={token.address} value={token.address}>
              Claim in {token.symbol}
            </option>
          ))}
      </select>
      {isDisabled && chainId && <span style={{ marginLeft: "10px", fontStyle: "italic" }}>(Not available on this network)</span>}
    </div>
  );
}
