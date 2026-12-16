// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {MockMorpho, MockIrm, MockMorphoOracle, MockToken} from "../mocks/MockMorpho.sol";
import {MarketParams} from "../../src/interfaces/IMorpho.sol";
import {RateOracle} from "../../src/RateOracle.sol";
import {IMorpho} from "../../src/interfaces/IMorpho.sol";

/// @notice A Morpho market lending USDG with lenders and a borrower, and a rate oracle listing it.
abstract contract Setup is Test {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant YEAR = 365 days;
    uint256 internal constant APR5 = uint256(5e16) / 365 days;

    MockToken usdg;
    MockToken coll;
    MockMorpho morpho;
    MockIrm irm;
    MockMorphoOracle mOracle;
    MarketParams mp;
    bytes32 mid;
    RateOracle oracle;

    address owner = makeAddr("owner");
    address guardian = makeAddr("guardian");
    address lender = makeAddr("lender");
    address borrower = makeAddr("borrower");

    function _setupMorpho() internal {
        vm.warp(1_800_000_000);
        usdg = new MockToken("USDG", 6);
        coll = new MockToken("COLL", 18);
        morpho = new MockMorpho();
        irm = new MockIrm();
        mOracle = new MockMorphoOracle();
        morpho.enableIrm(address(irm));
        irm.setRate(APR5);
        mp = MarketParams(address(usdg), address(coll), address(mOracle), address(irm), 0.915e18);
        mid = morpho.createMarket(mp);
        _lend(lender, 10_000_000e6);
        _borrow(borrower, 9_000_000e6);
    }

    function _lend(address who, uint256 amount) internal {
        usdg.mint(who, amount);
        vm.startPrank(who);
        usdg.approve(address(morpho), amount);
        morpho.supply(mp, amount, 0, who, "");
        vm.stopPrank();
    }

    function _borrow(address who, uint256 amount) internal {
        morpho.borrow(mp, amount, who, who);
    }

    function _setupOracle() internal {
        oracle = new RateOracle(owner, guardian, IMorpho(address(morpho)), address(usdg));
        vm.prank(owner);
        oracle.list(mid);
    }
}
