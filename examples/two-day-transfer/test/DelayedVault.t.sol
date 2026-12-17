// SPDX-License-Identifier: MIT
pragma solidity ^0.8.36;

import {DelayedVault, IPolicyExecutor, IPolicyRegistry} from "../src/DelayedVault.sol";
import {TransferBrake} from "../src/TransferBrake.sol";

interface Vm {
    function deal(address, uint256) external;
    function warp(uint256) external;
    function prank(address) external;
    function expectRevert(bytes4) external;
}

// Stub the policy context for fast offline tests. The fork runs the actual programs.
contract DelayedVaultTest is IPolicyExecutor, IPolicyRegistry {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 constant SPEND = keccak256("policy.delayed-spend");
    bytes32 constant CANCEL = keccak256("policy.cancel-spend");
    address constant HOST = address(0xA11CE);
    address payable constant PAYEE = payable(address(0xB0B));
    uint256 constant START = 1_800_000_000;
    bytes32 active;
    bool public paused;
    DelayedVault vault;
    TransferBrake brake;

    function registry() external view returns (IPolicyRegistry) {
        return this;
    }

    function miniScript() external pure returns (address) {
        return HOST;
    }

    function currentPolicyStateExecution() external view returns (bytes32, address, address) {
        return (active, address(this), HOST);
    }

    function getPolicyProgram(bytes32 policy) external pure returns (bytes memory, uint32, bytes32, uint64) {
        bytes memory code = abi.encode(policy);
        return (code, 1, keccak256(code), 1);
    }

    function setUp() public {
        vm.warp(START);
        brake = new TransferBrake(address(this));
        vault = new DelayedVault(address(this), this, brake, 2 days, 7 days);
        vm.deal(address(vault), 10 ether);
    }

    function asPolicy(bytes32 policy) private {
        active = policy;
        vm.prank(HOST);
    }

    function announce(uint256 ref, bool scheduled) private returns (bytes32 key) {
        asPolicy(SPEND);
        vault.announce(PAYEE, 6 ether, ref, scheduled);
        return vault.transferKey(PAYEE, 6 ether, ref);
    }

    // The policy and the Safe run in one transaction. Approval is transient.
    function executeSend(bytes32 key, uint256 ref) external {
        asPolicy(SPEND);
        vault.authorize(key);
        vault.send(PAYEE, 6 ether, ref);
    }

    function testManualPaymentNeedsTheSafeAndThePolicy() public {
        bytes32 key = announce(1, false);
        vm.warp(START + 2 days);
        vm.expectRevert(DelayedVault.InvalidTransfer.selector);
        vault.finalize(PAYEE, 6 ether, 1);
        vm.expectRevert(DelayedVault.Unauthorized.selector);
        vault.send(PAYEE, 6 ether, 1);
        this.executeSend(key, 1);
        assert(PAYEE.balance == 6 ether);
    }

    function testRelayerCanPayExactlyOnce() public {
        announce(1, true);
        vm.warp(START + 2 days - 1);
        vm.expectRevert(DelayedVault.InvalidTransfer.selector);
        vault.finalize(PAYEE, 6 ether, 1);
        vm.warp(START + 2 days);
        vm.expectRevert(DelayedVault.InvalidTransfer.selector);
        vault.finalize(PAYEE, 5 ether, 1);
        vm.prank(address(42));
        vault.finalize(PAYEE, 6 ether, 1);
        assert(PAYEE.balance == 6 ether && vault.reserved() == 0);
        vm.expectRevert(DelayedVault.InvalidTransfer.selector);
        vault.finalize(PAYEE, 6 ether, 1);
    }

    function testManualPaymentCannotSpendReservedETH() public {
        announce(1, true);
        bytes32 key = announce(2, false);
        vm.warp(START + 2 days);
        vm.expectRevert(DelayedVault.InvalidTransfer.selector);
        this.executeSend(key, 2);
        assert(vault.reserved() == 6 ether);
    }

    function testGuardianCanVetoAndCannotAuthorize() public {
        bytes32 key = announce(1, true);
        asPolicy(CANCEL);
        vm.expectRevert(DelayedVault.Unauthorized.selector);
        vault.authorize(key);
        asPolicy(CANCEL);
        vault.cancel(key);
        assert(vault.reserved() == 0);
        vm.warp(START + 2 days);
        vm.expectRevert(DelayedVault.InvalidTransfer.selector);
        vault.finalize(PAYEE, 6 ether, 1);
    }

    function testUnfreezingDoesNotReviveOldPayments() public {
        announce(1, true);
        asPolicy(CANCEL);
        vault.cancelAll(true);
        assert(vault.reserved() == 0);
        vm.warp(START + 2 days);
        asPolicy(SPEND);
        vm.expectRevert(DelayedVault.InvalidTransfer.selector);
        vault.announce(PAYEE, 6 ether, 2, true);
        asPolicy(CANCEL);
        vault.unfreeze();
        announce(2, true);
        vm.expectRevert(DelayedVault.InvalidTransfer.selector);
        vault.finalize(PAYEE, 6 ether, 1);
        assert(vault.reserved() == 6 ether);
    }

    function testWithdrawalReleasesFundsButKeepsTheReferenceUsed() public {
        bytes32 key = announce(1, true);
        asPolicy(SPEND);
        vault.withdraw(key);
        assert(vault.reserved() == 0);
        asPolicy(SPEND);
        vm.expectRevert(DelayedVault.InvalidTransfer.selector);
        vault.announce(PAYEE, 6 ether, 1, true);
    }

    function testBrakeWorksDuringPause() public {
        announce(1, true);
        paused = true;
        vm.warp(START + 2 days);
        vm.expectRevert(DelayedVault.InvalidTransfer.selector);
        vault.finalize(PAYEE, 6 ether, 1);
        brake.pull();
        assert(vault.reserved() == 0);
        paused = false;
        vm.expectRevert(DelayedVault.InvalidTransfer.selector);
        vault.finalize(PAYEE, 6 ether, 1);
    }

    function testAnyoneCanReleaseAnExpiredReservation() public {
        bytes32 key = announce(1, true);
        vm.warp(START + 9 days);
        vm.expectRevert(DelayedVault.InvalidTransfer.selector);
        vault.finalize(PAYEE, 6 ether, 1);
        vault.expire(key);
        assert(vault.reserved() == 0 && PAYEE.balance == 0);
    }
}
