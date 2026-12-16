// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title SwapMath
/// @notice The two legs of a fixed-for-floating swap on a Morpho index, in USDG units.
///         floating leg = notional * (index now - index at open) / index at open   (floored at zero)
///         fixed leg    = notional * fixed rate * seconds / (365 days)              (rate per year, WAD)
///         The payer of the fixed rate receives the floating leg and pays the fixed leg; the receiver the reverse.
///         Every amount is rounded against the trader and toward the pool (a gain down, a loss up), so the pool never
///         pays out a unit more than the legs are worth.
library SwapMath {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant YEAR = 365 days;

    function floating(uint256 notional, uint256 i0, uint256 i1, bool roundUp) internal pure returns (uint256) {
        if (i1 <= i0 || i0 == 0) return 0;
        return Math.mulDiv(notional, i1 - i0, i0, roundUp ? Math.Rounding.Ceil : Math.Rounding.Floor);
    }

    function fixedLeg(uint256 notional, uint256 rate, uint256 dt, bool roundUp) internal pure returns (uint256) {
        return Math.mulDiv(notional, rate * dt, WAD * YEAR, roundUp ? Math.Rounding.Ceil : Math.Rounding.Floor);
    }

    /// @notice The trader's result so far, signed (positive: the pool owes the trader).
    function pnl(bool payFixed, uint256 notional, uint256 rate, uint256 i0, uint256 i1, uint256 dt)
        internal
        pure
        returns (int256)
    {
        if (payFixed) return int256(floating(notional, i0, i1, false)) - int256(fixedLeg(notional, rate, dt, true));
        return int256(fixedLeg(notional, rate, dt, false)) - int256(floating(notional, i0, i1, true));
    }

    /// @notice The value of the remaining `tau` seconds at the market rate `marketRate` against the agreed `rate`,
    ///         signed for the trader: a payer gains when the market rate rose above the rate it pays.
    function remainingValue(bool payFixed, uint256 notional, uint256 rate, uint256 marketRate, uint256 tau)
        internal
        pure
        returns (int256)
    {
        bool gain = payFixed ? marketRate > rate : rate > marketRate;
        uint256 diff = marketRate > rate ? marketRate - rate : rate - marketRate;
        uint256 v = fixedLeg(notional, diff, tau, !gain);
        return gain ? int256(v) : -int256(v);
    }
}
