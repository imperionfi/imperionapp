// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title CapMath
/// @notice The price of a rate cap: a call spread on the average rate over the term, in the normal (Bachelier) model,
///         which suits rates (they move by amounts, not by percentages, and can sit near zero).
///             s     = vol * sqrt(term / 3 years)      the spread of the term's average rate (an average of a random
///                                                      walk moves a third as much in variance as its end point)
///             C(K)  = (F - K) N(d) + s n(d),  d = (F - K) / s
///             price = C(strike) - C(strike + band)    a cap pays at most `band` above the strike
///         F is the pool's fixed rate for the term (what the pool expects the average to be). All numbers are WAD.
///         N is the normal distribution (Zelen and Severo, error under 7.5e-8), n its density; exp is computed by
///         halving into powers of two and a series.
library CapMath {
    int256 internal constant WAD = 1e18;
    int256 internal constant LN2 = 693147180559945309;
    int256 internal constant INV_SQRT_2PI = 398942280401432678;

    /// @notice e^(-x) for x >= 0, WAD.
    function expNeg(int256 x) internal pure returns (int256) {
        if (x <= 0) return WAD;
        if (x > 41 * WAD) return 0;
        int256 k = x / LN2;
        int256 r = x - k * LN2; // 0 <= r < ln 2
        int256 term = WAD;
        int256 sum = WAD;
        for (int256 i = 1; i <= 20; i++) {
            term = (term * -r) / (i * WAD);
            sum += term;
            if (term == 0) break;
        }
        return sum >> uint256(k);
    }

    /// @notice The normal density at d.
    function pdf(int256 d) internal pure returns (int256) {
        return (INV_SQRT_2PI * expNeg((d * d) / (2 * WAD))) / WAD;
    }

    /// @notice The normal distribution at d.
    function cdf(int256 d) internal pure returns (int256) {
        int256 a = d < 0 ? -d : d;
        int256 t = (WAD * WAD) / (WAD + (231641900000000000 * a) / WAD);
        int256 poly = 1330274429000000000;
        poly = (poly * t) / WAD - 1821255978000000000;
        poly = (poly * t) / WAD + 1781477937000000000;
        poly = (poly * t) / WAD - 356563782000000000;
        poly = (poly * t) / WAD + 319381530000000000;
        poly = (poly * t) / WAD;
        int256 tail = (pdf(a) * poly) / WAD;
        return d >= 0 ? WAD - tail : tail;
    }

    /// @notice A call on the average rate: (F - K) N(d) + s n(d); max(F - K, 0) when s is zero.
    function call(int256 f, int256 k, int256 s) internal pure returns (int256) {
        if (s <= 0) return f > k ? f - k : int256(0);
        int256 d = ((f - k) * WAD) / s;
        int256 v = ((f - k) * cdf(d)) / WAD + (s * pdf(d)) / WAD;
        return v > 0 ? v : int256(0);
    }

    /// @notice The spread of the term's average rate: vol * sqrt(term / (3 * 365 days)).
    function spread(uint256 vol, uint256 term) internal pure returns (uint256) {
        return Math.mulDiv(vol, Math.sqrt(Math.mulDiv(term, 1e36, 3 * 365 days)), 1e18);
    }

    /// @notice The price of a cap with a ceiling, as a rate (per year, WAD): what it is worth per unit of notional and
    ///         year of term.
    function rate(uint256 forward, uint256 strike, uint256 band, uint256 vol, uint256 term) internal pure returns (uint256) {
        int256 s = int256(spread(vol, term));
        int256 a = call(int256(forward), int256(strike), s);
        int256 b = call(int256(forward), int256(strike + band), s);
        return a > b ? uint256(a - b) : 0;
    }
}
