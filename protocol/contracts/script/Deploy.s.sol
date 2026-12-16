// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RH} from "./Addresses.sol";
import {ImperionTimelock} from "../src/governance/ImperionTimelock.sol";
import {ImperionAuth} from "../src/governance/ImperionAuth.sol";
import {RateOracle} from "../src/RateOracle.sol";
import {MarginAssets} from "../src/MarginAssets.sol";
import {RatePools} from "../src/RatePools.sol";
import {ImperionSwaps} from "../src/ImperionSwaps.sol";
import {ImperionCaps} from "../src/ImperionCaps.sol";
import {ImperionLens} from "../src/ImperionLens.sol";
import {ImperionOrders} from "../src/ImperionOrders.sol";
import {ImperionVault} from "../src/ImperionVault.sol";
import {ImperionRateFeed} from "../src/ImperionRateFeed.sol";
import {IMorpho} from "../src/interfaces/IMorpho.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";

/// @notice Deploys every Imperion contract from the deployer wallet (--sender), configures them while the deployer still
///         owns them, and hands every one to the timelock (its admin accepts with AcceptOwnership). Nothing is left with
///         the deployer. Every listed market gets pools for 7, 30, 90 and 180 days on both sides, a rate feed for each,
///         and its own liquidity vault whose targets already cover those eight pools, so every term trades from the
///         first deposit with no timelock step. Env:
///           ADMIN     the timelock's admin (queues and executes rule changes after 48 hours)
///           GUARDIAN  the wallet that can halt at once
///           MARKETS   Morpho market ids to list, comma separated (default: the five largest USDG markets)
///           OUT       where the addresses are written (default broadcast/mainnet.env)
contract Deploy is Script {
    uint32[4] internal TERMS = [7 days, 30 days, 90 days, 180 days];
    /// @dev Each vault's starting weights per term, the same on the borrow and the supply side (basis points; 9,000 in
    ///      all with 1,000 idle). Longer terms need more liquidity for the same capacity, so they get more than an even
    ///      share; see DECISIONS.md. The timelock can change them with setTargets.
    uint16[4] internal WEIGHTS = [600, 1_300, 1_200, 1_400];
    uint16 internal constant IDLE = 1_000;

    struct Out {
        ImperionTimelock timelock;
        RateOracle oracle;
        MarginAssets margins;
        RatePools pools;
        ImperionSwaps swaps;
        ImperionCaps caps;
        ImperionLens lens;
        ImperionOrders orders;
        ImperionVault[] vaults;
    }

    function _markets() internal view returns (bytes32[] memory ids) {
        bytes32[] memory def = new bytes32[](5);
        (def[0], def[1], def[2], def[3], def[4]) = (RH.MKT_USDE, RH.MKT_SYRUP_USDG, RH.MKT_MGLO, RH.MKT_MGLO_2, RH.MKT_SPUSDG);
        ids = vm.envOr("MARKETS", ",", def);
    }

    function run() external returns (Out memory o) {
        require(block.chainid == RH.CHAIN_ID, "not Robinhood Chain");
        address admin = vm.envAddress("ADMIN");
        address guardian = vm.envAddress("GUARDIAN");
        string memory out = vm.envOr("OUT", string("broadcast/mainnet.env"));
        bytes32[] memory markets = _markets();
        address me = msg.sender;
        require(admin != me && guardian != me, "the deployer keeps no role");

        vm.startBroadcast(me);
        o.timelock = new ImperionTimelock(admin, 48 hours);
        o.oracle = new RateOracle(me, guardian, IMorpho(RH.MORPHO), RH.USDG);
        o.margins = new MarginAssets(me, guardian, RH.FEED_USDG_USD);
        o.pools = new RatePools(me, guardian, IERC20(RH.USDG), o.oracle);
        o.swaps = new ImperionSwaps(me, guardian, IERC20(RH.USDG), o.oracle, o.pools, o.margins);
        o.caps = new ImperionCaps(me, guardian, o.pools);
        o.lens = new ImperionLens(o.swaps);
        o.orders = new ImperionOrders(o.swaps);
        o.vaults = new ImperionVault[](markets.length);

        o.margins.list(RH.NVDA, RH.FEED_NVDA_247, 1 days, 3000, 5000);
        o.margins.list(RH.TSLA, RH.FEED_TSLA_247, 1 days, 3000, 5000);
        o.margins.list(RH.SPY, RH.FEED_SPY, 26 hours, 3000, 5000);
        o.pools.setDesks(address(o.swaps), address(o.caps));

        string memory feeds;
        string memory vaults;
        string[] memory names = _names(markets);
        for (uint256 i; i < markets.length; i++) {
            o.oracle.list(markets[i]);
            ImperionVault v = new ImperionVault(me, guardian, o.pools, string.concat("Imperion Liquidity, ", names[i], " market"), string.concat("iLIQ-", names[i]));
            o.vaults[i] = v;
            o.pools.setVault(address(v), true);
            bytes32[] memory vp = new bytes32[](TERMS.length * 2);
            uint16[] memory w = new uint16[](TERMS.length * 2);
            for (uint256 t; t < TERMS.length; t++) {
                for (uint8 side; side < 2; side++) {
                    bytes32 id = o.pools.createPool(markets[i], side, TERMS[t], 0.03e18, 0.2e18, 0.002e18);
                    ImperionRateFeed f = new ImperionRateFeed(o.pools, id, string.concat("Imperion expected rate, market ", vm.toString(markets[i]), side == 0 ? " borrow " : " supply ", vm.toString(TERMS[t] / 1 days), " days"));
                    feeds = string.concat(feeds, bytes(feeds).length == 0 ? "" : ",", vm.toString(address(f)));
                    vp[t * 2 + side] = id;
                    w[t * 2 + side] = WEIGHTS[t];
                }
            }
            // the vault covers all eight pools of its market from the start; liquidity is placed by rebalance
            v.setTargets(vp, w, IDLE);
            vaults = string.concat(vaults, i == 0 ? "" : ",", vm.toString(address(v)));
        }

        address[] memory owned = new address[](5 + markets.length);
        (owned[0], owned[1], owned[2], owned[3], owned[4]) = (address(o.oracle), address(o.margins), address(o.pools), address(o.swaps), address(o.caps));
        for (uint256 i; i < markets.length; i++) owned[5 + i] = address(o.vaults[i]);
        for (uint256 i; i < owned.length; i++) ImperionAuth(owned[i]).transferOwnership(address(o.timelock));
        vm.stopBroadcast();

        for (uint256 i; i < owned.length; i++) require(ImperionAuth(owned[i]).pendingOwner() == address(o.timelock), "handover");
        require(o.timelock.admin() == admin && o.timelock.delay() == 48 hours, "timelock");
        vm.writeFile(
            out,
            string.concat(
                "IMPERION_TIMELOCK=", vm.toString(address(o.timelock)), "\nIMPERION_RATES=", vm.toString(address(o.oracle)),
                "\nIMPERION_MARGIN=", vm.toString(address(o.margins)), "\nIMPERION_POOLS=", vm.toString(address(o.pools)),
                "\nIMPERION_SWAPS=", vm.toString(address(o.swaps)), "\nIMPERION_CAPS=", vm.toString(address(o.caps)),
                "\nIMPERION_LENS=", vm.toString(address(o.lens)), "\nIMPERION_ORDERS=", vm.toString(address(o.orders)),
                "\nIMPERION_VAULTS=", vaults, "\nIMPERION_FEEDS=", feeds, "\nIMPERION_START_BLOCK=",
                vm.toString(block.number), "\n"
            )
        );
        console2.log("TIMELOCK", address(o.timelock));
        console2.log("SWAPS", address(o.swaps));
        console2.log("POOLS", address(o.pools));
    }

    /// @dev A short name per market for its vault: the collateral's symbol, with a number after it when two markets
    ///      share one (or the market's place in the list when the symbol cannot be read).
    function _names(bytes32[] memory markets) internal view returns (string[] memory names) {
        names = new string[](markets.length);
        for (uint256 i; i < markets.length; i++) {
            string memory sym = vm.toString(i + 1);
            address c = IMorpho(RH.MORPHO).idToMarketParams(markets[i]).collateralToken;
            try IERC20Metadata(c).symbol() returns (string memory x) {
                if (bytes(x).length > 0 && bytes(x).length <= 16) sym = x;
            } catch {}
            uint256 seen;
            for (uint256 j; j < i; j++) if (keccak256(bytes(names[j])) == keccak256(bytes(sym)) || _startsWith(names[j], sym)) seen++;
            names[i] = seen == 0 ? sym : string.concat(sym, "-", vm.toString(seen + 1));
        }
    }

    function _startsWith(string memory a, string memory p) internal pure returns (bool) {
        bytes memory x = bytes(a);
        bytes memory y = bytes(p);
        if (x.length <= y.length + 1 || x[y.length] != "-") return false;
        for (uint256 k; k < y.length; k++) if (x[k] != y[k]) return false;
        return true;
    }
}

