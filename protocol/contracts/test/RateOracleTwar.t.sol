// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Setup} from "./utils/Setup.sol";
import {RateOracle} from "../src/RateOracle.sol";
import {ImperionAuth} from "../src/governance/ImperionAuth.sol";

contract RateOracleTwarTest is Setup {
    function setUp() public {
        _setupMorpho();
        _setupOracle();
    }

    uint256 now_;

    /// @dev The clock is kept in storage: with the IR optimizer block.timestamp can read the same inside one function.
    function _at(uint256 dt) internal {
        if (now_ == 0) now_ = block.timestamp;
        now_ += dt;
        vm.warp(now_);
    }

    /// @dev pokes every `step` seconds for `total` seconds
    function _run(uint256 total, uint256 step) internal {
        for (uint256 t; t < total; t += step) {
            _at(step);
            oracle.poke(mid);
        }
    }

    function test_listWritesTheFirstObservationAndIsNotReadyAtOnce() public {
        assertEq(oracle.observationCount(mid), 1);
        (, , bool ready) = oracle.twar(mid, 0);
        assertFalse(ready);
        _at(oracle.window() / 4);
        (uint256 apr, uint256 span, bool r2) = oracle.twar(mid, 0);
        assertTrue(r2);
        assertEq(span, oracle.window() / 4);
        assertApproxEqRel(apr, 5e16, 1e14);
    }

    function test_averageEqualsTheSteadyRate() public {
        _run(12 hours, 10 minutes);
        (uint256 b, uint256 span, bool ready) = oracle.twar(mid, 0);
        (uint256 s,,) = oracle.twar(mid, 1);
        assertTrue(ready, "ready");
        assertGe(span, 6 hours, "covers the window");
        assertLe(span, 6 hours + 10 minutes, "and no more than one step past it");
        assertApproxEqRel(b, 5e16, 1e14, "5% a year");
        assertApproxEqRel(s, 4.5e16, 1e14, "lenders earn 90% of it");
    }

    function test_aOneBlockSpikeMovesNothing() public {
        _run(8 hours, 10 minutes);
        (uint256 before,,) = oracle.twar(mid, 0);
        morpho.accrueInterest(mp); // a huge borrow: Morpho accrues at the old rate, then the new rate applies
        irm.setRate(APR5 * 40); // 200% a year at full utilization
        (uint256 sameBlock,,) = oracle.twar(mid, 0);
        assertApproxEqRel(sameBlock, before, 1e12, "nothing accrued at the spiked rate yet");
        _at(2); // held for one block
        morpho.accrueInterest(mp);
        irm.setRate(APR5);
        _at(1);
        (uint256 after_,,) = oracle.twar(mid, 0);
        // two seconds at 200% over a six hour window: under 0.02 percentage points more, while the spot rate was 40x
        assertLt(after_, before + 2e14);
    }

    function test_aHeldSpikeMovesItInProportion() public {
        _run(8 hours, 10 minutes);
        morpho.accrueInterest(mp);
        irm.setRate(APR5 * 3); // 15% a year, held for an hour
        _run(1 hours, 10 minutes);
        (uint256 apr,,) = oracle.twar(mid, 0);
        // 5 hours at 5% and 1 hour at 15% averages about 6.67%
        assertApproxEqRel(apr, 6.666e16, 2e15);
    }

    function test_observationsAreSpacedAndTheRingWraps() public {
        assertFalse(oracle.poke(mid), "too soon after the listing's observation");
        _at(oracle.window() / 48);
        assertTrue(oracle.poke(mid));
        _run(3 days, 7 minutes + 30 seconds);
        assertEq(oracle.observationCount(mid), 96);
        uint256 t0 = oracle.observation(mid, 0).t;
        uint256 t95 = oracle.observation(mid, 95).t;
        assertGt(t95, t0);
        for (uint256 k = 1; k < 96; k++) assertGt(oracle.observation(mid, k).t, oracle.observation(mid, k - 1).t);
        (uint256 apr, uint256 span,) = oracle.twar(mid, 0);
        assertGe(span, 6 hours);
        assertApproxEqRel(apr, 5e16, 1e14);
    }

    function test_withoutPokesTheAverageCoversALongerStretch() public {
        _at(3 days);
        (uint256 apr, uint256 span, bool ready) = oracle.twar(mid, 0);
        assertEq(span, 3 days);
        assertTrue(ready);
        // the compounded growth read as a simple yearly rate: higher by about rate * span / 2
        assertApproxEqRel(apr, 5e16, 3e14);
    }

    function test_pokeNeverRevertsWhenTheRateModelFails() public {
        _at(1 hours);
        irm.setBroken(true);
        assertFalse(oracle.poke(mid));
        assertFalse(oracle.poke(keccak256("unlisted")));
    }

    function test_windowBoundsAndOwner() public {
        vm.expectRevert(ImperionAuth.NotOwner.selector);
        oracle.setWindow(2 hours);
        vm.startPrank(owner);
        vm.expectRevert(RateOracle.BadWindow.selector);
        oracle.setWindow(59 minutes);
        vm.expectRevert(RateOracle.BadWindow.selector);
        oracle.setWindow(8 days);
        oracle.setWindow(1 days);
        vm.stopPrank();
        assertEq(oracle.window(), 1 days);
    }

    /// @dev Wherever observations fall, the average of a steady rate is that rate.
    function testFuzz_steadyRateWhateverThePokes(uint32[6] calldata gaps) public {
        for (uint256 k; k < 6; k++) {
            _at(bound(gaps[k], 1, 1 days));
            oracle.poke(mid);
        }
        _at(1);
        (uint256 apr, uint256 span,) = oracle.twar(mid, 0);
        if (span > 60) assertApproxEqRel(apr, 5e16, 1e15);
    }
}
