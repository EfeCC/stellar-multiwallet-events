import { describe, expect, it } from 'vitest';

import { fromSendFailure, fromSimulationError, fromWalletError, isUserRejection } from './errors';

/**
 * These are not invented strings. Both were captured verbatim from
 * `soroban-testnet.stellar.org`, by simulating a real call against the deployed contract:
 * one contribution larger than the backer's balance, and one for zero XLM.
 *
 * The pair matters because the *same* error code — #10 — means two different things
 * depending on which contract raised it: `BalanceError` in the XLM token, `AlreadyWithdrawn`
 * in ours. Both ids appear in either log, so anything that just greps for a contract id gets
 * this backwards and tells a broke user their funds were already withdrawn.
 */
const INSUFFICIENT_BALANCE_ERROR = `HostError: Error(Contract, #10)

Event log (newest first):
   0: [Diagnostic Event] contract:CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS, topics:[error, Error(Contract, #10)], data:"escalating error to VM trap from failed host function call: call"
   1: [Diagnostic Event] contract:CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS, topics:[error, Error(Contract, #10)], data:["contract call failed", transfer, [GBLGIC6AR3APY674XM5VIDYMMBJ2WOJTQE5VT7PUMRPEYDBZDGMVEOJJ, CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS, 1000000000000]]
   2: [Failed Diagnostic Event (not emitted)] contract:CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC, topics:[error, Error(Contract, #10)], data:["resulting balance is not within the allowed range", 10000000, -901200152829, 9223372036854775807]
   3: [Diagnostic Event] contract:CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS, topics:[fn_call, CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC, transfer], data:[GBLGIC6AR3APY674XM5VIDYMMBJ2WOJTQE5VT7PUMRPEYDBZDGMVEOJJ, CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS, 1000000000000]
   4: [Diagnostic Event] topics:[fn_call, CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS, contribute], data:[GBLGIC6AR3APY674XM5VIDYMMBJ2WOJTQE5VT7PUMRPEYDBZDGMVEOJJ, 1000000000000]`;

const INVALID_AMOUNT_ERROR = `HostError: Error(Contract, #3)

Event log (newest first):
   0: [Diagnostic Event] contract:CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS, topics:[error, Error(Contract, #3)], data:"escalating Ok(ScErrorType::Contract) frame-exit to Err"
   1: [Diagnostic Event] topics:[fn_call, CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS, contribute], data:[GBLGIC6AR3APY674XM5VIDYMMBJ2WOJTQE5VT7PUMRPEYDBZDGMVEOJJ, 0]`;

/** Our own #10. Same code as the token's `BalanceError`, entirely different meaning. */
const ALREADY_WITHDRAWN_ERROR = `HostError: Error(Contract, #10)

Event log (newest first):
   0: [Diagnostic Event] contract:CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS, topics:[error, Error(Contract, #10)], data:"escalating Ok(ScErrorType::Contract) frame-exit to Err"
   1: [Diagnostic Event] topics:[fn_call, CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS, withdraw], data:[]`;

describe('fromSimulationError', () => {
  it('reads a token BalanceError as an insufficient balance, not as our #10', () => {
    const error = fromSimulationError(INSUFFICIENT_BALANCE_ERROR);
    expect(error.kind).toBe('INSUFFICIENT_BALANCE');
    expect(error.message).toMatch(/cannot cover/i);
  });

  it('reads our own #10 as AlreadyWithdrawn, despite sharing the token error code', () => {
    const error = fromSimulationError(ALREADY_WITHDRAWN_ERROR);
    expect(error.kind).toBe('CONTRACT_ERROR');
    expect(error.message).toMatch(/already been withdrawn/i);
  });

  it('maps a contract error code to the rule that rejected the call', () => {
    const error = fromSimulationError(INVALID_AMOUNT_ERROR);
    expect(error.kind).toBe('CONTRACT_ERROR');
    expect(error.message).toMatch(/greater than zero/i);
  });

  it('degrades to a generic failure rather than guessing at an unknown code', () => {
    const error = fromSimulationError('HostError: Error(Contract, #99)');
    expect(error.kind).toBe('CONTRACT_ERROR');
    expect(error.title).toBe('Simulation failed');
  });
});

describe('fromSendFailure', () => {
  it('explains an expired transaction instead of just saying "(ERROR)"', () => {
    const error = fromSendFailure('ERROR', 'txTooLate');
    expect(error.title).toBe('Signed too late');
    expect(error.message).toMatch(/expired/i);
  });

  it('reads a rejected signature as a network mismatch, which is what it usually is', () => {
    const error = fromSendFailure('ERROR', 'txBadAuth');
    expect(error.kind).toBe('WRONG_NETWORK');
    expect(error.hint).toMatch(/testnet/i);
  });

  it('sends an unfunded account to Friendbot', () => {
    const error = fromSendFailure('ERROR', 'txNoAccount');
    expect(error.kind).toBe('ACCOUNT_NOT_FUNDED');
    expect(error.action?.href).toContain('friendbot');
  });

  it('names the unrecognised code rather than swallowing it', () => {
    const error = fromSendFailure('ERROR', 'txSorobanInvalid');
    expect(error.kind).toBe('NETWORK_ERROR');
    expect(error.message).toContain('txSorobanInvalid');
  });

  it('falls back to the raw status when there is no result to decode', () => {
    const error = fromSendFailure('TRY_AGAIN_LATER');
    expect(error.message).toContain('TRY_AGAIN_LATER');
  });
});

describe('isUserRejection', () => {
  // Every wallet words this differently, and none of them use a shared error code.
  it.each([
    'User declined access',
    'The user rejected this request.',
    'Request was denied by the user',
    'actionRejected',
    'User closed the popup',
  ])('recognises %j as a rejection', (message) => {
    expect(isUserRejection(new Error(message))).toBe(true);
  });

  it('recognises Freighter’s numeric rejection code', () => {
    expect(isUserRejection({ code: -3, message: 'anything' })).toBe(true);
  });

  it('does not mistake an unrelated failure for a rejection', () => {
    expect(isUserRejection(new Error('Network request failed'))).toBe(false);
  });
});

describe('fromWalletError', () => {
  it('turns a missing extension into WALLET_NOT_FOUND, with a way to install it', () => {
    const error = fromWalletError(new Error('Freighter is not installed'), {
      name: 'Freighter',
      url: 'https://freighter.app',
    });
    expect(error.kind).toBe('WALLET_NOT_FOUND');
    expect(error.action?.href).toBe('https://freighter.app');
  });

  it('names the wallet the user actually rejected in', () => {
    const error = fromWalletError(new Error('User declined access'), { name: 'xBull' });
    expect(error.kind).toBe('USER_REJECTED');
    expect(error.message).toContain('xBull');
  });
});
