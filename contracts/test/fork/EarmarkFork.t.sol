// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Earmark} from "../../src/Earmark.sol";
import {IEarmark} from "../../src/interfaces/IEarmark.sol";

interface ITUSD8 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// Full Earmark cycle against the REAL tUSD8 on a fork of Aevum testnet (chain 44005). Spends nothing.
/// Run: forge test --match-path 'test/fork/*' --fork-url aevum
/// The receive-authorization signing follows qday-io/aevum-starter-kit contracts/test/Signing.sol
/// (MIT, PQA Labs).
contract EarmarkForkTest is Test {
    IERC20 constant TUSD8 = IERC20(0x456569838f1d43009A91ebA4263147Afd7233483);
    bytes32 constant RECEIVE_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    Earmark earmark;
    address owner;
    uint256 ownerKey;
    address agent;
    uint256 agentKey;
    address merchant = makeAddr("merchant");
    address relayer = makeAddr("relayer");

    function setUp() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        (owner, ownerKey) = makeAddrAndKey("owner");
        (agent, agentKey) = makeAddrAndKey("agent");
        earmark = new Earmark(TUSD8);
        deal(address(TUSD8), owner, 5e6);
    }

    function _intent(uint256 id, address payee, uint256 amount, bytes32 n)
        internal
        view
        returns (IEarmark.PaymentIntent memory i, bytes memory sig)
    {
        i = IEarmark.PaymentIntent(
            id, payee, amount, keccak256("res"), keccak256("quote"), n, 0, uint64(block.timestamp + 5 minutes)
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, earmark.hashIntent(i));
        sig = abi.encodePacked(r, s, v);
    }

    function test_fullCycleOnRealTusd8() public {
        // 1. Gasless deposit: the owner signs, the relayer submits.
        uint256 vb = block.timestamp + 1 hours;
        bytes32 sh =
            keccak256(abi.encode(RECEIVE_TYPEHASH, owner, address(earmark), 5e6, 0, vb, bytes32("dep")));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            ownerKey, keccak256(abi.encodePacked("\x19\x01", ITUSD8(address(TUSD8)).DOMAIN_SEPARATOR(), sh))
        );
        vm.prank(relayer);
        earmark.depositWithAuthorization(owner, 5e6, 0, vb, bytes32("dep"), v, r, s);
        assertEq(earmark.freeBalance(owner), 5e6);

        // 2. Open a 4 tUSD8 envelope scoped to the merchant.
        IEarmark.Scope[] memory scopes = new IEarmark.Scope[](1);
        scopes[0] = IEarmark.Scope(merchant, 0);
        vm.prank(owner);
        uint256 id = earmark.openEnvelope(
            agent, keccak256("task"), 4e6, 2e6, 0, uint64(block.timestamp + 1 days), scopes, "ipfs://task"
        );

        // 3. A paid purchase and an off-task refusal.
        (IEarmark.PaymentIntent memory ok, bytes memory okSig) = _intent(id, merchant, 1.5e6, "n1");
        vm.prank(relayer);
        (IEarmark.IntentStatus st,) = earmark.settle(ok, okSig);
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Paid));
        assertEq(TUSD8.balanceOf(merchant), 1.5e6);

        (IEarmark.PaymentIntent memory off, bytes memory offSig) =
            _intent(id, makeAddr("elsewhere"), 1e6, "n2");
        vm.prank(relayer);
        (, IEarmark.Reason why) = earmark.settle(off, offSig);
        assertEq(uint8(why), uint8(IEarmark.Reason.NotInScope));
        assertEq(earmark.receiptCount(id), 2);

        // 4. Close: the change returns, and the next payment is refused.
        vm.prank(agent);
        earmark.closeEnvelope(id);
        assertEq(earmark.freeBalance(owner), 3.5e6);
        (IEarmark.PaymentIntent memory late, bytes memory lateSig) = _intent(id, merchant, 1e6, "n3");
        (, why) = earmark.settle(late, lateSig);
        assertEq(uint8(why), uint8(IEarmark.Reason.EnvelopeNotOpen));

        // 5. Withdraw everything; the contract is empty again.
        vm.prank(owner);
        earmark.withdraw(3.5e6, owner);
        assertEq(TUSD8.balanceOf(owner), 3.5e6);
        assertEq(TUSD8.balanceOf(address(earmark)), 0);
    }

    function test_blacklistedPayeeIsRecordedAsTransferFailed() public {
        // Simulate an issuer freeze on the payee by making the real token revert for this transfer.
        deal(address(TUSD8), owner, 5e6);
        vm.startPrank(owner);
        TUSD8.approve(address(earmark), 5e6);
        earmark.deposit(5e6);
        IEarmark.Scope[] memory scopes = new IEarmark.Scope[](1);
        scopes[0] = IEarmark.Scope(merchant, 0);
        uint256 id = earmark.openEnvelope(agent, 0, 4e6, 2e6, 0, uint64(block.timestamp + 1 days), scopes, "");
        vm.stopPrank();

        (IEarmark.PaymentIntent memory i, bytes memory sig) = _intent(id, merchant, 1e6, "b1");
        vm.mockCallRevert(
            address(TUSD8),
            abi.encodeCall(IERC20.transfer, (merchant, 1e6)),
            abi.encodeWithSignature("Error(string)", "Blacklistable: account is blacklisted")
        );
        (IEarmark.IntentStatus st, IEarmark.Reason why) = earmark.settle(i, sig);
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Refused));
        assertEq(uint8(why), uint8(IEarmark.Reason.TransferFailed));
        assertEq(earmark.getEnvelope(id).spent, 0);
    }

    /// Regression (review finding): on the real tUSD8 proxy, no relayer gas limit turns a valid payment
    /// into TransferFailed. Each attempt either reverts (intent kept) or pays.
    function test_realTusd8_gasSweepNeverBurnsIntent() public {
        vm.startPrank(owner);
        TUSD8.approve(address(earmark), 5e6);
        earmark.deposit(5e6);
        IEarmark.Scope[] memory scopes = new IEarmark.Scope[](1);
        scopes[0] = IEarmark.Scope(merchant, 0);
        uint256 id = earmark.openEnvelope(agent, 0, 4e6, 2e6, 0, uint64(block.timestamp + 1 days), scopes, "");
        vm.stopPrank();

        (IEarmark.PaymentIntent memory i, bytes memory sig) = _intent(id, merchant, 1e6, "sweep");
        uint256 paidRuns;
        for (uint256 g = 40_000; g <= 400_000; g += 4_000) {
            uint256 snap = vm.snapshot();
            try earmark.settle{gas: g}(i, sig) returns (IEarmark.IntentStatus st, IEarmark.Reason) {
                assertEq(uint8(st), uint8(IEarmark.IntentStatus.Paid), "never refused for gas");
                ++paidRuns;
            } catch {}
            vm.revertTo(snap);
        }
        assertGt(paidRuns, 0);
    }
}
