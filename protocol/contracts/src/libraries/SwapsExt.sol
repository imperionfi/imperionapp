// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {RateOracle} from "../RateOracle.sol";
import {RatePools} from "../RatePools.sol";
import {MarginAssets} from "../MarginAssets.sol";

/// @title SwapsExt
/// @notice Parts of ImperionSwaps kept in a linked library so the contract stays under the code size limit. They run in
///         ImperionSwaps' own context (delegatecall) on the storage it passes: stock margin held per swap, and the plan
///         for rolling a swap into its next term.
library SwapsExt {
    using SafeERC20 for IERC20;

    uint256 internal constant WAD = 1e18;
    uint256 internal constant YEAR = 365 days;

    uint8 internal constant SEND = 0;
    uint8 internal constant CREDIT = 1;
    uint8 internal constant MOVE = 2;

    struct RollIn {
        bytes32 pool;
        bytes32 market;
        uint8 side;
        uint32 term;
        bool payFixed;
        bool earn;
        address loanOwner;
        uint256 notional;
        uint256 rollLimit;
        uint256 cash;
        uint256 tokenValue;
        uint256 minNotional;
        uint256 imBand;
        uint256 imFloor;
    }

    /// @notice Stock margin of a swap after haircuts.
    function tokensValue(
        mapping(uint256 => address[]) storage tokens,
        mapping(uint256 => mapping(address => uint256)) storage coll,
        uint256 id,
        MarginAssets assets
    ) external view returns (uint256 v) {
        address[] storage ts = tokens[id];
        for (uint256 k; k < ts.length; k++) v += assets.marginValue(ts[k], coll[id][ts[k]]);
    }

    /// @notice Empties a swap's stock margin: sent to `to`, credited to `to`, or moved to swap `newId`.
    function releaseTokens(
        mapping(uint256 => address[]) storage tokens,
        mapping(uint256 => mapping(address => uint256)) storage coll,
        mapping(address => mapping(address => uint256)) storage owedToken,
        uint256 id,
        address to,
        uint8 mode,
        uint256 newId
    ) external {
        address[] storage ts = tokens[id];
        while (ts.length > 0) {
            address t = ts[ts.length - 1];
            ts.pop();
            uint256 amt = coll[id][t];
            coll[id][t] = 0;
            if (mode == MOVE) {
                coll[newId][t] = amt;
                tokens[newId].push(t);
            } else if (mode == CREDIT) {
                owedToken[to][t] += amt;
            } else {
                IERC20(t).safeTransfer(to, amt);
            }
        }
    }

    /// @notice Sells a swap's stock margin to `buyer` at the price less `discBps`; a token whose feed does not answer
    ///         is credited to the owner instead. Returns the USDG the buyer paid (now held by the caller).
    function sellTokens(
        mapping(uint256 => address[]) storage tokens,
        mapping(uint256 => mapping(address => uint256)) storage coll,
        mapping(address => mapping(address => uint256)) storage owedToken,
        uint256 id,
        address owner_,
        address buyer,
        uint256 discBps,
        MarginAssets assets,
        IERC20 usdg
    ) external returns (uint256 paid) {
        address[] storage ts = tokens[id];
        while (ts.length > 0) {
            address t = ts[ts.length - 1];
            uint256 amt = coll[id][t];
            ts.pop();
            coll[id][t] = 0;
            (uint256 v,, bool ok) = assets.price(t, amt);
            if (!ok) {
                owedToken[owner_][t] += amt;
                continue;
            }
            uint256 price_ = Math.mulDiv(v, 10_000 - discBps, 10_000, Math.Rounding.Ceil);
            usdg.safeTransferFrom(buyer, address(this), price_);
            paid += price_;
            IERC20(t).safeTransfer(buyer, amt);
        }
    }

    /// @notice Whether and how a settled swap rolls: the next notional (zero: it does not roll), its rate, fee and the
    ///         USDG margin it carries. A lock linked to a loan is sized to the loan as it is now; an earn position
    ///         deposits everything it holds less the fee.
    function planRoll(RollIn memory r, RatePools pools, RateOracle oracle)
        external
        view
        returns (uint256 n, uint256 rate, uint256 fee, uint256 margin)
    {
        n = r.notional;
        if (r.earn) n = r.cash;
        else if (r.loanOwner != address(0)) n = oracle.debtOf(r.market, r.loanOwner);
        if (n < r.minNotional) return (0, 0, 0, 0);
        try pools.quote(r.pool, r.payFixed, n) returns (uint256 q, uint256 f) {
            (rate, fee) = (q, f);
        } catch {
            return (0, 0, 0, 0);
        }
        if (r.earn) {
            if (r.cash <= fee) return (0, 0, 0, 0);
            n = r.cash - fee;
            if (n < r.minNotional) return (0, 0, 0, 0);
            (rate, fee) = pools.quote(r.pool, false, n);
            n = r.cash - fee; // everything goes back in (the fee on the smaller amount is a hair lower)
        }
        if (r.rollLimit != 0 && (r.payFixed ? rate > r.rollLimit : rate < r.rollLimit)) return (0, 0, 0, 0);
        if (pools.grossNotional(r.market, r.side) + n > pools.marketCap(r.market, r.side)) return (0, 0, 0, 0);
        if (r.cash < fee + (r.earn ? n : 0)) return (0, 0, 0, 0);
        margin = r.earn ? r.cash - fee - n : r.cash - fee;
        if (!r.earn) {
            uint256 im = Math.mulDiv(n, r.imBand * r.term, WAD * YEAR, Math.Rounding.Ceil)
                + Math.mulDiv(n, r.imFloor, WAD, Math.Rounding.Ceil);
            if (margin + r.tokenValue < im) return (0, 0, 0, 0);
        }
    }
}
