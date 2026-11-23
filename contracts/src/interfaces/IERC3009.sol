// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title IERC3009
/// @notice The part of EIP-3009 that Earmark uses. tUSD8 on Aevum implements it (FiatToken v2.2 style).
interface IERC3009 {
    /// @notice Pulls `value` from `from` to `to` using `from`'s signature. Must be called by `to`.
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
}