/// @notice The timelock's admin takes ownership of every contract handed to it, every market's vault included. Env:
///         the deploy's address file (IMPERION_TIMELOCK, IMPERION_RATES, ..., IMPERION_VAULTS comma separated).
contract AcceptOwnership is Script {
    function run() external {
        ImperionTimelock tl = ImperionTimelock(payable(vm.envAddress("IMPERION_TIMELOCK")));
        address[] memory vaults = vm.envAddress("IMPERION_VAULTS", ",");
        address[] memory owned = new address[](5 + vaults.length);
        owned[0] = vm.envAddress("IMPERION_RATES");
        owned[1] = vm.envAddress("IMPERION_MARGIN");
        owned[2] = vm.envAddress("IMPERION_POOLS");
        owned[3] = vm.envAddress("IMPERION_SWAPS");
        owned[4] = vm.envAddress("IMPERION_CAPS");
        for (uint256 i; i < vaults.length; i++) owned[5 + i] = vaults[i];
        vm.startBroadcast(msg.sender);
        tl.acceptOwnershipOf(owned);
        vm.stopBroadcast();
        for (uint256 i; i < owned.length; i++) require(ImperionAuth(owned[i]).owner() == address(tl), "not owned");
        console2.log("OWNED_BY_TIMELOCK", address(tl));
    }
}
