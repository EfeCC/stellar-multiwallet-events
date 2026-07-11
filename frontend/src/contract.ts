/**
 * Reading from and writing to the crowdfund contract.
 *
 * Reads are simulated against a throwaway account and never leave the browser. Writes go
 * through the full Soroban round trip — build, simulate, sign in the wallet, submit, then
 * poll until the ledger closes — and report every step back to the UI through `onPhase`.
 */

import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  contract as sdkContract,
  nativeToScVal,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';

import {
  BASE_RESERVE_XLM,
  CONTRACT_ID,
  HORIZON_URL,
  NETWORK_PASSPHRASE,
  RPC_URL,
  STROOPS_PER_XLM,
} from './config';
import { AppError, fromRpcError, fromSendFailure, fromSimulationError } from './errors';

export const server = new rpc.Server(RPC_URL);

/** How long a built transaction stays valid — enough time to unlock a wallet and read it. */
const TX_VALIDITY_SECONDS = 300;

/**
 * Network time minus this machine's time, in seconds.
 *
 * A transaction's time bounds are *written* from the browser's clock but *checked* against
 * the network's. So a machine whose clock runs slow signs transactions the network considers
 * already expired, and gets `txTooLate` no matter how fast the user hits approve. Consumer
 * clocks drift by minutes and nobody notices, because nothing else they use cares.
 *
 * Measuring the offset once and building against network time makes the app immune to it.
 */
let clockOffset = 0;

export const getClockOffset = (): number => clockOffset;

const networkNow = (): number => Math.floor(Date.now() / 1000) + clockOffset;

/**
 * Reads the network's clock off the last closed ledger and records how far this machine is
 * from it. Returns the offset in seconds.
 *
 * The obvious source — the HTTP `Date` header — is not one: `Date` is not a CORS-safelisted
 * response header, so a browser hands us `null` for it and we would silently carry on with a
 * zero offset, which is exactly the bug we are here to fix. The ledger close time comes back
 * in the JSON body, where we can actually read it.
 *
 * A failure here is not fatal: the offset stays where it was, and we are no worse off than an
 * app that never checked.
 */
export const syncClock = async (): Promise<number> => {
  try {
    const { closeTime } = await server.getLatestLedger();
    const networkSeconds = Number(closeTime);
    if (!Number.isFinite(networkSeconds) || networkSeconds <= 0) return clockOffset;

    // `closeTime` is a few seconds stale by definition, which only makes the window we build
    // slightly more conservative. Against a 300s validity that is noise.
    clockOffset = networkSeconds - Math.floor(Date.now() / 1000);
  } catch {
    // Offline, or the RPC is down. The writes below will fail loudly on their own.
  }
  return clockOffset;
};

const contract = new Contract(CONTRACT_ID);

/**
 * Reads are simulated, never submitted, so their source account only has to be a valid
 * address — it never has to exist or hold anything. The SDK ships exactly such an address:
 * an all-zero key nobody can hold the secret to.
 */
const READ_ONLY_ACCOUNT = sdkContract.NULL_ACCOUNT;

export interface CampaignState {
  owner: string;
  token: string;
  title: string;
  goal: bigint;
  deadline: number;
  totalRaised: bigint;
  contributorCount: number;
  goalReached: boolean;
  ended: boolean;
  withdrawn: boolean;
}

/** Where a write currently is. The UI renders one line per phase. */
export type TxPhase =
  | 'idle'
  | 'simulating'
  | 'signing'
  | 'submitting'
  | 'pending'
  | 'success'
  | 'failed';

export interface TxState {
  phase: TxPhase;
  hash?: string;
  error?: AppError;
  /** Which step we died on, so a failure can be shown in place rather than at the end. */
  failedAt?: TxPhase;
}

type OnPhase = (state: TxState) => void;

// ---------------------------------------------------------------------------- reads

const simulateRead = async (method: string, ...args: xdr.ScVal[]): Promise<unknown> => {
  const source = new Account(READ_ONLY_ACCOUNT, '0');
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  let sim: rpc.Api.SimulateTransactionResponse;
  try {
    sim = await server.simulateTransaction(tx);
  } catch (e) {
    throw fromRpcError(e);
  }

  if (rpc.Api.isSimulationError(sim)) throw fromSimulationError(sim.error);
  if (!sim.result?.retval) {
    throw new AppError('NETWORK_ERROR', 'Empty response', `${method} returned no value.`);
  }
  return scValToNative(sim.result.retval);
};

