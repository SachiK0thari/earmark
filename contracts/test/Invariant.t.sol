// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Earmark} from "../src/Earmark.sol";
import {IEarmark} from "../src/interfaces/IEarmark.sol";
import {RevertingToken} from "./mocks/RevertingToken.sol";

/// Drives random sequences of every state-changing call.
contract Handler is Test {
    Earmark public earmark;
    RevertingToken public token;

    address[3] public owners;
    uint256[3] internal agentKeys;
    address[2] public payees;
    bytes32 constant RES = keccak256("res");

    bytes32[] public queuedDigests;
    uint256 public nonce;

    constructor(Earmark e, RevertingToken t) {
        earmark = e;
        token = t;
        for (uint256 k; k < 3; ++k) {
            owners[k] = makeAddr(string(abi.encode("owner", k)));
            agentKeys[k] = uint256(keccak256(abi.encode("agent", k)));
        }
        payees[0] = makeAddr("payeeA");
        payees[1] = makeAddr("payeeB"); // never in scope
    }

    function ownerList() external view returns (address[] memory list) {
        list = new address[](3);
        for (uint256 k; k < 3; ++k) {
            list[k] = owners[k];
        }
    }

    function deposit(uint256 who, uint256 amount) external {
        address o = owners[who % 3];
        amount = bound(amount, 1, 50e6);
        token.mint(o, amount);
        vm.startPrank(o);
        token.approve(address(earmark), amount);
        earmark.deposit(amount);
        vm.stopPrank();
    }

    function withdraw(uint256 who, uint256 amount) external {
        address o = owners[who % 3];
        uint256 free = earmark.freeBalance(o);
        if (free == 0) return;
        vm.prank(o);
        earmark.withdraw(bound(amount, 1, free), o);
    }

    function open(uint256 who, uint256 budget, uint256 maxPer, uint256 threshold, uint256 dur) external {
        uint256 k = who % 3;
        address o = owners[k];
        uint256 free = earmark.freeBalance(o);
        if (free == 0) return;
        budget = bound(budget, 1, free);
        maxPer = bound(maxPer, 1, budget);
        threshold = bound(threshold, 0, budget);
        dur = bound(dur, 1, 30 days);
        IEarmark.Scope[] memory s = new IEarmark.Scope[](1);
        s[0] = IEarmark.Scope(payees[0], 0);
        vm.prank(o);
        earmark.openEnvelope(
            vm.addr(agentKeys[k]), bytes32(0), budget, maxPer, threshold, uint64(block.timestamp + dur), s, ""
        );
    }

    function topUp(uint256 idSeed, uint256 amount) external {
        uint256 n = earmark.envelopeCount();
        if (n == 0) return;
        uint256 id = bound(idSeed, 1, n);
        IEarmark.Envelope memory e = earmark.getEnvelope(id);
        uint256 free = earmark.freeBalance(e.owner);
        if (e.status != IEarmark.EnvelopeStatus.Open || free == 0 || block.timestamp >= e.expiresAt) return;
        vm.prank(e.owner);
        earmark.topUp(id, bound(amount, 1, free));
    }

    function settle(uint256 idSeed, uint256 amount, bool offScope) external {
        uint256 n = earmark.envelopeCount();
        if (n == 0) return;
        uint256 id = bound(idSeed, 1, n);
        IEarmark.Envelope memory e = earmark.getEnvelope(id);
        uint256 key;
        for (uint256 k; k < 3; ++k) {
            if (owners[k] == e.owner) key = agentKeys[k];
        }
        IEarmark.PaymentIntent memory i = IEarmark.PaymentIntent({
            envelopeId: id,
            payee: payees[offScope ? 1 : 0],
            amount: bound(amount, 0, uint256(e.budget) + 1e6),
            resourceId: RES,
            quoteHash: bytes32(0),
            nonce: bytes32(++nonce),
            validAfter: 0,
            validBefore: type(uint64).max
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, earmark.hashIntent(i));
        (IEarmark.IntentStatus st,) = earmark.settle(i, abi.encodePacked(r, s, v));
        if (st == IEarmark.IntentStatus.Queued) queuedDigests.push(earmark.hashIntent(i));
    }

    function decide(uint256 seed, bool approveIt) external {
        if (queuedDigests.length == 0) return;
        uint256 idx = seed % queuedDigests.length;
        bytes32 d = queuedDigests[idx];
        queuedDigests[idx] = queuedDigests[queuedDigests.length - 1];
        queuedDigests.pop();
        IEarmark.PaymentIntent memory i = earmark.queuedIntent(d);
        address o = earmark.getEnvelope(i.envelopeId).owner;
        vm.prank(o);
        if (approveIt) earmark.approve(d);
        else earmark.reject(d);
    }

    function close(uint256 idSeed, uint256 who) external {
        uint256 n = earmark.envelopeCount();
        if (n == 0) return;
        uint256 id = bound(idSeed, 1, n);
        IEarmark.Envelope memory e = earmark.getEnvelope(id);
        if (e.status != IEarmark.EnvelopeStatus.Open) return;
        address caller = who % 3 == 0 ? e.owner : (who % 3 == 1 ? e.agent : address(0xBEEF));
        if (caller == address(0xBEEF) && block.timestamp < e.expiresAt) return;
        vm.prank(caller);
        earmark.closeEnvelope(id);
    }

    function toggleFreeze(uint256 who) external {
        address o = owners[who % 3];
        vm.prank(o);
        if (earmark.frozen(o)) earmark.unfreeze();
        else earmark.freeze();
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 3 days));
    }
}

