import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Address,
  createPublicClient,
  createTestClient,
  encodeDeployData,
  getAddress,
  type Hex,
  http,
  parseEther,
  walletActions,
} from "viem";

export type Signer = { address: Address; flags: string[] };
export type Fork = Awaited<ReturnType<typeof connect>>;

async function connect(directory: string, url: string) {
  const transport = http(url, { retryCount: 0 });
  const client = createPublicClient({ transport });
  const test = createTestClient({ mode: "anvil", transport }).extend(walletActions);
  for (let attempt = 0; ; attempt++) {
    if (await client.getChainId().catch(() => null)) break;
    assert.ok(attempt < 120, "Anvil did not start. Check ARBITRUM_RPC_URL.");
    await Bun.sleep(500);
  }
  assert.equal(await client.getChainId(), 42161);
  assert.match(await client.request({ method: "web3_clientVersion" }), /anvil/i);

  // Give the CLI its own home, profile and temporary test signers.
  const env = {
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    HOME: directory,
    NO_COLOR: "1",
    CHAINWALL_CONFIG_DIR: join(directory, "config"),
    CHAINWALL_CHAIN: "42161",
    CHAINWALL_RPC_URL: url,
  };
  const binary = Bun.which(process.env.CHAINWALL_BIN || "chainwall");
  assert.ok(binary, "Set CHAINWALL_BIN to the Chainwall CLI");
  const cli = (signer: Signer | null, ...args: string[]) => {
    const result = Bun.spawnSync([binary, ...args, ...(signer?.flags ?? [])], {
      cwd: directory,
      env,
    });
    assert.equal(
      result.exitCode,
      0,
      `chainwall ${args[0]} failed\n${result.stderr}${result.stdout}`,
    );
    return result.stdout.toString();
  };
  assert.match(cli(null, "--version"), /^Chainwall 0\.4\.0\b/);
  await mkdir(env.CHAINWALL_CONFIG_DIR);
  cli(null, "profile", "create", "example");
  cli(null, "profile", "use", "example");
  cli(null, "config", "set", "chain", "42161");

  const password = crypto.randomUUID();
  const file = join(directory, "password");
  await writeFile(file, password, { mode: 0o600 });
  async function signer(name: string): Promise<Signer> {
    const created = Bun.spawnSync(["cast", "wallet", "new", directory, name], {
      cwd: directory,
      env: { ...env, CAST_PASSWORD: password },
      stdout: "ignore",
    });
    assert.equal(created.exitCode, 0, "Could not create test wallet");
    const flags = ["--keystore", join(directory, name), "--password-file", file];
    const wallet = Bun.spawnSync(["cast", "wallet", "address", ...flags], { cwd: directory, env });
    assert.equal(wallet.exitCode, 0, "Could not read test wallet");
    const address = getAddress(wallet.stdout.toString().trim());
    await test.setBalance({ address, value: parseEther("100") });
    return { address, flags };
  }

  const [relayer] = await test.getAddresses();
  async function send(account: Address, to?: Address, data?: Hex, value = 0n) {
    const hash = await test.sendTransaction({ chain: null, account, to, data, value });
    const receipt = await client.waitForTransactionReceipt({
      hash,
      pollingInterval: 100,
      timeout: 30_000,
    });
    assert.equal(receipt.status, "success", `Transaction reverted ${hash}`);
    return receipt;
  }
  async function deploy(name: "DelayedVault" | "TransferBrake", ...args: unknown[]) {
    const file = join(import.meta.dir, "out", `${name}.sol`, `${name}.json`);
    const { abi, bytecode } = await Bun.file(file).json();
    const data = encodeDeployData({ abi, bytecode: bytecode.object, args });
    const { contractAddress } = await send(relayer, undefined, data);
    assert.ok(contractAddress);
    return getAddress(contractAddress);
  }
  return { directory, cli, signer, client, test, send, deploy, relayer };
}

export async function withFork(run: (fork: Fork) => Promise<void>) {
  const root = join(import.meta.dir, "artifacts");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const socket = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = String(socket.port);
  await socket.stop(true);
  const directory = await mkdtemp(join(root, "fork-"));
  const upstream = process.env.ARBITRUM_RPC_URL || "https://arb1.arbitrum.io/rpc";
  const anvil = Bun.spawn(
    [
      "anvil",
      "--fork-url",
      upstream,
      "--host",
      "127.0.0.1",
      "--port",
      port,
      "--chain-id",
      "42161",
      "--silent",
    ],
    {
      cwd: directory,
      stdout: "ignore",
      stderr: "ignore",
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, HOME: directory },
    },
  );
  try {
    await run(await connect(directory, `http://127.0.0.1:${port}`));
  } finally {
    anvil.kill();
    await anvil.exited;
    await rm(directory, { recursive: true, force: true });
  }
}
