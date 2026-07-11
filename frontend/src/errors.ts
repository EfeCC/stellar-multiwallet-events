/**
 * Turns the many shapes of failure in a wallet + Soroban stack into a small set of errors
 * the UI can actually explain to a user.
 *
 * Every failure the app can hit lands in exactly one `AppErrorKind`, each of which carries
 * a title, a human explanation, and — where one exists — a way out.
 */

import { NATIVE_TOKEN_ID, CONTRACT_ID } from './config';

export type AppErrorKind =
  /** The chosen wallet is not installed / not reachable in this browser. */
  | 'WALLET_NOT_FOUND'
  /** The user closed the wallet popup or hit "Reject". */
  | 'USER_REJECTED'
  /** The contributor cannot cover amount + fee + the account's minimum XLM reserve. */
  | 'INSUFFICIENT_BALANCE'
  /** Wallet is pointed at a different Stellar network than this app. */
  | 'WRONG_NETWORK'
  /** The account has never been funded, so it does not exist on the ledger yet. */
  | 'ACCOUNT_NOT_FUNDED'
  /** Our own contract rejected the call (deadline passed, nothing to refund, …). */
  | 'CONTRACT_ERROR'
  /** The amount typed into the form is not usable. */
  | 'INVALID_INPUT'
  /** RPC unreachable, timed out, or returned something we could not parse. */
  | 'NETWORK_ERROR'
  | 'UNKNOWN';

export class AppError extends Error {
  readonly kind: AppErrorKind;
  readonly title: string;
  /** What the user can do about it, if anything. */
  readonly hint?: string;
  /** Where the hint points, e.g. a wallet's download page. */
  readonly action?: { label: string; href: string };
  readonly cause?: unknown;

  constructor(
    kind: AppErrorKind,
    title: string,
    message: string,
    opts: { hint?: string; action?: { label: string; href: string }; cause?: unknown } = {},
  ) {
    super(message);
    this.name = 'AppError';
    this.kind = kind;
    this.title = title;
    this.hint = opts.hint;
    this.action = opts.action;
    this.cause = opts.cause;
  }
}

/** Error codes from the `Error` enum in `contracts/crowdfund/src/lib.rs`. */
const CONTRACT_ERRORS: Record<number, string> = {
  1: 'This campaign has already been initialized.',
  2: 'This campaign has not been initialized yet.',
  3: 'The contribution amount must be greater than zero.',
  4: 'The deadline must be in the future.',
  5: 'The goal must be greater than zero.',
  6: 'This campaign has ended — it is no longer accepting contributions.',
  7: 'The campaign is still running. Withdraw and refund unlock after the deadline.',
  8: 'The campaign missed its goal, so there is nothing to withdraw.',
  9: 'The campaign reached its goal, so contributions cannot be refunded.',
  10: 'The funds have already been withdrawn.',
  11: 'You have nothing to refund — you either never contributed, or already got your money back.',
};

/**
 * Stellar Asset Contract error #10 (`BalanceError`) is what a token transfer raises when the
 * sender cannot cover the amount.
 *
 * Telling it apart from our own #10 (`AlreadyWithdrawn`) takes care: when the token rejects a
 * transfer, the error propagates up through us, so *both* contract ids appear in the log:
 *
 *     0: [Diagnostic Event] contract:<crowdfund>, topics:[error, Error(Contract, #10)], …
 *     2: [Failed Diagnostic Event] contract:<token>, topics:[error, Error(Contract, #10)], …
 *          data:["resulting balance is not within the allowed range", …]
 *
 * So "the crowdfund contract is mentioned" proves nothing. What identifies the culprit is
 * which contract *raised* the code — the one whose own diagnostic line carries the error.
 */
const SAC_BALANCE_ERROR = 10;

/** Did `contractId` itself raise `Error(Contract, #code)`, as opposed to passing it along? */
const raisedBy = (raw: string, contractId: string, code: number): boolean =>
  new RegExp(
    `contract:${contractId}[^\\n]*topics:\\[error, Error\\(Contract, #${code}\\)\\]`,
  ).test(raw);

