// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Minimal delegating proxy, standing in for tUSD8's USDC-style proxy in gas-starvation tests.
/// A proxy keeps 1/64 of its gas when the implementation runs out, which defeats "gas left after the
/// call" heuristics; Earmark's fixed transfer stipend must hold up anyway.
contract DelegatingProxy {
    address internal immutable implementation;

    constructor(address impl) {
        implementation = impl;
    }

    fallback() external {
        address impl = implementation;
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), impl, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch ok
            case 0 { revert(0, returndatasize()) }
            default { return(0, returndatasize()) }
        }
    }
}
