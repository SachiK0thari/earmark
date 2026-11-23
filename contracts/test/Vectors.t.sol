// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Earmark} from "../src/Earmark.sol";
import {IEarmark} from "../src/interfaces/IEarmark.sol";
import {RevertingToken} from "./mocks/RevertingToken.sol";

/// Fixed vectors shared with the SDK's Vitest suite: both sides must derive the same hashes.
/// Regenerate with `npx tsx packages/sdk/test/make-vectors.ts`.
contract VectorsTest is Test {
    string json;

    function setUp() public {
        json = vm.readFile("../packages/sdk/test/vectors.json");
    }

    function test_hashesMatchSdk() public view {
        assertEq(
            keccak256(bytes(vm.parseJsonString(json, ".canonicalQuote"))),
            vm.parseJsonBytes32(json, ".intent.quoteHash"),
            "quoteHash"
        );
        assertEq(
            keccak256(bytes(vm.parseJsonString(json, ".resource"))),
            vm.parseJsonBytes32(json, ".intent.resourceId"),
            "resourceId"
        );
        assertEq(
            keccak256(bytes(vm.parseJsonString(json, ".task"))),
            vm.parseJsonBytes32(json, ".taskHash"),
            "taskHash"
        );
    }

    function test_digestAndSignatureMatchSdk() public {
        vm.chainId(vm.parseJsonUint(json, ".chainId"));
        address at = vm.parseJsonAddress(json, ".earmark");
        deployCodeTo("Earmark.sol:Earmark", abi.encode(address(new RevertingToken())), at);

        bytes32 digest = Earmark(at)
            .hashIntent(
                IEarmark.PaymentIntent({
                    envelopeId: vm.parseJsonUint(json, ".intent.envelopeId"),
                    payee: vm.parseJsonAddress(json, ".intent.payee"),
                    amount: vm.parseJsonUint(json, ".intent.amount"),
                    resourceId: vm.parseJsonBytes32(json, ".intent.resourceId"),
                    quoteHash: vm.parseJsonBytes32(json, ".intent.quoteHash"),
                    nonce: vm.parseJsonBytes32(json, ".intent.nonce"),
                    validAfter: uint64(vm.parseJsonUint(json, ".intent.validAfter")),
                    validBefore: uint64(vm.parseJsonUint(json, ".intent.validBefore"))
                })
            );
        assertEq(digest, vm.parseJsonBytes32(json, ".digest"), "digest");
        assertEq(
            ECDSA.recover(digest, vm.parseJsonBytes(json, ".signature")),
            vm.parseJsonAddress(json, ".agent"),
            "signer"
        );
    }
}
