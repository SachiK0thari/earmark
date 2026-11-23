// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Earmark} from "../src/Earmark.sol";
import {IEarmark} from "../src/interfaces/IEarmark.sol";
import {RevertingToken} from "./mocks/RevertingToken.sol";
import {DelegatingProxy} from "./mocks/DelegatingProxy.sol";
import {Base} from "./Base.t.sol";

contract ConstructorAndBalanceTest is Base {
    function test_constructor_revertsWithoutCode() public {
        vm.expectRevert(IEarmark.TokenHasNoCode.selector);
        new Earmark(IERC20(makeAddr("eoa")));
    }

    function test_constructor_setsTokenAndDomain() public view {
        assertEq(address(earmark.token()), address(token));
        bytes32 expected = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("Earmark"),
                keccak256("1"),
                block.chainid,
                address(earmark)
            )
        );
        assertEq(earmark.DOMAIN_SEPARATOR(), expected);
    }

    function test_deposit() public {
        token.mint(owner, 5e6);
        vm.startPrank(owner);
        token.approve(address(earmark), 5e6);
        vm.expectEmit(address(earmark));
        emit IEarmark.Deposited(owner, owner, 5e6);
        earmark.deposit(5e6);
        vm.stopPrank();
        assertEq(earmark.freeBalance(owner), 5e6);
        assertEq(token.balanceOf(address(earmark)), 5e6);
    }

    function test_deposit_revertsOnZero() public {
        vm.expectRevert(IEarmark.ZeroAmount.selector);
        earmark.deposit(0);
    }

    function _authSig(uint256 key, address from, uint256 value, uint256 vb, bytes32 n)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 sh = keccak256(
            abi.encode(token.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), from, address(earmark), value, 0, vb, n)
        );
        return vm.sign(key, keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), sh)));
    }

    function test_depositWithAuthorization_creditsSignerNotRelayer() public {
        token.mint(owner, 4e6);
        uint256 vb = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _authSig(ownerKey, owner, 4e6, vb, bytes32("n1"));
        vm.expectEmit(address(earmark));
        emit IEarmark.Deposited(owner, relayer, 4e6);
        vm.prank(relayer);
        earmark.depositWithAuthorization(owner, 4e6, 0, vb, bytes32("n1"), v, r, s);
        assertEq(earmark.freeBalance(owner), 4e6);
        assertEq(earmark.freeBalance(relayer), 0);
    }

    function test_depositWithAuthorization_badSignatureBubbles() public {
        token.mint(owner, 4e6);
        uint256 vb = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _authSig(agentKey, owner, 4e6, vb, bytes32("n1"));
        vm.expectRevert("FiatTokenV2: invalid signature");
        earmark.depositWithAuthorization(owner, 4e6, 0, vb, bytes32("n1"), v, r, s);
    }

    function test_depositWithAuthorization_reverts() public {
        vm.expectRevert(IEarmark.ZeroAddress.selector);
        earmark.depositWithAuthorization(address(0), 1, 0, 1, 0, 0, 0, 0);
        vm.expectRevert(IEarmark.ZeroAmount.selector);
        earmark.depositWithAuthorization(owner, 0, 0, 1, 0, 0, 0, 0);
    }

    function test_depositWithAuthorization_nothingReceived() public {
        token.mint(owner, 4e6);
        token.setMode(RevertingToken.Mode.NoopReceive);
        uint256 vb = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _authSig(ownerKey, owner, 4e6, vb, bytes32("n1"));
        vm.expectRevert(IEarmark.DepositFailed.selector);
        earmark.depositWithAuthorization(owner, 4e6, 0, vb, bytes32("n1"), v, r, s);
    }

    function test_withdraw() public {
        _fund(owner, 5e6);
        address to = makeAddr("to");
        vm.expectEmit(address(earmark));
        emit IEarmark.Withdrawn(owner, to, 2e6);
        vm.prank(owner);
        earmark.withdraw(2e6, to);
        assertEq(token.balanceOf(to), 2e6);
        assertEq(earmark.freeBalance(owner), 3e6);
    }

    function test_withdraw_reverts() public {
        _fund(owner, 5e6);
        vm.startPrank(owner);
        vm.expectRevert(IEarmark.ZeroAddress.selector);
        earmark.withdraw(1, address(0));
        vm.expectRevert(IEarmark.ZeroAmount.selector);
        earmark.withdraw(0, owner);
        vm.expectRevert(abi.encodeWithSelector(IEarmark.InsufficientFreeBalance.selector, 5e6, 6e6));
        earmark.withdraw(6e6, owner);
        vm.stopPrank();
    }

    function test_withdraw_cannotTouchEnvelopeMoney() public {
        _fundAndOpen();
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(IEarmark.InsufficientFreeBalance.selector, 0, 1));
        earmark.withdraw(1, owner);
    }
}