const messageOf = (e: unknown): string => {
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message;
  if (e && typeof e === 'object') {
    const anyErr = e as Record<string, unknown>;
    if (typeof anyErr.message === 'string') return anyErr.message;
    try {
      return JSON.stringify(e);
    } catch {
      return String(e);
    }
  }
  return String(e);
};

const REJECTION_PATTERNS = [
  /user (declined|rejected|denied|cancell?ed)/i,
  /(declined|rejected|denied|cancell?ed) by (the )?user/i,
  /request(ed)? (was )?(rejected|denied|cancell?ed)/i,
  /action[_ ]?rejected/i,
  /user closed/i,
  /^rejected$/i,
];

const NOT_FOUND_PATTERNS = [
  /not (installed|available|found|detected)/i,
  /no (provider|extension|wallet)/i,
  /is undefined/i,
  /could not (find|connect to)/i,
];

/** Did the user say no in their wallet? */
export const isUserRejection = (e: unknown): boolean => {
  const msg = messageOf(e);
  if (REJECTION_PATTERNS.some((p) => p.test(msg))) return true;
  // Freighter reports a declined request as code -3.
  const code = (e as { code?: unknown })?.code;
  return code === -3 || code === 4001;
};

/** Classifies an error thrown while talking to a wallet (connect / sign). */
export const fromWalletError = (
  e: unknown,
  wallet?: { name: string; url?: string },
): AppError => {
  if (e instanceof AppError) return e;
  const msg = messageOf(e);

  if (isUserRejection(e)) {
    return new AppError(
      'USER_REJECTED',
      'Request rejected',
      `You dismissed the request in ${wallet?.name ?? 'your wallet'}. Nothing was signed and nothing was sent.`,
      { hint: 'Try again and approve the transaction in your wallet to continue.', cause: e },
    );
  }

  if (NOT_FOUND_PATTERNS.some((p) => p.test(msg))) {
    return new AppError(
      'WALLET_NOT_FOUND',
      `${wallet?.name ?? 'Wallet'} not found`,
      `${wallet?.name ?? 'That wallet'} is not installed in this browser, so it cannot be connected.`,
      {
        hint: 'Install the wallet, refresh this page, and connect again.',
        action: wallet?.url ? { label: `Get ${wallet.name}`, href: wallet.url } : undefined,
        cause: e,
      },
    );
  }

  return new AppError('UNKNOWN', 'Wallet error', msg, { cause: e });
};

/**
 * Classifies a failed Soroban simulation. The RPC hands back a string that embeds both the
 * error code and the diagnostic event log, which names the contract that actually failed —
 * that is how we tell "the token says you're broke" apart from "our contract says no".
 */
