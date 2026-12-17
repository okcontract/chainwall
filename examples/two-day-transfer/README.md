# Two-day ETH transfers

A guardian has at least 48 hours to cancel a payment. This example follows
[Vitalik Buterin’s proposal](https://x.com/VitalikButerin/status/2132088143272923417).

A Safe controls [DelayedVault](src/DelayedVault.sol) through two
[Chainwall policies](programs/). Only ETH in the vault gets the delay.

- `announce` starts the wait. The spender signs `send` later.
- `schedule` reserves ETH with one signature. Anyone can call `finalize` for
  the exact recipient, amount and reference.

After the wait, there are seven days to pay. Anyone can call `expire(key)`
to release an expired reservation.

The spender can withdraw a request. The guardian can cancel one payment,
cancel all or freeze the vault. Even if the Registry is paused, the guardian
can call [TransferBrake.pull()](src/TransferBrake.sol) to cancel all pending
payments. Completed payments are final.

## Run locally

Use Bun 1.4, Foundry, [oksolc](../../README.md#building) and
[Chainwall CLI](https://github.com/okcontract/chainwall-cli-arbitrum) 0.4.0.
Set `OKSOLC_BIN` and `CHAINWALL_BIN` if the binaries are outside your `PATH`.

```sh
cd examples/two-day-transfer
bun install --frozen-lockfile
bun run check
bun run demo
```

The checks run offline. The [demo](demo.ts) forks Arbitrum One in Anvil,
cancels a 3 ETH payment and skips ahead two days to pay 4 ETH and 6 ETH.
All transactions stay on the fork. Set `ARBITRUM_RPC_URL` to use your own endpoint.

For a running vault, `bun run watch VAULT FROM_BLOCK` prints alerts as JSON.
Set `GUARDIAN_WEBHOOK_URL` to send them to an HTTPS endpoint too.
