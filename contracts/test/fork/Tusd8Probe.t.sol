// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, console2} from "forge-std/Test.sol";

/// Phase 0 probes against the REAL tUSD8 on a fork of Aevum testnet (chain 44005).
/// Spends nothing: `deal` writes balances into the fork only.
/// Run: forge test --match-path 'test/fork/*' --fork-url aevum -vv
///
/// test_domain and test_receiveWithAuthorization are adapted from
/// qday-io/aevum-starter-kit contracts/test/fork/AevumFork.t.sol (MIT, PQA Labs).

interface ITUSD8 {
    function balanceOf(address) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
    function paused() external view returns (bool);
    function isBlacklisted(address) external view returns (bool);
    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
    // FiatToken v2.2 overload that accepts ERC-1271 contract signatures.
    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata signature
    ) external;
}

/// Minimal stand-in for a contract that pulls funds with receiveWithAuthorization.
contract Receiver {
    function pull(
        ITUSD8 t,
        address from,
        uint256 value,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        t.receiveWithAuthorization(from, address(this), value, 0, validBefore, nonce, v, r, s);
    }
}

/// ERC-1271 wallet that accepts any signature.
contract Yes1271 {
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        return 0x1626ba7e;
    }
}

contract Tusd8ProbeTest is Test {
    ITUSD8 constant T = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);

    bytes32 constant TRANSFER_TYPEHASH = keccak256(
        "TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    bytes32 constant RECEIVE_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    address payer;
    uint256 payerKey;
    address payee = makeAddr("payee");

    function setUp() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        (payer, payerKey) = makeAddrAndKey("payer");
        deal(address(T), payer, 10e6);
    }

    function _sign(
        bytes32 typehash,
        address to,
        uint256 value,
        uint256 validBefore,
        bytes32 nonce,
        uint256 key
    ) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        bytes32 sh = keccak256(abi.encode(typehash, payer, to, value, uint256(0), validBefore, nonce));
        return vm.sign(key, keccak256(abi.encodePacked("\x19\x01", T.DOMAIN_SEPARATOR(), sh)));
    }

    function _reason(bytes memory err) internal pure returns (string memory) {
        if (err.length < 4 || bytes4(err) != 0x08c379a0) return "<non-string revert>";
        assembly {
            err := add(err, 4)
        }
        return abi.decode(err, (string));
    }

    function _tryTransfer(uint256 value, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)
        internal
        returns (string memory)
    {
        try T.transferWithAuthorization(payer, payee, value, 0, validBefore, nonce, v, r, s) {
            return "<succeeded>";
        } catch (bytes memory err) {
            return _reason(err);
        }
    }

    function test_domain() public view {
        bytes32 expected = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("tUSD8"),
                keccak256("2"),
                uint256(44005),
                address(T)
            )
        );
        assertEq(T.DOMAIN_SEPARATOR(), expected);
    }

    function test_pauseAndBlacklistSelectorsExist() public view {
        assertFalse(T.paused());
        assertFalse(T.isBlacklisted(payer));
    }

    function test_transferWithAuthorization() public {
        bytes32 nonce = keccak256("t1");
        uint256 vb = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(TRANSFER_TYPEHASH, payee, 4e6, vb, nonce, payerKey);
        vm.prank(makeAddr("relayer"));
        T.transferWithAuthorization(payer, payee, 4e6, 0, vb, nonce, v, r, s);
        assertEq(T.balanceOf(payee), 4e6);
        assertTrue(T.authorizationState(payer, nonce));
    }

    function test_receiveWithAuthorization() public {
        Receiver rc = new Receiver();
        bytes32 nonce = keccak256("r1");
        uint256 vb = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(RECEIVE_TYPEHASH, address(rc), 5e6, vb, nonce, payerKey);
        rc.pull(T, payer, 5e6, vb, nonce, v, r, s);
        assertEq(T.balanceOf(address(rc)), 5e6);
    }

    /// Records the real token's revert strings. Logged with -vv; copied into docs/DECISIONS.md.
    function test_revertStrings() public {
        uint256 vb = block.timestamp + 1 hours;
        uint8 v;
        bytes32 r;
        bytes32 s;

        // wrong signer
        (, uint256 otherKey) = makeAddrAndKey("other");
        (v, r, s) = _sign(TRANSFER_TYPEHASH, payee, 1e6, vb, keccak256("bad"), otherKey);
        console2.log("bad signature:   ", _tryTransfer(1e6, vb, keccak256("bad"), v, r, s));

        // expired
        uint256 past = block.timestamp - 1;
        (v, r, s) = _sign(TRANSFER_TYPEHASH, payee, 1e6, past, keccak256("exp"), payerKey);
        console2.log("expired:         ", _tryTransfer(1e6, past, keccak256("exp"), v, r, s));

        // insufficient balance
        (v, r, s) = _sign(TRANSFER_TYPEHASH, payee, 11e6, vb, keccak256("big"), payerKey);
        console2.log("insufficient:    ", _tryTransfer(11e6, vb, keccak256("big"), v, r, s));

        // nonce reuse
        (v, r, s) = _sign(TRANSFER_TYPEHASH, payee, 1e6, vb, keccak256("once"), payerKey);
        _tryTransfer(1e6, vb, keccak256("once"), v, r, s);
        console2.log("nonce reused:    ", _tryTransfer(1e6, vb, keccak256("once"), v, r, s));

        // receiveWithAuthorization called by someone other than `to`
        (v, r, s) = _sign(RECEIVE_TYPEHASH, payee, 1e6, vb, keccak256("rcv"), payerKey);
        try T.receiveWithAuthorization(payer, payee, 1e6, 0, vb, keccak256("rcv"), v, r, s) {
            console2.log("receive by !to:  ", "<succeeded>");
        } catch (bytes memory err) {
            console2.log("receive by !to:  ", _reason(err));
        }
    }

    /// Does tUSD8 accept ERC-1271 contract signatures (FiatToken v2.2 bytes overload)?
    function test_erc1271Probe() public {
        Yes1271 w = new Yes1271();
        deal(address(T), address(w), 2e6);
        try T.transferWithAuthorization(
            address(w), payee, 1e6, 0, block.timestamp + 1 hours, keccak256("1271"), hex"00"
        ) {
            console2.log("ERC-1271:", "accepted (bytes overload exists and calls isValidSignature)");
        } catch (bytes memory err) {
            console2.log(
                "ERC-1271: rejected:", err.length == 0 ? "<empty revert: overload absent?>" : _reason(err)
            );
        }
    }
}