export const readCampaign = async (): Promise<CampaignState> => {
  const raw = (await simulateRead('get_state')) as Record<string, unknown>;
  return {
    owner: String(raw.owner),
    token: String(raw.token),
    title: String(raw.title),
    goal: BigInt(raw.goal as bigint),
    deadline: Number(raw.deadline),
    totalRaised: BigInt(raw.total_raised as bigint),
    contributorCount: Number(raw.contributor_count),
    goalReached: Boolean(raw.goal_reached),
    ended: Boolean(raw.ended),
    withdrawn: Boolean(raw.withdrawn),
  };
};

export const readContribution = async (address: string): Promise<bigint> => {
  const raw = await simulateRead('get_contribution', new Address(address).toScVal());
  return BigInt(raw as bigint);
};

// ------------------------------------------------------------------- balance check

export interface Spendable {
  /** Total native XLM the account holds, in stroops. */
  balance: bigint;
  /** What is left after the account's minimum reserve — the most it can actually send. */
  spendable: bigint;
}

/**
 * Reads the contributor's XLM balance from Horizon and subtracts the reserve Stellar locks
 * in every account. Doing this before we build anything means an over-large contribution is
 * caught with a clear message instead of a failed simulation the user has to decode.
 */
export const readSpendable = async (address: string): Promise<Spendable> => {
  let res: Response;
  try {
    res = await fetch(`${HORIZON_URL}/accounts/${address}`);
  } catch (e) {
    throw fromRpcError(e);
  }

  if (res.status === 404) {
    throw new AppError(
      'ACCOUNT_NOT_FUNDED',
      'Account not funded',
      'This account does not exist on testnet yet, so it cannot send anything.',
      {
        hint: 'Fund it with Friendbot, then reconnect.',
        action: {
          label: 'Fund with Friendbot',
          href: `https://friendbot.stellar.org/?addr=${address}`,
        },
      },
    );
  }
  if (!res.ok) throw fromRpcError(new Error(`Horizon returned ${res.status}`));

  const account = (await res.json()) as {
    balances: { asset_type: string; balance: string }[];
    subentry_count: number;
    num_sponsoring?: number;
    num_sponsored?: number;
  };

  const native = account.balances.find((b) => b.asset_type === 'native');
  const balance = native ? xlmStringToStroops(native.balance) : 0n;

  const entries =
    2 + account.subentry_count + (account.num_sponsoring ?? 0) - (account.num_sponsored ?? 0);
  const reserve = BigInt(Math.max(entries, 2)) * BigInt(BASE_RESERVE_XLM * Number(STROOPS_PER_XLM));

  const spendable = balance - reserve;
  return { balance, spendable: spendable > 0n ? spendable : 0n };
};

/** Horizon reports balances as `"9999.9999900"`. */
const xlmStringToStroops = (value: string): bigint => {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * STROOPS_PER_XLM + BigInt(fraction.padEnd(7, '0').slice(0, 7));
};

// --------------------------------------------------------------------------- writes

export interface Signer {
  address: string;
  sign: (xdr: string) => Promise<string>;
}

/** Contribute `amount` stroops of XLM to the campaign. */
export const contribute = async (
  signer: Signer,
  amount: bigint,
  onPhase: OnPhase,
): Promise<string> =>
  invoke(
    signer,
    onPhase,
    contract.call(
      'contribute',
      new Address(signer.address).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
    ),
  );

/** Pull back this contributor's money from a campaign that missed its goal. */
export const refund = async (signer: Signer, onPhase: OnPhase): Promise<string> =>
  invoke(signer, onPhase, contract.call('refund', new Address(signer.address).toScVal()));

/** Owner claims the pot of a campaign that met its goal. */
export const withdraw = async (signer: Signer, onPhase: OnPhase): Promise<string> =>
  invoke(signer, onPhase, contract.call('withdraw'));

/**
 * The write path, shared by every state-changing call.
 *
 * Nothing is submitted until the network has simulated the call and the user has signed it,
 * so the two ways to lose money — a doomed transaction and an unwanted one — are both closed.
 */