contract EnvelopeTest is Base {
    function test_open_storesTermsAndMovesBudget() public {
        _fund(owner, 15e6);
        IEarmark.Scope[] memory s = new IEarmark.Scope[](2);
        s[0] = IEarmark.Scope(payee, 0);
        s[1] = IEarmark.Scope(makeAddr("p2"), RES);
        uint64 exp = uint64(block.timestamp + 2 days);

        vm.expectEmit(address(earmark));
        emit IEarmark.EnvelopeOpened(1, owner, agent, TASK, 10e6, 3e6, 5e6, exp, "ipfs://t");
        vm.prank(owner);
        uint256 id = earmark.openEnvelope(agent, TASK, 10e6, 3e6, 5e6, exp, s, "ipfs://t");

        assertEq(id, 1);
        assertEq(earmark.freeBalance(owner), 5e6);
        IEarmark.Envelope memory e = earmark.getEnvelope(id);
        assertEq(e.owner, owner);
        assertEq(e.agent, agent);
        assertEq(e.taskHash, TASK);
        assertEq(e.budget, 10e6);
        assertEq(e.spent, 0);
        assertEq(e.maxPerPayment, 3e6);
        assertEq(e.approvalThreshold, 5e6);
        assertEq(e.openedAt, block.timestamp);
        assertEq(e.expiresAt, exp);
        assertEq(uint8(e.status), uint8(IEarmark.EnvelopeStatus.Open));
        assertTrue(earmark.inScope(id, earmark.scopeKey(payee, 0)));
        assertTrue(earmark.inScope(id, earmark.scopeKey(makeAddr("p2"), RES)));
        assertEq(earmark.remaining(id), 10e6);
        assertEq(earmark.envelopeIdsOf(owner).length, 1);
    }

    function test_open_hugeThresholdSaturates() public {
        _fund(owner, BUDGET);
        vm.expectEmit(address(earmark));
        emit IEarmark.EnvelopeOpened(
            1,
            owner,
            agent,
            TASK,
            BUDGET,
            MAX_PER,
            type(uint128).max,
            uint64(block.timestamp + 1 days),
            "ipfs://task"
        );
        uint256 id = _open(BUDGET, MAX_PER, type(uint256).max);
        assertEq(earmark.getEnvelope(id).approvalThreshold, type(uint128).max, "event and storage agree");
    }

    function test_open_validation() public {
        _fund(owner, BUDGET);
        IEarmark.Scope[] memory s = _scopes(payee, 0);
        uint64 exp = uint64(block.timestamp + 1 days);
        vm.startPrank(owner);

        vm.expectRevert(IEarmark.InvalidAgent.selector);
        earmark.openEnvelope(address(0), TASK, 1e6, 1e6, 0, exp, s, "");
        vm.expectRevert(IEarmark.InvalidAgent.selector);
        earmark.openEnvelope(owner, TASK, 1e6, 1e6, 0, exp, s, "");
        vm.expectRevert(IEarmark.InvalidBudget.selector);
        earmark.openEnvelope(agent, TASK, 0, 1e6, 0, exp, s, "");
        vm.expectRevert(IEarmark.InvalidBudget.selector);
        earmark.openEnvelope(agent, TASK, uint256(type(uint96).max) + 1, 1e6, 0, exp, s, "");
        vm.expectRevert(abi.encodeWithSelector(IEarmark.InsufficientFreeBalance.selector, BUDGET, BUDGET + 1));
        earmark.openEnvelope(agent, TASK, BUDGET + 1, 1e6, 0, exp, s, "");
        vm.expectRevert(IEarmark.InvalidMaxPerPayment.selector);
        earmark.openEnvelope(agent, TASK, 1e6, 0, 0, exp, s, "");
        vm.expectRevert(IEarmark.InvalidMaxPerPayment.selector);
        earmark.openEnvelope(agent, TASK, 1e6, 1e6 + 1, 0, exp, s, "");
        vm.expectRevert(IEarmark.InvalidExpiry.selector);
        earmark.openEnvelope(agent, TASK, 1e6, 1e6, 0, uint64(block.timestamp), s, "");
        vm.expectRevert(IEarmark.InvalidExpiry.selector);
        earmark.openEnvelope(agent, TASK, 1e6, 1e6, 0, uint64(block.timestamp + 30 days + 1), s, "");
        vm.expectRevert(IEarmark.TooManyScopes.selector);
        earmark.openEnvelope(agent, TASK, 1e6, 1e6, 0, exp, new IEarmark.Scope[](33), "");
        vm.expectRevert(IEarmark.ZeroAddress.selector);
        earmark.openEnvelope(agent, TASK, 1e6, 1e6, 0, exp, new IEarmark.Scope[](1), "");

        // boundaries that are allowed
        earmark.openEnvelope(agent, TASK, 1e6, 1e6, 0, uint64(block.timestamp + 30 days), s, "");
        vm.stopPrank();
    }

    function test_topUp_addsBudgetAndKeepsSpent() public {
        uint256 id = _fundAndOpen();
        _settle(_intent(id, 2e6));
        _fund(owner, 5e6);
        vm.expectEmit(address(earmark));
        emit IEarmark.EnvelopeToppedUp(id, owner, 5e6, 15e6);
        vm.prank(owner);
        earmark.topUp(id, 5e6);
        IEarmark.Envelope memory e = earmark.getEnvelope(id);
        assertEq(e.budget, 15e6);
        assertEq(e.spent, 2e6, "topUp must not reset spent");
        assertEq(earmark.remaining(id), 13e6);
        assertEq(earmark.freeBalance(owner), 0);
    }

    function test_topUp_reverts() public {
        uint256 id = _fundAndOpen();
        vm.expectRevert(IEarmark.NotEnvelopeOwner.selector);
        earmark.topUp(id, 1);
        vm.startPrank(owner);
        vm.expectRevert(IEarmark.ZeroAmount.selector);
        earmark.topUp(id, 0);
        vm.expectRevert(abi.encodeWithSelector(IEarmark.InsufficientFreeBalance.selector, 0, 1));
        earmark.topUp(id, 1);
        vm.stopPrank();

        // uint96 ceiling
        token.mint(owner, type(uint96).max);
        vm.startPrank(owner);
        token.approve(address(earmark), type(uint96).max);
        earmark.deposit(type(uint96).max);
        vm.expectRevert(IEarmark.InvalidBudget.selector);
        earmark.topUp(id, type(uint96).max);
        earmark.closeEnvelope(id);
        vm.expectRevert(IEarmark.EnvelopeNotOpen.selector);
        earmark.topUp(id, 1);
        vm.stopPrank();
    }

    function test_setScope_addAndRemove() public {
        uint256 id = _fundAndOpen();
        address p2 = makeAddr("p2");
        vm.expectEmit(address(earmark));
        emit IEarmark.ScopeSet(id, p2, RES, true);
        vm.prank(owner);
        earmark.setScope(id, IEarmark.Scope(p2, RES), true);
        assertTrue(earmark.inScope(id, earmark.scopeKey(p2, RES)));

        vm.prank(owner);
        earmark.setScope(id, IEarmark.Scope(payee, 0), false);
        (IEarmark.IntentStatus st, IEarmark.Reason why) = _settle(_intent(id, 1e6));
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Refused));
        assertEq(uint8(why), uint8(IEarmark.Reason.NotInScope));
    }

    function test_expiredEnvelope_noTopUpOrScopeEdits() public {
        uint256 id = _fundAndOpen();
        _fund(owner, 1e6);
        assertEq(earmark.remaining(id), BUDGET);
        vm.warp(earmark.getEnvelope(id).expiresAt);
        assertEq(earmark.remaining(id), 0, "nothing spendable after expiry");
        vm.startPrank(owner);
        vm.expectRevert(IEarmark.EnvelopeExpired.selector);
        earmark.topUp(id, 1e6);
        vm.expectRevert(IEarmark.EnvelopeExpired.selector);
        earmark.setScope(id, IEarmark.Scope(payee, RES), true);
        earmark.closeEnvelope(id); // still closable, refunding everything
        vm.stopPrank();
        assertEq(earmark.freeBalance(owner), BUDGET + 1e6);
    }

    function test_setScope_onlyOwner() public {
        uint256 id = _fundAndOpen();
        vm.prank(agent);
        vm.expectRevert(IEarmark.NotEnvelopeOwner.selector);
        earmark.setScope(id, IEarmark.Scope(agent, 0), true);
    }

    function test_close_byOwnerRefundsUnspent() public {
        uint256 id = _fundAndOpen();
        _settle(_intent(id, 3e6));
        vm.expectEmit(address(earmark));
        emit IEarmark.EnvelopeClosed(id, 3e6, 7e6, owner);
        vm.prank(owner);
        earmark.closeEnvelope(id);
        assertEq(earmark.freeBalance(owner), 7e6);
        assertEq(earmark.remaining(id), 0);
        assertEq(uint8(earmark.getEnvelope(id).status), uint8(IEarmark.EnvelopeStatus.Closed));
    }

    function test_close_byAgentAnytime() public {
        uint256 id = _fundAndOpen();
        vm.prank(agent);
        earmark.closeEnvelope(id);
        assertEq(earmark.freeBalance(owner), BUDGET);
    }

    function test_close_byStrangerOnlyAfterExpiry() public {
        uint256 id = _fundAndOpen();
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(IEarmark.NotAuthorizedToClose.selector);
        earmark.closeEnvelope(id);

        vm.warp(earmark.getEnvelope(id).expiresAt);
        vm.prank(stranger);
        earmark.closeEnvelope(id);
        assertEq(earmark.freeBalance(owner), BUDGET);
    }

    function test_close_twiceReverts() public {
        uint256 id = _fundAndOpen();
        vm.startPrank(owner);
        earmark.closeEnvelope(id);
        vm.expectRevert(IEarmark.EnvelopeNotOpen.selector);
        earmark.closeEnvelope(id);
        vm.stopPrank();
    }

    function test_close_nothingSettlesAfterwards() public {
        uint256 id = _fundAndOpen();
        vm.prank(owner);
        earmark.closeEnvelope(id);
        (IEarmark.IntentStatus st, IEarmark.Reason why) = _settle(_intent(id, 1e6));
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Refused));
        assertEq(uint8(why), uint8(IEarmark.Reason.EnvelopeNotOpen));
        assertEq(token.balanceOf(payee), 0);
    }

    function test_freezeAndUnfreeze() public {
        uint256 id = _fundAndOpen();
        vm.expectEmit(address(earmark));
        emit IEarmark.Frozen(owner);
        vm.prank(owner);
        earmark.freeze();
        (, IEarmark.Reason why) = _settle(_intent(id, 1e6));
        assertEq(uint8(why), uint8(IEarmark.Reason.OwnerFrozen));

        vm.expectEmit(address(earmark));
        emit IEarmark.Unfrozen(owner);
        vm.prank(owner);
        earmark.unfreeze();
        (IEarmark.IntentStatus st,) = _settle(_intent(id, 1e6));
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Paid));
    }
}

