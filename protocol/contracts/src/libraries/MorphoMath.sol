// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IMorpho, IIrm, MarketParams, Market} from "../interfaces/IMorpho.sol";

/// @title MorphoMath
/// @notice Morpho's own arithmetic, so the floating rate Imperion settles against is exactly what Morpho charges.
///         `expected` is Morpho's state with the interest accrued since its last update added in, computed the way
///         Morpho itself accrues (MorphoBalancesLib): the rate model's view, three Taylor terms, the fee as shares.
///         Nothing has to call Morpho first, so the floating leg needs no keeper.
///
///         The two indices are the prices of one share, with Morpho's virtual offsets:
///           borrow index = (totalBorrowAssets + 1) / (totalBorrowShares + 1e6), scaled by 1e24
///           supply index = (totalSupplyAssets + 1) / (totalSupplyShares + 1e6), scaled by 1e24
///         A borrower's debt and a lender's deposit grow exactly as these do. The scale makes an index start near 1e18.
library MorphoMath {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant YEAR = 365 days;
    uint256 internal constant VIRTUAL_SHARES = 1e6;
    uint256 internal constant VIRTUAL_ASSETS = 1;
    uint256 internal constant INDEX_SCALE = 1e24;

    function wMulDown(uint256 x, uint256 y) internal pure returns (uint256) {
        return (x * y) / WAD;
    }

    /// @dev e^(x*n) - 1 to the third term, as Morpho's MathLib.
    function wTaylorCompounded(uint256 x, uint256 n) internal pure returns (uint256) {
        uint256 first = x * n;
        uint256 second = Math.mulDiv(first, first, 2 * WAD);
        uint256 third = Math.mulDiv(second, first, 3 * WAD);
        return first + second + third;
    }

    function toSharesDown(uint256 assets, uint256 totalAssets, uint256 totalShares) internal pure returns (uint256) {
        return Math.mulDiv(assets, totalShares + VIRTUAL_SHARES, totalAssets + VIRTUAL_ASSETS);
    }

    function toAssetsDown(uint256 shares, uint256 totalAssets, uint256 totalShares) internal pure returns (uint256) {
        return Math.mulDiv(shares, totalAssets + VIRTUAL_ASSETS, totalShares + VIRTUAL_SHARES);
    }

    /// @notice Morpho's state now, interest accrued to this block. `rate` is the per-second rate used for the time since
    ///         the last update (zero when nothing was owed).
    function accrue(Market memory m, MarketParams memory p, uint256 rate) internal view returns (Market memory) {
        uint256 elapsed = block.timestamp - m.lastUpdate;
        if (elapsed != 0 && m.totalBorrowAssets != 0 && p.irm != address(0)) {
            uint256 interest = wMulDown(m.totalBorrowAssets, wTaylorCompounded(rate, elapsed));
            m.totalBorrowAssets += uint128(interest);
            m.totalSupplyAssets += uint128(interest);
            if (m.fee != 0) {
                uint256 feeAmount = wMulDown(interest, m.fee);
                m.totalSupplyShares +=
                    uint128(toSharesDown(feeAmount, m.totalSupplyAssets - feeAmount, m.totalSupplyShares));
            }
        }
        m.lastUpdate = uint128(block.timestamp);
        return m;
    }

    /// @notice Reads Morpho and accrues. Reverts when the rate model reverts (the caller decides what that means).
    function expected(IMorpho morpho, bytes32 id, MarketParams memory p) internal view returns (Market memory m) {
        m = morpho.market(id);
        uint256 rate;
        if (block.timestamp != m.lastUpdate && m.totalBorrowAssets != 0 && p.irm != address(0)) {
            rate = IIrm(p.irm).borrowRateView(p, m);
        }
        return accrue(m, p, rate);
    }

    function borrowIndex(Market memory m) internal pure returns (uint256) {
        return Math.mulDiv(uint256(m.totalBorrowAssets) + VIRTUAL_ASSETS, INDEX_SCALE, uint256(m.totalBorrowShares) + VIRTUAL_SHARES);
    }

    function supplyIndex(Market memory m) internal pure returns (uint256) {
        return Math.mulDiv(uint256(m.totalSupplyAssets) + VIRTUAL_ASSETS, INDEX_SCALE, uint256(m.totalSupplyShares) + VIRTUAL_SHARES);
    }

    /// @notice Borrowed over supplied, in WAD (zero for an empty market).
    function utilization(Market memory m) internal pure returns (uint256) {
        return m.totalSupplyAssets == 0 ? 0 : Math.mulDiv(m.totalBorrowAssets, WAD, m.totalSupplyAssets);
    }

    /// @notice What a lender earns per second when borrowers pay `borrowRate` per second: the rate times utilization,
    ///         less Morpho's fee.
    function supplyRate(uint256 borrowRate, Market memory m) internal pure returns (uint256) {
        return wMulDown(wMulDown(borrowRate, utilization(m)), WAD - m.fee);
    }
}
