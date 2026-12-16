// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {RH} from "./Addresses.sol";
import {ImperionBurnPot} from "../src/token/ImperionBurnPot.sol";
import {ImperionSplitter} from "../src/token/ImperionSplitter.sol";
import {ILaunchFactory, ILaunchFeeEscrow} from "../src/token/ILaunch.sol";

/// @notice The burn pot (deployer's next nonce) and the splitter (the one after), wired to each other, from the bot
///         wallet (--sender), which is also the pot's setter. Env: PAYEE, DEV, FACTORY, OUT.
contract Token is Script {
    function run() external returns (ImperionBurnPot pot, ImperionSplitter splitter) {
        require(block.chainid == RH.CHAIN_ID, "not Robinhood Chain");
        address payee = vm.envAddress("PAYEE");
        address dev = vm.envAddress("DEV");
        ILaunchFactory factory = ILaunchFactory(vm.envAddress("FACTORY"));
        uint16 payeeBps = uint16(vm.envUint("PAYEE_BPS"));
        uint16 potBps = uint16(vm.envUint("POT_BPS"));
        string memory out = vm.envOr("OUT", string("broadcast/mainnet-token.env"));
        require(factory.poolManager() == RH.POOL_MANAGER, "not the launch factory on this chain");
        address bot = msg.sender;
        uint64 n = vm.getNonce(bot);
        address predicted = vm.computeCreateAddress(bot, n + 1);
        vm.startBroadcast(bot);
        pot = new ImperionBurnPot(bot, factory, predicted, dev);
        splitter = new ImperionSplitter(payable(payee), payable(address(pot)), ILaunchFeeEscrow(factory.feeEscrow()), payeeBps, potBps);
        vm.stopBroadcast();
        require(address(splitter) == predicted, "splitter address");
        require(pot.splitter() == address(splitter) && splitter.burnPot() == address(pot), "wiring");
        require(pot.setter() == bot && pot.expectedDeployer() == dev && splitter.payee() == payee, "wallets");
        require(splitter.payeeBps() == payeeBps && splitter.potBps() == potBps, "shares");
        vm.writeFile(out, string.concat("IMPERION_BURN_POT=", vm.toString(address(pot)), "\nIMPERION_SPLITTER=", vm.toString(address(splitter)), "\n"));
        console2.log("BURN_POT", address(pot));
        console2.log("SPLITTER", address(splitter));
    }
}

/// @notice After the launch: the bot wallet records the token in the pot. Every launch setting is checked on chain.
///         Env: POT, TOKEN.
contract SetToken is Script {
    function run() external {
        ImperionBurnPot pot = ImperionBurnPot(payable(vm.envAddress("POT")));
        address token = vm.envAddress("TOKEN");
        vm.startBroadcast(msg.sender);
        pot.setToken(token);
        vm.stopBroadcast();
        require(address(pot.token()) == token, "not set");
        console2.log("TOKEN_SET", token);
    }
}