contract InvariantTest is Test {
    Earmark earmark;
    RevertingToken token;
    Handler handler;

    function setUp() public {
        vm.warp(1_800_000_000);
        token = new RevertingToken();
        earmark = new Earmark(IERC20(address(token)));
        handler = new Handler(earmark, token);
        targetContract(address(handler));
    }

    /// tUSD8.balanceOf(earmark) == sum(freeBalance) + sum(budget - spent over open envelopes).
    function invariant_solvency() public view {
        address[] memory owners = handler.ownerList();
        uint256 sum;
        for (uint256 k; k < owners.length; ++k) {
            sum += earmark.freeBalance(owners[k]);
        }
        for (uint256 id = 1; id <= earmark.envelopeCount(); ++id) {
            IEarmark.Envelope memory e = earmark.getEnvelope(id);
            if (e.status == IEarmark.EnvelopeStatus.Open) sum += e.budget - e.spent;
        }
        assertEq(token.balanceOf(address(earmark)), sum);
    }

    function invariant_spentNeverExceedsBudget() public view {
        for (uint256 id = 1; id <= earmark.envelopeCount(); ++id) {
            IEarmark.Envelope memory e = earmark.getEnvelope(id);
            assertLe(e.spent, e.budget);
        }
    }

    /// Payees received exactly what envelopes recorded as spent; the off-scope payee nothing.
    function invariant_paidEqualsSpent() public view {
        uint256 spent;
        for (uint256 id = 1; id <= earmark.envelopeCount(); ++id) {
            spent += earmark.getEnvelope(id).spent;
        }
        assertEq(token.balanceOf(handler.payees(0)), spent);
        assertEq(token.balanceOf(handler.payees(1)), 0);
    }
}

/// Stateless fuzz: any single payment is paid only if it fits every rule, and never breaks the books.
contract FuzzSettleTest is Test {
    RevertingToken token;
    Earmark earmark;
    address owner = makeAddr("o");
    address agent;
    uint256 agentKey;
    address payee = makeAddr("p");

    function setUp() public {
        vm.warp(1_800_000_000);
        token = new RevertingToken();
        earmark = new Earmark(IERC20(address(token)));
        (agent, agentKey) = makeAddrAndKey("a");
    }

    function _openFunded(uint256 budget, uint256 maxPer) internal returns (uint256 id) {
        token.mint(owner, budget);
        vm.startPrank(owner);
        token.approve(address(earmark), budget);
        earmark.deposit(budget);
        IEarmark.Scope[] memory s = new IEarmark.Scope[](1);
        s[0] = IEarmark.Scope(payee, 0);
        id = earmark.openEnvelope(agent, 0, budget, maxPer, 0, uint64(block.timestamp + 1 days), s, "");
        vm.stopPrank();
    }

    function _pay(uint256 id, uint256 amount, uint256 k) internal returns (bool paid) {
        IEarmark.PaymentIntent memory i =
            IEarmark.PaymentIntent(id, payee, amount, 0, 0, bytes32(k), 0, type(uint64).max);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, earmark.hashIntent(i));
        (IEarmark.IntentStatus st,) = earmark.settle(i, abi.encodePacked(r, s, v));
        return st == IEarmark.IntentStatus.Paid;
    }

    function testFuzz_settleRespectsLimits(uint96 budget, uint96 maxPer, uint256 amount, uint8 tries) public {
        budget = uint96(bound(budget, 1, 1e15));
        maxPer = uint96(bound(maxPer, 1, budget));
        amount = bound(amount, 0, uint256(budget) * 2);
        uint256 id = _openFunded(budget, maxPer);

        for (uint256 k; k <= bound(tries, 0, 5); ++k) {
            IEarmark.Envelope memory before = earmark.getEnvelope(id);
            bool fits = amount != 0 && amount <= maxPer && amount <= before.budget - before.spent;
            assertEq(_pay(id, amount, k), fits);
            assertLe(earmark.getEnvelope(id).spent, budget);
        }
        assertEq(token.balanceOf(payee) + token.balanceOf(address(earmark)), budget);
    }
}
