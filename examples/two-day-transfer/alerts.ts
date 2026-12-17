import assert from "node:assert/strict";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Address,
  createPublicClient,
  decodeEventLog,
  getAddress,
  type Hex,
  http,
  type Log,
  type PublicClient,
  parseAbi,
} from "viem";

const events = parseAbi([
  "event Announced(bytes32 indexed key, address indexed recipient, uint256 amount, uint256 ref, uint256 readyAt, uint256 expiresAt, bool scheduled)",
  "event Paid(bytes32 indexed key)",
  "event Expired(bytes32 indexed key)",
  "event Withdrawn(bytes32 indexed key)",
  "event Cancelled(bytes32 indexed key)",
  "event CancelledAll(bool frozen)",
  "event Unfrozen()",
  "event Pulled(uint256 at)",
  "event Paused(address account)",
  "event Unpaused(address account)",
  "event ActionQueued(bytes32 indexed actionId, bytes32 indexed category, bytes32 indexed scope, address actor, uint64 eta, uint64 expiresAt, bytes32 payloadHash, bytes32 policyId)",
  "event ActionCancelled(bytes32 indexed actionId, address indexed by)",
  "event ActionExecuted(bytes32 indexed actionId, address indexed executor)",
]);

export type Targets = { vault: Address; registry: Address; brake: Address };

export function decodeAlert(targets: Targets, log: Log) {
  if (log.removed || log.blockHash === null || log.logIndex === null) return;
  const { eventName, args } = decodeEventLog({
    abi: events,
    data: log.data,
    topics: log.topics,
  });
  const source =
    eventName === "Pulled"
      ? targets.brake
      : eventName.startsWith("Action") || eventName === "Paused" || eventName === "Unpaused"
        ? targets.registry
        : targets.vault;
  if (getAddress(log.address) !== getAddress(source)) return;
  return {
    id: `42161/${log.blockHash}/${log.logIndex}`,
    chainId: 42161,
    vault: targets.vault,
    source,
    event: eventName,
    block: String(log.blockNumber),
    transaction: log.transactionHash,
    args: Object.fromEntries(
      Object.entries(args ?? {}).map(([key, value]) => [
        key,
        typeof value === "bigint" ? String(value) : value,
      ]),
    ),
  };
}

export type Alert = NonNullable<ReturnType<typeof decodeAlert>>;
type Cursor = { block: string; hash: Hex };
type Deliver = (alert: Alert) => Promise<void>;

// Advance only after all deliveries succeed. A retry may repeat an ID.
export async function scanAlerts(
  client: PublicClient,
  targets: Targets,
  start: bigint,
  previous: Cursor | undefined,
  deliver: Deliver,
  save: (cursor: Cursor) => Promise<void>,
  confirmations = 2n,
) {
  const head = (await client.getBlockNumber({ cacheTime: 0 })) - confirmations;
  let next = start;
  if (previous) {
    const last = BigInt(previous.block);
    if (last > head) return previous;
    if ((await client.getBlock({ blockNumber: last })).hash === previous.hash) next = last + 1n;
    else console.error("Chain history changed. Rescanning.");
  }
  let cursor = previous;
  while (next <= head) {
    const end = next + 999n < head ? next + 999n : head;
    const { hash } = await client.getBlock({ blockNumber: end });
    const logs = await client.getLogs({
      address: Object.values(targets),
      events,
      fromBlock: next,
      toBlock: end,
      strict: true,
    });
    assert.equal(
      (await client.getBlock({ blockNumber: end })).hash,
      hash,
      "Block changed during scan",
    );
    for (const log of logs) {
      const alert = decodeAlert(targets, log);
      if (alert) await deliver(alert);
    }
    cursor = { block: String(end), hash };
    await save(cursor);
    next = end + 1n;
  }
  return cursor;
}

export function webhook(
  url: string,
  post: (url: URL, init: RequestInit) => Promise<Response> = fetch,
): Deliver {
  const endpoint = new URL(url);
  assert.ok(
    endpoint.protocol === "https:" ||
      (endpoint.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)),
    "Use HTTPS or a local receiver",
  );
  return async (alert) => {
    const response = await post(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        "content-type": "application/json",
        "idempotency-key": alert.id,
      },
      body: JSON.stringify(alert),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error("Alert delivery failed");
  };
}

if (import.meta.main) {
  const [address, from] = process.argv.slice(2);
  assert.ok(address && /^\d+$/.test(from ?? ""), "Usage: bun run watch VAULT FROM_BLOCK");
  const vault = getAddress(address);
  const start = BigInt(from);
  const client = createPublicClient({
    transport: http(process.env.ARBITRUM_RPC_URL || "https://arb1.arbitrum.io/rpc"),
  });
  assert.equal(await client.getChainId(), 42161, "Expected Arbitrum One");
  const abi = parseAbi([
    "function registry() view returns (address)",
    "function brake() view returns (address)",
  ]);
  const targets = {
    vault,
    registry: await client.readContract({
      address: vault,
      abi,
      functionName: "registry",
    }),
    brake: await client.readContract({
      address: vault,
      abi,
      functionName: "brake",
    }),
  };
  const directory = join(import.meta.dir, "artifacts/watch");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const notify = process.env.GUARDIAN_WEBHOOK_URL
    ? webhook(process.env.GUARDIAN_WEBHOOK_URL)
    : null;
  const file = join(directory, `42161-${vault}-${start}-${notify ? "webhook" : "stdout"}.json`);
  let cursor: Cursor | undefined = (await Bun.file(file).exists())
    ? await Bun.file(file).json()
    : undefined;
  const deliver = async (alert: Alert) => {
    if (notify) await notify(alert);
    console.log(JSON.stringify(alert));
  };
  const save = async (next: Cursor) => {
    await writeFile(`${file}.next`, JSON.stringify(next), { mode: 0o600 });
    await rename(`${file}.next`, file);
    cursor = next;
  };
  for (;;) {
    try {
      await scanAlerts(client, targets, start, cursor, deliver, save);
    } catch {
      // URLs can include webhook tokens and provider credentials.
      console.error("Alert scan failed. Retrying in 10 seconds.");
    }
    await Bun.sleep(10_000);
  }
}
