// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Phase 0 throwaway: proves the pinned toolchain deploys, runs and verifies on Aevum. Not part of Earmark.
contract Smoke {
    address public immutable token;
    uint256 public pings;

    event Pinged(address indexed from, uint256 count);

    constructor(address token_) {
        token = token_;
    }

    function ping() external returns (uint256) {
        emit Pinged(msg.sender, ++pings);
        return pings;
    }
}
