// SPDX-License-Identifier: MIT
pragma solidity ^0.8.36;

/// @title TransferBrake
/// @notice Lets a guardian void every transfer announced so far, even while the Chainwall Registry is paused.
/// @dev The spend policy program refuses any transfer announced at or before `pulledAt`.
contract TransferBrake {
    error NotGuardian(address caller);

    event Pulled(uint256 timestamp);

    address public immutable guardian;
    uint256 public pulledAt;

    constructor(address guardian_) {
        if (guardian_ == address(0)) revert NotGuardian(guardian_);
        guardian = guardian_;
    }

    function pull() external {
        if (msg.sender != guardian) revert NotGuardian(msg.sender);
        pulledAt = block.timestamp;
        emit Pulled(block.timestamp);
    }
}
