// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Earmark} from "../src/Earmark.sol";
import {IEarmark} from "../src/interfaces/IEarmark.sol";
import {RevertingToken} from "./mocks/RevertingToken.sol";

/// Shared fixtures and helpers for Earmark unit tests.
abstract contract Base is Test {
    RevertingToken token;
    Earmark earmark;

    address owner;
    uint256 ownerKey;
    address agent;
    uint256 agentKey;
    address payee = makeAddr("payee");
    address relayer = makeAddr("relayer");
    bytes32 constant RES = keccak256("https://merchant.example/api/data");
    bytes32 constant TASK = keccak256("Buy three market reports for the Q4 deck");

    uint256 constant BUDGET = 10e6;
    uint256 constant MAX_PER = 3e6;

    uint256 nonceCounter;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        (owner, ownerKey) = makeAddrAndKey("owner");
        (agent, agentKey) = makeAddrAndKey("agent");
        token = new RevertingToken();
        earmark = new Earmark(IERC20(address(token)));
    }

    function _fund(address who, uint256 amount) internal {
        token.mint(who, amount);
        vm.startPrank(who);
        token.approve(address(earmark), amount);
        earmark.deposit(amount);
        vm.stopPrank();
    }

    function _scopes(address p, bytes32 r) internal pure returns (IEarmark.Scope[] memory s) {
        s = new IEarmark.Scope[](1);
        s[0] = IEarmark.Scope(p, r);
    }

    function _open(uint256 budget, uint256 maxPer, uint256 threshold) internal returns (uint256 id) {
        vm.prank(owner);
        id = earmark.openEnvelope(
            agent,
            TASK,
            budget,
            maxPer,
            threshold,
            uint64(block.timestamp + 1 days),
            _scopes(payee, 0),
            "ipfs://task"
        );
    }

    /// Funds the owner with BUDGET and opens a default envelope.
    function _fundAndOpen() internal returns (uint256 id) {
        _fund(owner, BUDGET);
        id = _open(BUDGET, MAX_PER, 0);
    }

    function _intent(uint256 id, uint256 amount) internal returns (IEarmark.PaymentIntent memory i) {
        i = IEarmark.PaymentIntent({
            envelopeId: id,
            payee: payee,
            amount: amount,
            resourceId: RES,
            quoteHash: keccak256(abi.encode("quote", nonceCounter)),
            nonce: keccak256(abi.encode("nonce", ++nonceCounter)),
            validAfter: uint64(block.timestamp),
            validBefore: uint64(block.timestamp + 5 minutes)
        });
    }

    function _sign(IEarmark.PaymentIntent memory i, uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, earmark.hashIntent(i));
        return abi.encodePacked(r, s, v);
    }

    function _settle(IEarmark.PaymentIntent memory i)
        internal
        returns (IEarmark.IntentStatus st, IEarmark.Reason why)
    {
        bytes memory sig = _sign(i, agentKey);
        vm.prank(relayer);
        return earmark.settle(i, sig);
    }

    function _lastReceipt(uint256 id) internal view returns (IEarmark.Receipt memory) {
        uint256 n = earmark.receiptCount(id);
        return earmark.getReceipts(id, n - 1, 1)[0];
    }

    /// Solvency: the contract holds exactly the free balances plus the unspent budgets of open envelopes.
    function _assertSolvent(address[] memory owners) internal view {
        uint256 sum;
        for (uint256 k; k < owners.length; ++k) {
            sum += earmark.freeBalance(owners[k]);
        }
        for (uint256 id = 1; id <= earmark.envelopeCount(); ++id) {
            IEarmark.Envelope memory e = earmark.getEnvelope(id);
            if (e.status == IEarmark.EnvelopeStatus.Open) sum += e.budget - e.spent;
        }
        assertEq(token.balanceOf(address(earmark)), sum, "solvency");
    }
}