export const fromSimulationError = (raw: string): AppError => {
  const codeMatch = raw.match(/Error\(Contract, #(\d+)\)/);
  const code = codeMatch ? Number(codeMatch[1]) : undefined;

  const tokenRaised = code !== undefined && raisedBy(raw, NATIVE_TOKEN_ID, code);
  const outOfFunds =
    /resulting balance is not within the allowed range/i.test(raw) ||
    (code === SAC_BALANCE_ERROR && tokenRaised);

  if (outOfFunds) {
    return new AppError(
      'INSUFFICIENT_BALANCE',
      'Not enough XLM',
      'The XLM token contract rejected the transfer: your account cannot cover this contribution.',
      { hint: 'Lower the amount, or top your testnet account up with Friendbot.', cause: raw },
    );
  }

  if (tokenRaised) {
    return new AppError(
      'ACCOUNT_NOT_FUNDED',
      'Token transfer rejected',
      'The XLM token contract refused to move funds out of this account.',
      { hint: raw.split('\n')[0], cause: raw },
    );
  }

  // Only our contract is left, so a known code is unambiguously one of ours.
  if (code !== undefined && CONTRACT_ERRORS[code] && raisedBy(raw, CONTRACT_ID, code)) {
    return new AppError('CONTRACT_ERROR', 'Rejected by the contract', CONTRACT_ERRORS[code], {
      hint: 'The campaign rules do not allow this call right now.',
      cause: raw,
    });
  }

  return new AppError(
    'CONTRACT_ERROR',
    'Simulation failed',
    'The network simulated this call and it would fail, so it was not submitted.',
    { hint: raw.split('\n')[0], cause: raw },
  );
};

/**
 * The network refusing a *submitted* transaction is a different failure from the network
 * refusing to *simulate* one: it comes back as a `TransactionResult` carrying a result code
 * like `txTooLate` or `txBadAuth`. Surfacing that code is the whole point — without it the
 * user is told only that "the network refused the transaction", which helps nobody.
 *
 * `code` is the decoded result code; the caller pulls it off the XDR.
 */
export const fromSendFailure = (status: string, code?: string): AppError => {
  switch (code) {
    case 'txTooLate':
      return new AppError(
        'NETWORK_ERROR',
        'Transaction expired',
        'The transaction reached the network after its validity window had closed.',
        {
          hint: "Nothing was charged. If this keeps happening, your computer's clock is probably wrong — the app builds transactions against network time, but a badly skewed clock can still confuse a wallet.",
        },
      );

    case 'txBadAuth':
    case 'txBadAuthExtra':
      return new AppError(
        'WRONG_NETWORK',
        'Signature rejected',
        'The network refused the signature on this transaction. This almost always means the wallet signed for a different Stellar network than the one this app submits to.',
        { hint: 'Check that your wallet is set to Testnet, then reconnect and try again.' },
      );

    case 'txInsufficientBalance':
      return new AppError(
        'INSUFFICIENT_BALANCE',
        'Not enough XLM',
        'Your account cannot cover this contribution plus the network fee and its minimum reserve.',
        { hint: 'Lower the amount, or top your testnet account up with Friendbot.' },
      );

    case 'txInsufficientFee':
      return new AppError(
        'NETWORK_ERROR',
        'Fee too low',
        'The network is busy and rejected the fee this transaction offered.',
        { hint: 'Nothing was charged. Try again in a moment.' },
      );

    case 'txNoAccount':
      return new AppError(
        'ACCOUNT_NOT_FUNDED',
        'Account not funded',
        'This account does not exist on testnet yet, so it cannot send transactions.',
        {
          hint: 'Fund it with Friendbot, then try again.',
          action: { label: 'Open Friendbot', href: 'https://friendbot.stellar.org' },
        },
      );

    case 'txBadSeq':
      return new AppError(
        'NETWORK_ERROR',
        'Out of sequence',
        'Another transaction from this account landed first, so this one carried a stale sequence number.',
        { hint: 'Nothing was charged. Try again.' },
      );

    default:
      return new AppError(
        'NETWORK_ERROR',
        'Transaction rejected',
        `The network refused the transaction (${code ?? status}).`,
        { hint: 'Nothing was charged.' },
      );
  }
};

/** Classifies anything thrown while talking to the RPC. */
export const fromRpcError = (e: unknown): AppError => {
  if (e instanceof AppError) return e;
  const msg = messageOf(e);

  if (/404|not ?found/i.test(msg) && /account/i.test(msg)) {
    return new AppError(
      'ACCOUNT_NOT_FUNDED',
      'Account not funded',
      'This account does not exist on testnet yet. Stellar accounts have to be funded before they can send transactions.',
      {
        hint: 'Fund it with Friendbot, then try again.',
        action: { label: 'Open Friendbot', href: 'https://friendbot.stellar.org' },
        cause: e,
      },
    );
  }

  if (/failed to fetch|network ?error|timeout|econnrefused|aborted/i.test(msg)) {
    return new AppError(
      'NETWORK_ERROR',
      'Cannot reach the network',
      'The Stellar RPC did not respond. It may be down, or your connection dropped.',
      { hint: 'Check your connection and retry — nothing was submitted.', cause: e },
    );
  }

  return new AppError('NETWORK_ERROR', 'Network error', msg, { cause: e });
};
