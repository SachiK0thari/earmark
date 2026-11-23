// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Earmark} from "../src/Earmark.sol";

/// Deploys Earmark against the token in TUSD8_ADDRESS.
/// Aevum: run through `make deploy-aevum` (encrypted keystore, legacy tx, records docs/deployments.json).
contract Deploy is Script {
    function run() external returns (Earmark earmark) {
        address token = vm.envAddress("TUSD8_ADDRESS");
        bool local = block.chainid == 31337 || block.chainid == 440050;
        if (!local) {
            require(block.chainid == 44005, "Deploy: unexpected chain");
            require(!_isAnvilAccount(msg.sender), "Deploy: refusing a well-known anvil key off local chains");
        }
        require(token.code.length > 0, "Deploy: token has no code on this chain");

        vm.startBroadcast();
        earmark = new Earmark(IERC20(token));
        vm.stopBroadcast();

        console2.log("Earmark deployed at", address(earmark));
        console2.log("token", token, "chain", block.chainid);
    }

    /// The first ten accounts of anvil's default mnemonic.
    function _isAnvilAccount(address a) internal pure returns (bool) {
        return a == 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
            || a == 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
            || a == 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
            || a == 0x90F79bf6EB2c4f870365E785982E1f101E93b906
            || a == 0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65
            || a == 0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc
            || a == 0x976EA74026E726554dB657fA54763abd0C3a0aa9
            || a == 0x14dC79964da2C08b23698B3D3cc7Ca32193d9955
            || a == 0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f
            || a == 0xa0Ee7A142d267C1f36714E4a8F75612F20a79720;
    }
}
