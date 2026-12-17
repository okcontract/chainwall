import assert from "node:assert/strict";
import { join } from "node:path";
import { type Address, getAddress, keccak256, toFunctionSelector, toHex } from "viem";

export const id = (name: string) => keccak256(toHex(name));

export const policies = {
  spend: id("policy.delayed-spend"),
  cancel: id("policy.cancel-spend"),
};

// Interaction program file -> Registry interaction name.
export const interactions = {
  announce: "interaction.announce-transfer",
  schedule: "interaction.schedule-transfer",
  send: "interaction.send-transfer",
  withdraw: "interaction.withdraw-transfer",
  cancel: "interaction.cancel-transfer",
  "cancel-all": "interaction.cancel-all-transfers",
  freeze: "interaction.freeze-transfers",
  unfreeze: "interaction.unfreeze-transfers",
} as const;

export type InteractionName = keyof typeof interactions;
export const interactionNames = Object.keys(interactions) as InteractionName[];
export const policyNames = ["spend-policy", "cancel-policy"] as const;
export const interactionId = (name: InteractionName) => id(interactions[name]);

export const delay = 172_800;
export const sendWindow = 604_800;

export async function renderPrograms(directory: string, safe: Address) {
  const values: Record<string, string> = {
    safe: getAddress(safe),
    vault: id("guardian/vault"),
    announcedSelector: toFunctionSelector("announcedAt(bytes32)"),
    cancelledSelector: toFunctionSelector("cancelled(bytes32)"),
    cutoffSelector: toFunctionSelector("cutoff()"),
    frozenSelector: toFunctionSelector("frozen()"),
    announceSelector: toFunctionSelector("announce(address,uint256,uint256,bool)"),
    authorizeSelector: toFunctionSelector("authorize(bytes32)"),
    sendSelector: toFunctionSelector("send(address,uint256,uint256)"),
    withdrawSelector: toFunctionSelector("withdraw(bytes32)"),
    cancelSelector: toFunctionSelector("cancel(bytes32)"),
    cancelAllSelector: toFunctionSelector("cancelAll(bool)"),
    unfreezeSelector: toFunctionSelector("unfreeze()"),
    delaySeconds: String(delay),
    sendWindowSeconds: String(sendWindow),
    spendPolicy: policies.spend,
    cancelPolicy: policies.cancel,
    announceId: interactionId("announce"),
    scheduleId: interactionId("schedule"),
    sendId: interactionId("send"),
    withdrawId: interactionId("withdraw"),
    cancelId: interactionId("cancel"),
    cancelAllId: interactionId("cancel-all"),
    freezeId: interactionId("freeze"),
    unfreezeId: interactionId("unfreeze"),
  };
  for (const name of [...interactionNames, ...policyNames]) {
    const file = `${name}.ls`;
    const source = await Bun.file(join(import.meta.dir, "programs", file)).text();
    const rendered = source.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
      assert.ok(Object.hasOwn(values, key), `${file} has an unknown placeholder ${key}`);
      return values[key];
    });
    await Bun.write(join(directory, file), rendered);
  }
}
