import assert from "node:assert/strict";
import { join } from "node:path";
import {
  ContractFunctionRevertedError,
  encodeFunctionData,
  getAddress,
  parseAbi,
  parseEther,
} from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { type Alert, scanAlerts } from "./alerts.ts";
import { type Fork, type Signer, withFork } from "./fork.ts";
import { delay, type InteractionName, interactionId, policies } from "./programs.ts";
import { setup } from "./setup.ts";
import { forge } from "./solidity.ts";

const abi = parseAbi([
  "function finalize(address,uint256,uint256)",
  "function reserved() view returns (uint256)",
  "error InvalidTransfer()",
]);

async function demo(fork: Fork) {
  const { cli, client, test, directory, send, relayer } = fork;
  console.log("Setting up a local Arbitrum fork at block", String(await client.getBlockNumber()));
  const { safe, vault, brake, registry, spender, guardian } = await setup(fork);
  const payee = privateKeyToAddress(generatePrivateKey());
  const start = (await send(relayer, vault, "0x", parseEther("20"))).blockNumber;
  const reserved = () => client.readContract({ address: vault, abi, functionName: "reserved" });

  async function operate(who: Signer, name: InteractionName, eth: string, ref: number) {
    const input = join(directory, "operation.json");
    await Bun.write(
      input,
      JSON.stringify({
        safe,
        policyId: who === guardian ? policies.cancel : policies.spend,
        interactionId: interactionId(name),
        deadline: String((await client.getBlock()).timestamp + 3600n),
        args: [String(BigInt(payee)), String(parseEther(eth)), String(ref)],
        nativeValue: "0",
      }),
    );
    cli(who, "operations", "direct", input, "--via", "module", "--json");
  }

  const alerts: Alert[] = [];
  let cursor: Awaited<ReturnType<typeof scanAlerts>>;
  async function readAlerts() {
    cursor = await scanAlerts(
      client,
      { vault, brake, registry },
      start,
      cursor,
      async (alert) => {
        alerts.push(alert);
      },
      async () => {},
      0n,
    );
  }

  // A relayer only needs the public announcement.
  function finalize({ args }: Alert) {
    assert.equal(args.scheduled, true);
    assert.ok(typeof args.recipient === "string");
    return {
      address: vault,
      abi,
      functionName: "finalize",
      args: [getAddress(args.recipient), BigInt(args.amount), BigInt(args.ref)],
    } as const;
  }
  async function expectBlocked(alert: Alert) {
    await assert.rejects(
      client.simulateContract({ ...finalize(alert), account: relayer }),
      (error) =>
        error instanceof Error &&
        error.cause instanceof ContractFunctionRevertedError &&
        error.cause.data?.errorName === "InvalidTransfer",
    );
  }

  await operate(spender, "announce", "4", 1);
  await operate(spender, "schedule", "6", 2);
  await operate(spender, "schedule", "3", 3);
  assert.equal(await reserved(), parseEther("9"));
  console.log("The vault holds 20 ETH. Two scheduled payments reserve 9 ETH.");

  await readAlerts();
  const [, scheduled, vetoed] = alerts;
  assert.equal(vetoed.args.amount, parseEther("3").toString());
  await expectBlocked(scheduled);
  await operate(guardian, "cancel", "3", 3);
  assert.equal(await reserved(), parseEther("6"));
  console.log("The guardian cancelled the 3 ETH payment.");

  await test.increaseTime({ seconds: delay });
  await test.mine({ blocks: 1 });
  await expectBlocked(vetoed);
  await operate(spender, "send", "4", 1);
  await send(relayer, vault, encodeFunctionData(finalize(scheduled)));
  await expectBlocked(scheduled);
  await readAlerts();
  assert.deepEqual(
    alerts.map((alert) => alert.event),
    ["Announced", "Announced", "Announced", "Cancelled", "Paid", "Paid"],
  );
  assert.equal(alerts[3].args.key, vetoed.args.key);
  assert.equal(alerts[5].args.key, scheduled.args.key);
  assert.equal(await reserved(), 0n);
  assert.equal(await client.getBalance({ address: payee }), parseEther("10"));
  assert.equal(await client.getBalance({ address: vault }), parseEther("10"));
  console.log(
    "Two days later, the spender sent 4 ETH and a relayer paid out 6 ETH. The vault has 10 ETH left.",
  );
}

forge("build");
await withFork(demo);
