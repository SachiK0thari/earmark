// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @notice tUSD8 stand-in for unit tests: 6 decimals, EIP-3009 `receiveWithAuthorization` with the real
/// token's revert strings (recorded in Phase 0), and switchable failure modes for `transfer`.
/// The kit's MockUSD8 reverts with custom errors and cannot fail on demand, so it is not used here.
contract RevertingToken is ERC20 {
    enum Mode {
        Normal,
        RevertString, // transfer reverts like a paused / blacklisted FiatToken
        ReturnFalse, // transfer returns false
        RevertNoData, // transfer reverts with empty data
        GasHog, // transfer burns all gas it is given
        NoopReceive // receiveWithAuthorization succeeds but moves nothing
    }

    Mode public mode;

    bytes32 public constant RECEIVE_WITH_AUTHORIZATION_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    bytes32 public immutable DOMAIN_SEPARATOR;
    mapping(address => mapping(bytes32 => bool)) public authorizationState;

    constructor() ERC20("tUSD8", "tUSD8") {
        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("tUSD8"),
                keccak256("2"),
                block.chainid,
                address(this)
            )
        );
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setMode(Mode m) external {
        mode = m;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        Mode m = mode;
        if (m == Mode.RevertString) revert("Pausable: paused");
        if (m == Mode.ReturnFalse) return false;
        if (m == Mode.RevertNoData) revert();
        if (m == Mode.GasHog) {
            while (true) {}
        }
        return super.transfer(to, value);
    }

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
    ) external {
        require(to == msg.sender, "FiatTokenV2: caller must be the payee");
        require(block.timestamp > validAfter, "FiatTokenV2: authorization is not yet valid");
        require(block.timestamp < validBefore, "FiatTokenV2: authorization is expired");
        require(!authorizationState[from][nonce], "FiatTokenV2: authorization is used or canceled");
        bytes32 structHash = keccak256(
            abi.encode(RECEIVE_WITH_AUTHORIZATION_TYPEHASH, from, to, value, validAfter, validBefore, nonce)
        );
        address signer =
            ECDSA.recover(keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash)), v, r, s);
        require(signer == from, "FiatTokenV2: invalid signature");
        authorizationState[from][nonce] = true;
        if (mode == Mode.NoopReceive) return;
        _transfer(from, to, value);
    }
}
