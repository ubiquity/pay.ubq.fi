import React, { useEffect, useMemo, useRef, useState } from "react";
import { Address } from "viem";
import { getTokenInfo } from "../constants/supported-reward-tokens";
import { ICONS } from "./iconography";
import { RewardPreferenceSelector } from "./reward-preference-selector";

interface PreferredTokenSelectorButtonProps {
  chainId: number | undefined;
  selectedAddress: Address | null;
  onPreferenceChange: (selectedAddress: Address | null) => void; // Callback for parent
}

export function PreferredTokenSelectorButton({ chainId, selectedAddress, onPreferenceChange }: PreferredTokenSelectorButtonProps) {
  const [isDropdownVisible, setIsDropdownVisible] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null); // Ref for the wrapper div
  const buttonRef = useRef<HTMLButtonElement>(null); // Ref for the button

  // Effect to handle clicks outside the dropdown using capture phase
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setIsDropdownVisible(false);
      }
    }
    if (isDropdownVisible) {
      document.addEventListener("click", handleClickOutside, true);
    } else {
      document.removeEventListener("click", handleClickOutside, true);
    }
    return () => {
      document.removeEventListener("click", handleClickOutside, true);
    };
  }, [isDropdownVisible]);

  // Button click toggles dropdown and stops propagation
  const toggleDropdown = (event: React.MouseEvent) => {
    event.stopPropagation();
    setIsDropdownVisible((prev) => !prev); // Use toggle based on previous state
  };

  // Internal handler for changes from the actual dropdown
  const handleInternalPreferenceChange = (selectedAddress: Address | null) => {
    setIsDropdownVisible(false);
    onPreferenceChange(selectedAddress);
  };

  // Determine which icon to display
  const displayIcon = useMemo(() => {
    if (selectedAddress) {
      const tokenInfo = getTokenInfo(chainId, selectedAddress);
      const iconKey = tokenInfo?.symbol.toUpperCase() as keyof typeof ICONS;
      if (tokenInfo && ICONS[iconKey]) {
        return ICONS[iconKey];
      }
    }
    // Default: Use a generic icon or text
    return ICONS.SWAP; // Alternative default
  }, [selectedAddress, chainId]);

  return (
    <div className="preferred-token-selector-button-wrapper" ref={wrapperRef}>
      <button ref={buttonRef} onClick={toggleDropdown} className="preferred-token-button" title="Select Preferred Reward Token">
        {displayIcon}
      </button>
      {isDropdownVisible && (
        <div className="preference-dropdown-container">
          <RewardPreferenceSelector chainId={chainId} selectedAddress={selectedAddress} onPreferenceChange={handleInternalPreferenceChange} />
        </div>
      )}
    </div>
  );
}
