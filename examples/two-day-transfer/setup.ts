import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  type Abi,
  encodeFunctionData,
  getAddress,
  parseAbi,
  sha256,
  zeroAddress,
  zeroHash,
} from "viem";
import type { Fork } from "./fork.ts";
import {
  delay,
  id,
  interactionNames,
  interactions,
  policies,
  renderPrograms,
  sendWindow,
} from "./programs.ts";

const registryWrites: Abi = parseAbi([
  "function addUser(address)",
  "function createGroup(bytes32)",
  "function addGroupMember(bytes32,address)",
  "function createPolicy(bytes32,bytes32[],uint256[])",
  "function grantCapabilityGroup(bytes32,bytes32)",
  "function setCategoryConfig(bytes32,(uint64,uint64,uint64,uint64,bytes32))",
]);

async function termsDocument(hash: string) {
  const directory = join(import.meta.dir, "../../config/terms");
  for (const file of await readdir(directory)) {
    if (!file.endsWith(".md")) continue;
    const path = join(directory, file);
    if (sha256(await Bun.file(path).bytes()) === hash) return path;
  }
  throw new Error(`No terms document matches ${hash}`);
}

export async function setup({ directory, cli, signer, client, test, deploy, send }: Fork) {
  const admin = await signer("admin");
  const spender = await signer("spender");
  const guardian = await signer("guardian");
  const owner = admin.address;
  const deployment = JSON.parse(
    cli(admin, "deploy", "--owner", owner, "--salt", crypto.randomUUID(), "--json"),
  );
  assert.equal(deployment.stage, "finalize");
  const registry = getAddress(deployment.registry);
  const [factory, terms] = await client.readContract({
    address: registry,
    abi: parseAbi([
      "function getTermsContext() view returns (address,(string ipfsUri,bytes32 documentHash))",
    ]),
    functionName: "getTermsContext",
  });
  assert.equal(factory, getAddress(deployment.factory));
  cli(admin, "terms", "accept-terms", "--document-file", await termsDocument(terms.documentHash));

  // Use Anvil for the owner's setup transactions. Users sign their own operations.
  async function configure(functionName: string, ...args: unknown[]) {
    const data = encodeFunctionData({ abi: registryWrites, functionName, args });
    await send(owner, registry, data);
  }
  await test.impersonateAccount({ address: owner });
  await configure("addUser", owner);
  for (const [group, user, policy] of [
    [id("group.spenders"), spender, policies.spend],
    [id("group.guardians"), guardian, policies.cancel],
  ] as const) {
    await configure("addUser", user.address);
    await configure("createGroup", group);
    await configure("addGroupMember", group, user.address);
    await configure("createPolicy", policy, [group], [1n]);
    await configure("grantCapabilityGroup", id("cap.registry.interaction.execute"), group);
  }
  await configure(
    "grantCapabilityGroup",
    id("cap.registry.timelock.cancel"),
    id("group.guardians"),
  );

  const created = JSON.parse(
    cli(
      admin,
      "safes",
      "create",
      "--salt",
      "example",
      "--owners",
      owner,
      "--threshold",
      "1",
      "--module",
      "--json",
    ),
  );
  const safe = getAddress(created.address);
  const inspection = created.inspection;
  assert.ok(inspection.valid && inspection.registered && inspection.factoryManaged);

  cli(
    admin,
    "registry",
    "upsertOrg(string,address,bool,address[])",
    "guardian",
    owner,
    "false",
    "[]",
  );
  await renderPrograms(directory, safe);
  console.log("Installing the interactions and policies");
  for (const name of interactionNames) {
    cli(admin, "interactions", "add", join(directory, `${name}.ls`), "--id", interactions[name]);
  }
  for (const role of ["spend", "cancel"] as const) {
    cli(
      admin,
      "policies",
      "program",
      "publish",
      policies[role],
      join(directory, `${role}-policy.ls`),
      "--json",
    );
  }

  // The vault records both program hashes at deployment.
  const { interact } = await client.readContract({
    address: factory,
    abi: parseAbi([
      "function getInstance(address) view returns ((uint256 index,address initialOwner,address miniScript,address interact,address safeFactory,address accountFactory,uint8 flags,address authAccountFactory))",
    ]),
    functionName: "getInstance",
    args: [registry],
  });
  const brake = await deploy("TransferBrake", guardian.address);
  const vault = await deploy(
    "DelayedVault",
    safe,
    interact,
    brake,
    BigInt(delay),
    BigInt(sendWindow),
  );
  cli(
    admin,
    "contracts",
    "add-contract-version",
    "guardian",
    "vault",
    `(${vault},${zeroHash},${zeroAddress})`,
    zeroHash,
  );

  // Give the guardian time to veto changes to the Registry before funding the vault.
  const categories =
    "org user group policy contract interaction activation account diamond role.admin capability safe config";
  const day = 86400n;
  for (const name of categories.split(" ")) {
    await configure("setCategoryConfig", id(`timelock.category.${name}`), [
      2n * day,
      90n * day,
      2n * day,
      30n * day,
      zeroHash,
    ]);
  }
  await test.stopImpersonatingAccount({ address: owner });
  return { spender, guardian, safe, vault, brake, registry };
}
