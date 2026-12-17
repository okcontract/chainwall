// SPDX-License-Identifier: MIT
pragma solidity ^0.8.36;

import {TransferBrake} from "./TransferBrake.sol";

interface IPolicyRegistry {
    function paused() external view returns (bool);
    function currentPolicyStateExecution() external view returns (bytes32 policy, address executor, address runner);
    function getPolicyProgram(bytes32 id) external view returns (bytes memory, uint32, bytes32, uint64);
}

interface IPolicyExecutor {
    function registry() external view returns (IPolicyRegistry);
    function miniScript() external view returns (address);
}

/// Holds ETH for one Chainwall Safe. Every payment goes through _pay.
contract DelayedVault {
    error Unauthorized();
    error InvalidTransfer();
    error PaymentFailed();

    bytes32 private constant SPEND = keccak256("policy.delayed-spend");
    bytes32 private constant CANCEL = keccak256("policy.cancel-spend");
    address public immutable safe;
    IPolicyRegistry public immutable registry;
    address private immutable executor;
    address private immutable host;
    bytes32 private immutable spendHash;
    bytes32 private immutable cancelHash;
    TransferBrake public immutable brake;
    uint256 public immutable delay;
    uint256 public immutable window;

    // Zero means unused. One marks a transfer that can never be reused.
    mapping(bytes32 => uint256) public announcedAt;
    mapping(bytes32 => bool) public cancelled;
    uint256 public cancelledThrough;
    bool public frozen;
    bytes32 private transient authorized;
    // A brake pull or bulk cancellation releases all earlier reservations.
    mapping(bytes32 => uint256) private commitments;
    uint256 private latestReservationAt;
    uint256 private committed;

    event Announced(
        bytes32 indexed key,
        address indexed recipient,
        uint256 amount,
        uint256 ref,
        uint256 readyAt,
        uint256 expiresAt,
        bool scheduled
    );
    event Paid(bytes32 indexed key);
    event Expired(bytes32 indexed key);
    event Withdrawn(bytes32 indexed key);
    event Cancelled(bytes32 indexed key);
    event CancelledAll(bool frozen);
    event Unfrozen();

    constructor(
        address controller,
        IPolicyExecutor interact,
        TransferBrake emergencyBrake,
        uint256 wait,
        uint256 duration
    ) {
        require(controller.code.length != 0 && address(emergencyBrake).code.length != 0);
        require(wait != 0 && duration != 0);
        safe = controller;
        executor = address(interact);
        registry = interact.registry();
        host = interact.miniScript();
        brake = emergencyBrake;
        delay = wait;
        window = duration;
        // Pin the programs that check the Safe, interaction IDs and arguments.
        spendHash = _programHash(SPEND);
        cancelHash = _programHash(CANCEL);
    }

    receive() external payable {}

    function _programHash(bytes32 id) private view returns (bytes32) {
        (bytes memory code,,,) = registry.getPolicyProgram(id);
        if (code.length == 0) revert Unauthorized();
        return keccak256(code);
    }

    modifier onlyPolicy(bytes32 expected) {
        (bytes32 policy, address actor, address runner) = registry.currentPolicyStateExecution();
        if (
            msg.sender != host || runner != host || actor != executor || policy != expected
                || _programHash(expected) != (expected == SPEND ? spendHash : cancelHash)
        ) revert Unauthorized();
        _;
    }

    function transferKey(address recipient, uint256 amount, uint256 ref) public view returns (bytes32) {
        return keccak256(abi.encode(safe, recipient, amount, ref));
    }

    function cutoff() public view returns (uint256) {
        uint256 pulled = brake.pulledAt();
        return pulled > cancelledThrough ? pulled : cancelledThrough;
    }

    /// Expired reservations count until someone calls expire. Bulk vetoes release immediately.
    function reserved() public view returns (uint256) {
        return latestReservationAt > cutoff() ? committed : 0;
    }

    function reservation(bytes32 key) public view returns (uint256) {
        return announcedAt[key] > cutoff() ? commitments[key] : 0;
    }

    function _release(bytes32 key) private {
        committed -= reservation(key);
        delete commitments[key];
    }

    function expire(bytes32 key) external {
        if (reservation(key) == 0 || block.timestamp < announcedAt[key] + delay + window) revert InvalidTransfer();
        _release(key);
        announcedAt[key] = 1;
        emit Expired(key);
    }

    function announce(address recipient, uint256 amount, uint256 ref, bool scheduled) external onlyPolicy(SPEND) {
        bytes32 key = transferKey(recipient, amount, ref);
        if (
            recipient == address(0) || amount == 0 || frozen || announcedAt[key] != 0 || block.timestamp <= 1
                || block.timestamp <= cutoff()
        ) revert InvalidTransfer();
        if (scheduled) {
            uint256 total = reserved() + amount;
            if (total > address(this).balance) revert InvalidTransfer();
            commitments[key] = amount;
            committed = total;
            latestReservationAt = block.timestamp;
        }
        announcedAt[key] = block.timestamp;
        uint256 ready = block.timestamp + delay;
        emit Announced(key, recipient, amount, ref, ready, ready + window, scheduled);
    }

    function withdraw(bytes32 key) external onlyPolicy(SPEND) {
        if (announcedAt[key] <= 1) revert InvalidTransfer();
        _release(key);
        announcedAt[key] = 1;
        emit Withdrawn(key);
    }

    function cancel(bytes32 key) external onlyPolicy(CANCEL) {
        if (announcedAt[key] <= 1) revert InvalidTransfer();
        _release(key);
        cancelled[key] = true;
        emit Cancelled(key);
    }

    function cancelAll(bool freeze) external onlyPolicy(CANCEL) {
        cancelledThrough = block.timestamp;
        if (freeze) frozen = true;
        emit CancelledAll(frozen);
    }

    function unfreeze() external onlyPolicy(CANCEL) {
        frozen = false;
        emit Unfrozen();
    }

    // The policy runs in MiniScript and the interaction runs in the Safe, in the same transaction.
    function authorize(bytes32 key) external onlyPolicy(SPEND) {
        authorized = key;
    }

    function send(address payable recipient, uint256 amount, uint256 ref) external {
        bytes32 key = transferKey(recipient, amount, ref);
        if (msg.sender != safe || key == bytes32(0) || authorized != key) revert Unauthorized();
        delete authorized;
        _pay(key, recipient, amount);
    }

    /// A relayer pays gas only. The spender chose the exact payment in the schedule interaction.
    function finalize(address payable recipient, uint256 amount, uint256 ref) external {
        bytes32 key = transferKey(recipient, amount, ref);
        if (reservation(key) == 0) revert InvalidTransfer();
        _pay(key, recipient, amount);
    }

    function _pay(bytes32 key, address payable recipient, uint256 amount) private {
        uint256 start = announcedAt[key];
        if (
            start <= 1 || start <= cutoff() || frozen || cancelled[key] || registry.paused()
                || block.timestamp < start + delay || block.timestamp >= start + delay + window
        ) revert InvalidTransfer();

        // Consume before calling the recipient. A failed call rolls back the entire operation.
        _release(key);
        if (amount > address(this).balance - reserved()) revert InvalidTransfer();
        announcedAt[key] = 1;
        emit Paid(key);
        (bool ok,) = recipient.call{value: amount}("");
        if (!ok) revert PaymentFailed();
    }
}
