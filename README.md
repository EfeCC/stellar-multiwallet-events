# Stellar Crowdfund — Multi-Wallet + Live Contract Events

A crowdfunding campaign that lives entirely in a Soroban smart contract on **Stellar Testnet**.
Back it with real testnet XLM from any of eight wallets, watch the progress bar move from the
contract's own event stream, and follow every transaction from simulation to confirmed ledger.

If the campaign hits its goal, the owner can withdraw after the deadline. If it misses, every
backer can pull their money back. Both rules are enforced by the contract, not by the UI.

![The app](docs/app.png)

---

## Deployment

|                      |                                                                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Network**          | Stellar Testnet                                                                                                                                                       |
| **Contract address** | [`CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS`](https://stellar.expert/explorer/testnet/contract/CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS) |
| **Wasm hash**        | `abe614fe9b1d2e3f79f40c12350ff0849dce986be787ad772cdb6e81bfb5ab75`                                                                                                     |
| **Asset raised**     | Native XLM, through its Stellar Asset Contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`                                                              |
| **Campaign owner**   | [`GAESYDWGFWP7YOKQK4CHXYOB766UZC64SU2TE2FWU72Q2R7AZEXUV5BN`](https://stellar.expert/explorer/testnet/account/GAESYDWGFWP7YOKQK4CHXYOB766UZC64SU2TE2FWU72Q2R7AZEXUV5BN) |

### Verifiable transactions

| Call                                                            | Transaction hash                                                                                                                                                                 |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`contribute` — 50 XLM, signed in Freighter through this app** | [`8102927b3bb87fa8cc123a3706f3497a5068e0a59366cd901e1cfabe3837500f`](https://stellar.expert/explorer/testnet/tx/8102927b3bb87fa8cc123a3706f3497a5068e0a59366cd901e1cfabe3837500f) |
| `contribute` — 10 XLM, from a wallet                            | [`49a68e5aa507f1794d3fa86f700786f3842084f4f610cc9fffdc56c4c73a6161`](https://stellar.expert/explorer/testnet/tx/49a68e5aa507f1794d3fa86f700786f3842084f4f610cc9fffdc56c4c73a6161) |
| `contribute` — 120 XLM, from the CLI                            | [`000a44cc3468ed443cc07cc2476cc821a94b26ea131f531a3c02a40434a89057`](https://stellar.expert/explorer/testnet/tx/000a44cc3468ed443cc07cc2476cc821a94b26ea131f531a3c02a40434a89057) |
| `initialize`                                                    | [`eda16b63764e693c9470d948c8fd4796780a3cb9cf7d6c154245f72fa7f58588`](https://stellar.expert/explorer/testnet/tx/eda16b63764e693c9470d948c8fd4796780a3cb9cf7d6c154245f72fa7f58588) |
| Contract deployment                                             | [`9598f888a5564534e71c8c5f6733c2090938e329b302d15aee8c71ec540f2fd8`](https://stellar.expert/explorer/testnet/tx/9598f888a5564534e71c8c5f6733c2090938e329b302d15aee8c71ec540f2fd8) |

The first one is the whole app in a single transaction: a wallet connected through
StellarWalletsKit, an amount typed into the form, a signature approved in Freighter, and 50 XLM
moved into the contract — which emitted the `contribution` event that moved the progress bar to
245/500 XLM, with no page reload.

---

## Wallet options

Eight wallets, through [StellarWalletsKit](https://github.com/Creit-Tech/Stellar-Wallets-Kit):
Freighter · xBull · Albedo · Rabet · LOBSTR · Hana · Klever · HOT Wallet.

The picker lists every wallet the kit supports and marks the ones it can actually reach in
this browser, so a wallet you have not installed is a labelled, linked option rather than a
mystery.

![Wallet options](docs/wallets.png)

---

## Error handling

Five distinct failures, each with its own message, its own explanation, and — where one
exists — a way out. Choosing an uninstalled wallet, for instance:

![Wallet not found](docs/error-wallet-not-found.png)

| Error                  | When it happens                                | What the app does                                                    |
| ---------------------- | ---------------------------------------------- | -------------------------------------------------------------------- |
| `WALLET_NOT_FOUND`     | The chosen wallet is not installed             | Names the wallet and links to its download page                      |
| `USER_REJECTED`        | The user dismisses the wallet popup            | Says nothing was signed or sent, and invites a retry                 |
| `INSUFFICIENT_BALANCE` | The contribution exceeds spendable XLM         | Caught **before** the wallet opens, with the exact spendable maximum |
| `WRONG_NETWORK`        | The wallet is pointed at Mainnet               | Refuses to sign and asks the user to switch to Testnet               |
| `CONTRACT_ERROR`       | The contract rejects the call (11 error codes) | Translates the on-chain error code into the rule that was broken     |

Plus `ACCOUNT_NOT_FUNDED` (with a Friendbot link), `INVALID_INPUT` and `NETWORK_ERROR`.

### Insufficient balance is not as simple as it looks

Stellar locks a **minimum reserve** in every account, which cannot be spent. A backer holding
9,999 XLM cannot contribute 9,999 XLM. So the app reads the account from Horizon, subtracts
the reserve and a fee allowance, and shows the real maximum — the error is raised before a
transaction is ever built, rather than after a simulation failure the user has to decode.

And when the token contract *does* reject a transfer, telling that apart from our own errors
takes care. The XLM token's "you cannot cover this" error is `Error(Contract, #10)` — and `#10`
in our contract means `AlreadyWithdrawn`. Both contract ids appear in the diagnostic log either
way, so matching on ids alone tells a broke user that their funds were already withdrawn. The
app matches on which contract **raised** the code, and
[`errors.test.ts`](frontend/src/errors.test.ts) pins that behaviour down against RPC output
captured from this live deployment.

---

## Live events and state sync

Soroban RPC has no push channel, so the app polls `getEvents` every 4 seconds for anything the
contract emitted — and **the events drive the state**. An arriving `contribution` is what
triggers a re-read of the campaign; there is no second timer polling storage behind it.

The contract publishes five events, declared with the `#[contractevent]` macro:

| Event          | Topics    | Data                         |
| -------------- | --------- | ---------------------------- |
| `initialized`  | `(owner)` | token, title, goal, deadline |
| `contribution` | `(from)`  | amount, total_raised, goal   |
| `goal_reached` | —         | total_raised, timestamp      |
| `withdrawn`    | `(owner)` | amount                       |
| `refunded`     | `(to)`    | amount                       |

There is one trap here worth knowing about. A `getEvents` call only scans a bounded slice of
ledgers, and the `cursor` it returns says how far it actually got — which is usually **well
short of `latestLedger`**. Resuming from `latestLedger` looks right, polls happily forever, and
silently skips every event in the gap. The app resumes from the cursor.

---

## Transaction status

Every write is tracked through the five stages Soroban actually performs, and the hash is
linked to the explorer as soon as one exists — including when the call ends up failing.

```
Simulating → Awaiting signature → Submitting → Pending → Confirmed
```

Nothing is submitted until the network has simulated the call *and* the user has signed it.
When the network refuses a submission it hands back a result code — `txTooLate`, `txBadAuth`,
`txInsufficientFee` — and the app shows what that code means, rather than the bare word
`ERROR`.

### Transactions are built against network time, not yours

A transaction's validity window is *written* from the browser's clock and *judged* by the
network's. A machine whose clock runs a few minutes slow therefore signs transactions that the
network considers already expired, and gets `txTooLate` no matter how fast the user approves.
Consumer clocks drift by minutes and nobody notices, because nothing else they use cares.

The app reads the last closed ledger's timestamp, measures the offset once, and stamps its time
bounds with network time. (Not from the HTTP `Date` header — `Date` is not CORS-safelisted, so
a browser cannot read it, and an app that tries carries on with a zero offset and the bug
intact.) If your clock is off by more than a minute, the app tells you.

---

## Running it

**Prerequisites:** Node.js 20+. Rebuilding or redeploying the contract additionally needs Rust
with the `wasm32v1-none` target and the
[Stellar CLI](https://developers.stellar.org/docs/tools/developer-tools/cli/install-cli).

### Frontend

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. It points at the deployed campaign above, so it works immediately —
no deployment, no configuration. To aim it at your own contract, `cp .env.example .env` and edit.

To contribute you need a testnet-funded wallet: install [Freighter](https://freighter.app),
switch it to **Testnet**, and fund your address at [Friendbot](https://friendbot.stellar.org).

```bash
npm test        # error-mapping and formatting tests
npm run build   # typecheck + production build
```

### Contract

```bash
cargo test               # 16 tests
stellar contract build   # → target/wasm32v1-none/release/crowdfund.wasm
```

Deploying a fresh campaign:

```bash
stellar keys generate deployer --network testnet --fund

stellar contract deploy \
  --wasm target/wasm32v1-none/release/crowdfund.wasm \
  --source deployer --network testnet --alias crowdfund

stellar contract invoke --id crowdfund --source deployer --network testnet -- initialize \
  --owner "$(stellar keys address deployer)" \
  --token "$(stellar contract id asset --asset native --network testnet)" \
  --title "Open Source Stellar Tooling Fund" \
  --goal 5000000000 \
  --deadline $(($(date +%s) + 7776000))
```

Then put the new contract id in `frontend/.env`.

---

## The contract

[`contracts/crowdfund/src/lib.rs`](contracts/crowdfund/src/lib.rs)

| Function                   | Who      | Rules                                                              |
| -------------------------- | -------- | ------------------------------------------------------------------ |
| `initialize`               | anyone   | Once only. Goal > 0, deadline in the future.                       |
| `contribute(from, amount)` | a backer | Before the deadline, amount > 0. Moves real XLM into the contract. |
| `withdraw()`               | owner    | After the deadline, only if the goal was met, only once.           |
| `refund(to)`               | a backer | After the deadline, only if the goal was missed.                   |
| `get_state()`              | anyone   | Read-only. Everything the UI renders, in one call.                 |
| `get_contribution(who)`    | anyone   | Read-only.                                                         |
| `get_contributors()`       | anyone   | Read-only.                                                         |

Contributions are pulled with `token::Client::transfer`, so one signature from the backer
authorises the contract call and the token transfer together. The money is held by the contract
itself — neither the owner nor this app can move it outside the rules above.

`cargo test` covers all of it: the happy path, every rejection, a double refund, a replayed
withdraw, and the exact shape of the events the frontend depends on.

---

## Layout

```
contracts/crowdfund/src/lib.rs    the contract — storage, events, errors
contracts/crowdfund/src/test.rs   16 tests
frontend/src/contract.ts          reads, writes, simulation, transaction tracking
frontend/src/events.ts            the live event stream (and its cursor)
frontend/src/errors.ts            every failure → one of nine typed errors
frontend/src/errors.test.ts       error mapping, pinned to real RPC output
frontend/src/wallet.ts            StellarWalletsKit: connect, restore, sign
frontend/src/App.tsx              state, events → refresh, error surfacing
```

## Stack

Soroban SDK 26 · Stellar CLI 27 · `@stellar/stellar-sdk` 16 ·
`@creit.tech/stellar-wallets-kit` 1.9 · React 18 · TypeScript · Vite 6

The SDK has to be current with the network's protocol. Testnet runs protocol 27, whose
transaction metadata an older SDK cannot even parse — it throws `Bad union switch: 4` while
reading back a transaction that in fact *succeeded*, and the app reports a network failure for
a contribution that went through.
