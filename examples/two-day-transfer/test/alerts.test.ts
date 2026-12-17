import { expect, test } from "bun:test";
import {
  encodeAbiParameters,
  encodeEventTopics,
  type Log,
  type PublicClient,
  pad,
  parseAbi,
  parseAbiParameters,
  zeroHash,
} from "viem";
import { type Alert, decodeAlert, scanAlerts, webhook } from "../alerts.ts";

const targets = {
  vault: "0x0000000000000000000000000000000000000001",
  registry: "0x0000000000000000000000000000000000000002",
  brake: "0x0000000000000000000000000000000000000003",
} as const;

const announcement: Log = {
  address: targets.vault,
  blockHash: zeroHash,
  blockNumber: 12n,
  logIndex: 7,
  transactionIndex: 2,
  transactionHash: zeroHash,
  removed: false,
  topics: encodeEventTopics({
    abi: parseAbi([
      "event Announced(bytes32 indexed key, address indexed recipient, uint256 amount, uint256 ref, uint256 readyAt, uint256 expiresAt, bool scheduled)",
    ]),
    eventName: "Announced",
    args: { key: zeroHash, recipient: targets.brake },
  }) as Log["topics"],
  data: encodeAbiParameters(parseAbiParameters("uint256,uint256,uint256,uint256,bool"), [
    10n ** 19n,
    42n,
    172801n,
    777601n,
    true,
  ]),
};

test("alerts preserve exact amounts and times and check the source contract", () => {
  const alert = decodeAlert(targets, announcement);
  expect(alert?.args).toEqual({
    key: zeroHash,
    recipient: targets.brake,
    amount: "10000000000000000000",
    ref: "42",
    readyAt: "172801",
    expiresAt: "777601",
    scheduled: true,
  });
  expect(decodeAlert(targets, { ...announcement, address: targets.registry })).toBeUndefined();
  expect(decodeAlert(targets, { ...announcement, removed: true })).toBeUndefined();
});

test("failed webhook delivery retries with the same ID before advancing the cursor", async () => {
  expect(() => webhook("http://insecure.example")).toThrow();
  const ids: string[] = [];
  const post = webhook("https://example.invalid/notify", async (_, init) => {
    ids.push(new Headers(init.headers).get("idempotency-key") ?? "");
    expect(JSON.parse(String(init.body)).event).toBe("Announced");
    return new Response(null, { status: ids.length === 1 ? 503 : 204 });
  });
  const client = {
    getBlockNumber: async () => 14n,
    getBlock: async () => ({ hash: zeroHash }),
    getLogs: async () => [announcement],
  } as unknown as PublicClient;
  const checkpoints: string[] = [];
  const save = async ({ block }: { block: string }) => {
    checkpoints.push(block);
  };
  await expect(scanAlerts(client, targets, 12n, undefined, post, save)).rejects.toThrow(
    "delivery failed",
  );
  expect(checkpoints).toEqual([]);
  const cursor = await scanAlerts(client, targets, 12n, undefined, post, save);
  await scanAlerts(client, targets, 12n, cursor, post, save);
  expect(checkpoints).toEqual(["12"]);
  expect(ids).toEqual([`42161/${zeroHash}/7`, `42161/${zeroHash}/7`]);
});

test("a changed checkpoint replays bounded ranges through the confirmed head", async () => {
  const ranges: bigint[][] = [];
  const client = {
    getBlockNumber: async () => 1014n,
    getBlock: async () => ({ hash: zeroHash }),
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      ranges.push([fromBlock, toBlock]);
      return fromBlock === 12n ? [announcement] : [];
    },
  } as unknown as PublicClient;
  const alerts: Alert[] = [];
  const cursor = await scanAlerts(
    client,
    targets,
    12n,
    { block: "99", hash: pad("0x01") },
    async (alert) => {
      alerts.push(alert);
    },
    async () => {},
  );
  expect(cursor).toEqual({ block: "1012", hash: zeroHash });
  expect(ranges).toEqual([
    [12n, 1011n],
    [1012n, 1012n],
  ]);
  expect(alerts.length).toBe(1);
});

test("unfreeze emits a notification with no arguments", () => {
  const topics = encodeEventTopics({
    abi: parseAbi(["event Unfrozen()"]),
    eventName: "Unfrozen",
  });
  const alert = decodeAlert(targets, {
    ...announcement,
    topics: [topics[0]],
    data: "0x",
  });
  expect(alert?.event).toBe("Unfrozen");
  expect(alert?.args).toEqual({});
});