const invoke = async (
  signer: Signer,
  onPhase: OnPhase,
  operation: xdr.Operation,
): Promise<string> => {
  onPhase({ phase: 'simulating' });

  let source: Account;
  try {
    source = await server.getAccount(signer.address);
  } catch (e) {
    throw fromRpcError(e);
  }

  // `setTimeout` would anchor the deadline to this machine's clock, which is exactly the
  // thing we cannot trust. Anchor it to the network's instead.
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
    timebounds: { minTime: 0, maxTime: networkNow() + TX_VALIDITY_SECONDS },
  })
    .addOperation(operation)
    .build();

  let sim: rpc.Api.SimulateTransactionResponse;
  try {
    sim = await server.simulateTransaction(tx);
  } catch (e) {
    throw fromRpcError(e);
  }
  if (rpc.Api.isSimulationError(sim)) throw fromSimulationError(sim.error);

  // Simulation tells us the resource fees and footprint; `assembleTransaction` folds them in.
  const prepared = rpc.assembleTransaction(tx, sim).build();

  onPhase({ phase: 'signing' });
  const signedXdr = await signer.sign(prepared.toXDR());
  const signed = TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE);

  onPhase({ phase: 'submitting' });
  let sent: rpc.Api.SendTransactionResponse;
  try {
    sent = await server.sendTransaction(signed);
  } catch (e) {
    throw fromRpcError(e);
  }

  if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
    const code = resultCode(sent.errorResult);
    // The raw XDR is the only thing that can settle an argument about why the network said
    // no, so keep it reachable in the console even though the UI shows the decoded reason.
    console.error('sendTransaction failed', {
      status: sent.status,
      code,
      hash: sent.hash,
      errorResultXdr: sent.errorResult?.toXDR('base64'),
    });
    throw fromSendFailure(sent.status, code);
  }

  onPhase({ phase: 'pending', hash: sent.hash });
  await confirm(sent.hash);
  onPhase({ phase: 'success', hash: sent.hash });
  return sent.hash;
};

/** Pulls the `txTooLate` / `txBadAuth` / … code out of a rejected transaction's result. */
const resultCode = (errorResult?: xdr.TransactionResult): string | undefined => {
  try {
    return errorResult?.result().switch().name;
  } catch {
    // An undecodable result still has to produce a usable error, so let the status stand in.
    return undefined;
  }
};

/** What the ledger says about a submitted transaction. */
type Settled = 'success' | 'failed' | 'pending';

const rpcVerdict = async (hash: string): Promise<Settled> => {
  const result = await server.getTransaction(hash);
  if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) return 'success';
  if (result.status === rpc.Api.GetTransactionStatus.FAILED) return 'failed';
  return 'pending'; // NOT_FOUND: the ledger has not closed yet.
};

/**
 * Horizon's verdict on the same transaction, used when the RPC read itself breaks.
 *
 * This matters more than it looks. A failure to *read* the answer says nothing about whether
 * the transaction succeeded — but if we treat it as one, the app tells a user their
 * contribution failed while their money sits in the contract. Anything that could produce
 * that lie has to be dug out, so we get a second opinion before ever calling a transaction
 * failed.
 */
const horizonVerdict = async (hash: string): Promise<Settled> => {
  const res = await fetch(`${HORIZON_URL}/transactions/${hash}`);
  if (!res.ok) return 'pending'; // 404 while it is still being included.
  const tx = (await res.json()) as { successful?: boolean };
  return tx.successful ? 'success' : 'failed';
};

/** Polls until the transaction lands in a closed ledger, or we give up waiting. */
const confirm = async (hash: string, timeoutMs = 60_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await sleep(1_500);

    let verdict: Settled = 'pending';
    try {
      verdict = await rpcVerdict(hash);
    } catch {
      // The read broke, not necessarily the transaction. Ask Horizon instead of assuming.
      try {
        verdict = await horizonVerdict(hash);
      } catch {
        // Both are unreachable this tick. Say nothing and try again.
      }
    }

    if (verdict === 'success') return;

    if (verdict === 'failed') {
      throw new AppError(
        'CONTRACT_ERROR',
        'Transaction failed',
        'The transaction was included in a ledger, but the contract call itself failed.',
        { hint: 'Open it in the explorer for the on-chain reason.' },
      );
    }
  }

  throw new AppError(
    'NETWORK_ERROR',
    'Not confirmed yet',
    'The transaction was submitted but the network has not confirmed it within a minute.',
    { hint: 'It may still land — open the explorer link below to see where it got to.' },
  );
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