contract SettleTest is Base {
    uint256 id;

    function setUp() public override {
        super.setUp();
        id = _fundAndOpen();
    }

    function test_settle_pays() public {
        IEarmark.PaymentIntent memory i = _intent(id, 2e6);
        bytes32 digest = earmark.hashIntent(i);
        vm.expectEmit(address(earmark));
        emit IEarmark.PaymentExecuted(id, digest, payee, 2e6, RES, i.quoteHash);
        (IEarmark.IntentStatus st, IEarmark.Reason why) = _settle(i);

        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Paid));
        assertEq(uint8(why), uint8(IEarmark.Reason.None));
        assertEq(token.balanceOf(payee), 2e6);
        assertEq(earmark.getEnvelope(id).spent, 2e6);
        assertEq(uint8(earmark.intentStatus(digest)), uint8(IEarmark.IntentStatus.Paid));
        IEarmark.Receipt memory r = _lastReceipt(id);
        assertEq(r.payee, payee);
        assertEq(r.amount, 2e6);
        assertEq(r.resourceId, RES);
        assertEq(r.quoteHash, i.quoteHash);
        assertEq(r.timestamp, block.timestamp);
        assertEq(r.blockNumber, block.number);
        assertEq(uint8(r.status), uint8(IEarmark.IntentStatus.Paid));
    }

    function test_settle_resourceSpecificScope() public {
        address shop = makeAddr("shop");
        vm.prank(owner);
        earmark.setScope(id, IEarmark.Scope(shop, RES), true);
        IEarmark.PaymentIntent memory ok = _intent(id, 1e6);
        ok.payee = shop;
        (IEarmark.IntentStatus st,) = _settle(ok);
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Paid));

        IEarmark.PaymentIntent memory bad = _intent(id, 1e6);
        bad.payee = shop;
        bad.resourceId = keccak256("https://shop/other");
        (, IEarmark.Reason why) = _settle(bad);
        assertEq(uint8(why), uint8(IEarmark.Reason.NotInScope));
    }

    /// Each refusal stores a receipt, consumes the intent, and moves no tokens.
    function _expectRefused(IEarmark.PaymentIntent memory i, IEarmark.Reason expected) internal {
        uint256 bal = token.balanceOf(address(earmark));
        uint256 spent = earmark.getEnvelope(i.envelopeId).spent;
        uint256 n = earmark.receiptCount(i.envelopeId);
        bytes32 digest = earmark.hashIntent(i);
        vm.expectEmit(address(earmark));
        emit IEarmark.PaymentRefused(i.envelopeId, digest, i.payee, i.amount, expected);
        (IEarmark.IntentStatus st, IEarmark.Reason why) = _settle(i);
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Refused), "status");
        assertEq(uint8(why), uint8(expected), "reason");
        assertEq(uint8(earmark.intentStatus(digest)), uint8(IEarmark.IntentStatus.Refused));
        assertEq(token.balanceOf(address(earmark)), bal, "no tokens moved");
        assertEq(token.balanceOf(payee), 0, "payee unpaid");
        assertEq(earmark.getEnvelope(i.envelopeId).spent, spent, "spent unchanged");
        assertEq(earmark.receiptCount(i.envelopeId), n + 1, "receipt stored");
        IEarmark.Receipt memory r = _lastReceipt(i.envelopeId);
        assertEq(uint8(r.status), uint8(IEarmark.IntentStatus.Refused));
        assertEq(uint8(r.reason), uint8(expected));
    }

    function test_reason_envelopeNotOpen() public {
        IEarmark.PaymentIntent memory i = _intent(id, 1e6);
        vm.prank(owner);
        earmark.closeEnvelope(id);
        _expectRefused(i, IEarmark.Reason.EnvelopeNotOpen);
    }

    function test_reason_ownerFrozen() public {
        vm.prank(owner);
        earmark.freeze();
        _expectRefused(_intent(id, 1e6), IEarmark.Reason.OwnerFrozen);
    }

    function test_reason_envelopeExpired() public {
        vm.warp(earmark.getEnvelope(id).expiresAt);
        _expectRefused(_intent(id, 1e6), IEarmark.Reason.EnvelopeExpired);
    }

    /// Relaying a time-gated intent early reverts without consuming it, so it still pays later.
    function test_notYetValid_revertsAndIsNotConsumed() public {
        IEarmark.PaymentIntent memory i = _intent(id, 1e6);
        i.validAfter = uint64(block.timestamp + 1 hours);
        i.validBefore = uint64(block.timestamp + 2 hours);
        bytes memory sig = _sign(i, agentKey);
        vm.prank(makeAddr("griefer"));
        vm.expectRevert(IEarmark.IntentNotYetValid.selector);
        earmark.settle(i, sig);
        assertEq(uint8(earmark.intentStatus(earmark.hashIntent(i))), uint8(IEarmark.IntentStatus.None));
        assertEq(earmark.receiptCount(id), 0);

        vm.warp(i.validAfter);
        (IEarmark.IntentStatus st,) = earmark.settle(i, sig);
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Paid));
    }

    function test_reason_intentExpired() public {
        IEarmark.PaymentIntent memory i = _intent(id, 1e6);
        vm.warp(i.validBefore);
        _expectRefused(i, IEarmark.Reason.IntentExpired);
    }

    function test_reason_zeroAmount() public {
        _expectRefused(_intent(id, 0), IEarmark.Reason.ZeroAmount);
    }

    function test_reason_notInScope() public {
        IEarmark.PaymentIntent memory i = _intent(id, 1e6);
        i.payee = makeAddr("attacker");
        uint256 n = earmark.receiptCount(id);
        (, IEarmark.Reason why) = _settle(i);
        assertEq(uint8(why), uint8(IEarmark.Reason.NotInScope));
        assertEq(earmark.receiptCount(id), n + 1);
        assertEq(token.balanceOf(i.payee), 0);
    }

    function test_reason_exceedsPerPayment() public {
        _expectRefused(_intent(id, MAX_PER + 1), IEarmark.Reason.ExceedsPerPayment);
    }

    function test_reason_exceedsBudget() public {
        _settle(_intent(id, 3e6));
        _settle(_intent(id, 3e6));
        _settle(_intent(id, 3e6)); // spent 9e6 of 10e6
        IEarmark.PaymentIntent memory i = _intent(id, 2e6);
        uint256 paid = token.balanceOf(payee);
        (, IEarmark.Reason why) = _settle(i);
        assertEq(uint8(why), uint8(IEarmark.Reason.ExceedsBudget));
        assertEq(token.balanceOf(payee), paid);
        assertEq(earmark.getEnvelope(id).spent, 9e6);
    }

    function test_reason_transferFailed_revertString() public {
        token.setMode(RevertingToken.Mode.RevertString);
        _expectRefused(_intent(id, 1e6), IEarmark.Reason.TransferFailed);
    }

    function test_reason_transferFailed_returnFalse() public {
        token.setMode(RevertingToken.Mode.ReturnFalse);
        _expectRefused(_intent(id, 1e6), IEarmark.Reason.TransferFailed);
    }

    function test_reason_transferFailed_revertNoData() public {
        token.setMode(RevertingToken.Mode.RevertNoData);
        _expectRefused(_intent(id, 1e6), IEarmark.Reason.TransferFailed);
    }

    function test_settle_tooLittleGasRevertsUnconsumed() public {
        IEarmark.PaymentIntent memory i = _intent(id, 1e6);
        bytes memory sig = _sign(i, agentKey);
        bool sawGuard;
        for (uint256 g = 150_000; g <= 400_000 && !sawGuard; g += 1_000) {
            try earmark.settle{gas: g}(i, sig) {
                break; // enough gas: it paid
            } catch (bytes memory err) {
                sawGuard = bytes4(err) == IEarmark.InsufficientGas.selector;
            }
            assertEq(uint8(earmark.intentStatus(earmark.hashIntent(i))), uint8(IEarmark.IntentStatus.None));
        }
        assertTrue(sawGuard, "InsufficientGas path reached before the first successful gas limit");
    }

    /// A token that genuinely cannot transfer within the stipend is a real TransferFailed, whatever gas
    /// the relayer sends.
    function test_reason_transferFailed_gasHogToken() public {
        token.setMode(RevertingToken.Mode.GasHog);
        _expectRefused(_intent(id, 1e6), IEarmark.Reason.TransferFailed);
    }

    /// Regression (review finding): through a delegating proxy like tUSD8's, no relayer gas limit can turn
    /// a valid payment into TransferFailed. Every outcome is either a revert (intent kept) or Paid.
    function test_proxiedToken_gasSweepNeverBurnsIntent() public {
        RevertingToken impl = new RevertingToken();
        RevertingToken proxied = RevertingToken(address(new DelegatingProxy(address(impl))));
        Earmark em = new Earmark(IERC20(address(proxied)));
        proxied.mint(owner, BUDGET);
        vm.startPrank(owner);
        proxied.approve(address(em), BUDGET);
        em.deposit(BUDGET);
        uint256 eid = em.openEnvelope(
            agent, TASK, BUDGET, MAX_PER, 0, uint64(block.timestamp + 1 days), _scopes(payee, 0), ""
        );
        vm.stopPrank();

        IEarmark.PaymentIntent memory i = _intent(eid, 1e6);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, em.hashIntent(i));
        bytes memory sig = abi.encodePacked(r, s, v);
        uint256 paidRuns;
        for (uint256 g = 40_000; g <= 400_000; g += 2_000) {
            uint256 snap = vm.snapshot();
            try em.settle{gas: g}(i, sig) returns (IEarmark.IntentStatus st, IEarmark.Reason why) {
                assertEq(uint8(st), uint8(IEarmark.IntentStatus.Paid), "never refused for gas");
                assertEq(uint8(why), uint8(IEarmark.Reason.None));
                ++paidRuns;
            } catch {}
            vm.revertTo(snap);
        }
        assertGt(paidRuns, 0);
    }

    function test_receipt_amountSaturates() public {
        IEarmark.PaymentIntent memory i = _intent(id, type(uint256).max);
        _settle(i);
        assertEq(_lastReceipt(id).amount, type(uint96).max);
    }

    // ------------------------------------------------------------ signatures

    function test_sig_wrongSigner() public {
        IEarmark.PaymentIntent memory i = _intent(id, 1e6);
        bytes memory sig = _sign(i, ownerKey);
        vm.expectRevert(IEarmark.BadSignature.selector);
        earmark.settle(i, sig);
        assertEq(earmark.receiptCount(id), 0, "unauthenticated callers write no receipts");
    }

    function test_sig_replayAfterPay() public {
        IEarmark.PaymentIntent memory i = _intent(id, 1e6);
        bytes memory sig = _sign(i, agentKey);
        earmark.settle(i, sig);
        vm.expectRevert(IEarmark.IntentAlreadyUsed.selector);
        earmark.settle(i, sig);
    }

    function test_sig_replayAfterRefusal() public {
        IEarmark.PaymentIntent memory i = _intent(id, MAX_PER + 1);
        bytes memory sig = _sign(i, agentKey);
        earmark.settle(i, sig);
        vm.expectRevert(IEarmark.IntentAlreadyUsed.selector);
        earmark.settle(i, sig);
    }

    function test_sig_sameIntentOtherEnvelope() public {
        _fund(owner, BUDGET);
        uint256 id2 = _open(BUDGET, MAX_PER, 0); // same agent
        IEarmark.PaymentIntent memory i = _intent(id, 1e6);
        bytes memory sig = _sign(i, agentKey);
        i.envelopeId = id2;
        vm.expectRevert(IEarmark.BadSignature.selector);
        earmark.settle(i, sig);
    }

    function test_sig_wrongChainId() public {
        IEarmark.PaymentIntent memory i = _intent(id, 1e6);
        bytes32 structHash = keccak256(
            abi.encode(
                earmark.PAYMENT_INTENT_TYPEHASH(),
                i.envelopeId,
                i.payee,
                i.amount,
                i.resourceId,
                i.quoteHash,
                i.nonce,
                i.validAfter,
                i.validBefore
            )
        );
        bytes32 otherDomain = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("Earmark"),
                keccak256("1"),
                uint256(440050),
                address(earmark)
            )
        );
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(agentKey, keccak256(abi.encodePacked("\x19\x01", otherDomain, structHash)));
        vm.expectRevert(IEarmark.BadSignature.selector);
        earmark.settle(i, abi.encodePacked(r, s, v));
    }

    function test_sig_tamperedField() public {
        IEarmark.PaymentIntent memory i = _intent(id, 1e6);
        bytes memory sig = _sign(i, agentKey);
        i.amount = 2e6;
        vm.expectRevert(IEarmark.BadSignature.selector);
        earmark.settle(i, sig);
        i.amount = 1e6;
        i.quoteHash = bytes32(0);
        vm.expectRevert(IEarmark.BadSignature.selector);
        earmark.settle(i, sig);
    }

    function test_sig_unknownEnvelope() public {
        IEarmark.PaymentIntent memory i = _intent(999, 1e6);
        bytes memory sig = _sign(i, agentKey);
        vm.expectRevert(IEarmark.BadSignature.selector);
        earmark.settle(i, sig);
    }

    function test_sig_malformed() public {
        IEarmark.PaymentIntent memory i = _intent(id, 1e6);
        vm.expectRevert(IEarmark.BadSignature.selector);
        earmark.settle(i, hex"010203");
        // high-s malleated signature
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, earmark.hashIntent(i));
        bytes32 highS =
            bytes32(0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141 - uint256(s));
        vm.expectRevert(IEarmark.BadSignature.selector);
        earmark.settle(i, abi.encodePacked(r, highS, v == 27 ? uint8(28) : uint8(27)));
    }

    // ------------------------------------------------------------ regressions

    function test_regression_twoEnvelopesCannotExceedSetAside() public {
        // Owner funds 10 and opens two envelopes for the same agent: the second cannot be funded
        // from money already set aside, so the agent's total reach is what was actually set aside.
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(IEarmark.InsufficientFreeBalance.selector, 0, 1e6));
        earmark.openEnvelope(
            agent, TASK, 1e6, 1e6, 0, uint64(block.timestamp + 1 days), _scopes(payee, 0), ""
        );

        for (uint256 k; k < 3; ++k) {
            _settle(_intent(id, 3e6));
        }
        (, IEarmark.Reason why) = _settle(_intent(id, 3e6));
        assertEq(uint8(why), uint8(IEarmark.Reason.ExceedsBudget));
        assertEq(token.balanceOf(payee), 9e6);
    }

    function test_regression_noDoubleSpendAtExpiryBoundary() public {
        _settle(_intent(id, 3e6));
        IEarmark.PaymentIntent memory late = _intent(id, 3e6);
        late.validBefore = type(uint64).max;
        vm.warp(earmark.getEnvelope(id).expiresAt);
        bytes memory sig = _sign(late, agentKey);
        // At expiresAt: payments are refused and anyone may close, never both pay and refund.
        vm.prank(makeAddr("stranger"));
        earmark.closeEnvelope(id);
        assertEq(earmark.freeBalance(owner), 7e6);
        (, IEarmark.Reason why) = earmark.settle(late, sig);
        assertEq(uint8(why), uint8(IEarmark.Reason.EnvelopeNotOpen));
        assertEq(token.balanceOf(payee), 3e6);
        address[] memory owners = new address[](1);
        owners[0] = owner;
        _assertSolvent(owners);
    }
}

contract ApprovalQueueTest is Base {
    uint256 id;

    function setUp() public override {
        super.setUp();
        _fund(owner, BUDGET);
        id = _open(BUDGET, MAX_PER, 1e6); // amounts above 1 tUSD8 are queued
    }

    function _queue(uint256 amount) internal returns (IEarmark.PaymentIntent memory i, bytes32 digest) {
        i = _intent(id, amount);
        digest = earmark.hashIntent(i);
        vm.expectEmit(address(earmark));
        emit IEarmark.PaymentQueued(id, digest, payee, amount, RES, i.quoteHash);
        (IEarmark.IntentStatus st,) = _settle(i);
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Queued));
    }

    function test_queue_movesNothing() public {
        (, bytes32 digest) = _queue(2e6);
        assertEq(token.balanceOf(payee), 0);
        assertEq(earmark.getEnvelope(id).spent, 0);
        assertEq(uint8(earmark.intentStatus(digest)), uint8(IEarmark.IntentStatus.Queued));
        assertEq(uint8(_lastReceipt(id).status), uint8(IEarmark.IntentStatus.Queued));
        assertEq(earmark.queuedIntent(digest).amount, 2e6);
    }

    function test_atThreshold_paysDirectly() public {
        (IEarmark.IntentStatus st,) = _settle(_intent(id, 1e6));
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Paid));
    }

    function test_approve_paysAndUpdatesReceiptInPlace() public {
        (, bytes32 digest) = _queue(2e6);
        vm.roll(block.number + 5);
        vm.expectEmit(address(earmark));
        emit IEarmark.PaymentApproved(id, digest, owner);
        vm.prank(owner);
        (IEarmark.IntentStatus st,) = earmark.approve(digest);
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Paid));
        assertEq(token.balanceOf(payee), 2e6);
        assertEq(earmark.receiptCount(id), 1, "one receipt per intent");
        IEarmark.Receipt memory r = _lastReceipt(id);
        assertEq(uint8(r.status), uint8(IEarmark.IntentStatus.Paid));
        assertEq(r.blockNumber, block.number, "stamped with the approval block");
        assertEq(earmark.queuedIntent(digest).amount, 0);
    }

    function test_approve_ignoresIntentWindow() public {
        (IEarmark.PaymentIntent memory i, bytes32 digest) = _queue(2e6);
        vm.warp(i.validBefore + 1 hours);
        vm.prank(owner);
        (IEarmark.IntentStatus st,) = earmark.approve(digest);
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Paid));
    }

    function test_reject() public {
        (, bytes32 digest) = _queue(2e6);
        vm.expectEmit(address(earmark));
        emit IEarmark.PaymentRejected(id, digest, owner);
        vm.prank(owner);
        earmark.reject(digest);
        assertEq(uint8(earmark.intentStatus(digest)), uint8(IEarmark.IntentStatus.Rejected));
        IEarmark.Receipt memory r = _lastReceipt(id);
        assertEq(uint8(r.status), uint8(IEarmark.IntentStatus.Rejected));
        assertEq(uint8(r.reason), uint8(IEarmark.Reason.RejectedByOwner));
        assertEq(token.balanceOf(payee), 0);
    }

    function test_approveReject_onlyOwnerAndOnlyQueued() public {
        (, bytes32 digest) = _queue(2e6);
        vm.prank(agent);
        vm.expectRevert(IEarmark.NotEnvelopeOwner.selector);
        earmark.approve(digest);
        vm.prank(agent);
        vm.expectRevert(IEarmark.NotEnvelopeOwner.selector);
        earmark.reject(digest);

        vm.startPrank(owner);
        vm.expectRevert(IEarmark.NotQueued.selector);
        earmark.approve(bytes32("nope"));
        earmark.approve(digest);
        vm.expectRevert(IEarmark.NotQueued.selector);
        earmark.approve(digest);
        vm.expectRevert(IEarmark.NotQueued.selector);
        earmark.reject(digest);
        vm.stopPrank();
    }

    function test_approve_afterBudgetSpentElsewhere() public {
        (, bytes32 a) = _queue(3e6);
        (, bytes32 b) = _queue(3e6);
        (, bytes32 c) = _queue(3e6);
        (, bytes32 d) = _queue(3e6);
        vm.startPrank(owner);
        earmark.approve(a);
        earmark.approve(b);
        earmark.approve(c); // spent 9e6
        (IEarmark.IntentStatus st, IEarmark.Reason why) = earmark.approve(d);
        vm.stopPrank();
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Refused));
        assertEq(uint8(why), uint8(IEarmark.Reason.ExceedsBudget));
        assertEq(token.balanceOf(payee), 9e6);
        assertEq(uint8(_lastReceipt(id).reason), uint8(IEarmark.Reason.ExceedsBudget));
    }

    function test_approve_afterClose() public {
        (, bytes32 digest) = _queue(2e6);
        vm.startPrank(owner);
        earmark.closeEnvelope(id);
        (IEarmark.IntentStatus st, IEarmark.Reason why) = earmark.approve(digest);
        vm.stopPrank();
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Refused));
        assertEq(uint8(why), uint8(IEarmark.Reason.EnvelopeNotOpen));
        assertEq(token.balanceOf(payee), 0);
        assertEq(earmark.freeBalance(owner), BUDGET);
    }

    function test_approve_scopeRemovedMeanwhile() public {
        (, bytes32 digest) = _queue(2e6);
        vm.startPrank(owner);
        earmark.setScope(id, IEarmark.Scope(payee, 0), false);
        (, IEarmark.Reason why) = earmark.approve(digest);
        vm.stopPrank();
        assertEq(uint8(why), uint8(IEarmark.Reason.NotInScope));
    }

    function test_approve_transferFails() public {
        (, bytes32 digest) = _queue(2e6);
        token.setMode(RevertingToken.Mode.RevertString);
        vm.prank(owner);
        (IEarmark.IntentStatus st, IEarmark.Reason why) = earmark.approve(digest);
        assertEq(uint8(st), uint8(IEarmark.IntentStatus.Refused));
        assertEq(uint8(why), uint8(IEarmark.Reason.TransferFailed));
        assertEq(earmark.getEnvelope(id).spent, 0);
        assertEq(earmark.receiptCount(id), 1);
        assertEq(uint8(_lastReceipt(id).reason), uint8(IEarmark.Reason.TransferFailed));
    }
}

contract ViewsTest is Base {
    function test_getReceipts_paging() public {
        uint256 id = _fundAndOpen();
        for (uint256 k; k < 5; ++k) {
            _settle(_intent(id, 1e6));
        }
        assertEq(earmark.receiptCount(id), 5);
        assertEq(earmark.getReceipts(id, 0, 2).length, 2);
        assertEq(earmark.getReceipts(id, 3, 10).length, 2);
        assertEq(earmark.getReceipts(id, 5, 1).length, 0);
        assertEq(earmark.getReceipts(id, 99, 1).length, 0);
        // "the rest" with a huge limit must not overflow (review finding)
        assertEq(earmark.getReceipts(id, 1, type(uint256).max).length, 4);
    }

    function test_envelopeIdsOf() public {
        _fund(owner, 3e6);
        _open(1e6, 1e6, 0);
        _open(1e6, 1e6, 0);
        uint256[] memory ids = earmark.envelopeIdsOf(owner);
        assertEq(ids.length, 2);
        assertEq(ids[0], 1);
        assertEq(ids[1], 2);
        assertEq(earmark.envelopeIdsOf(agent).length, 0);
    }
}
