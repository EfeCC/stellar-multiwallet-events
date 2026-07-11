/**
 * Live contract events.
 *
 * Soroban RPC has no push channel, so "real time" means polling `getEvents` for anything our
 * contract has emitted since the last thing we saw.
 *
 * The subtlety is the cursor. A single `getEvents` call only scans a bounded slice of
 * ledgers, and the `cursor` it returns says how far it actually got — which is usually well
 * short of `latestLedger`. Resuming from `latestLedger` would silently skip every ledger in
 * between, so we always resume from the cursor and let it catch up to the head of the chain.
 */

import { scValToNative } from '@stellar/stellar-sdk';

import { CONTRACT_ID, EVENT_POLL_MS } from './config';
import { server } from './contract';
import { fromRpcError } from './errors';

export type EventName = 'initialized' | 'contribution' | 'goal_reached' | 'withdrawn' | 'refunded';

export interface CampaignEvent {
  /** RPC event id — unique, and what we dedupe on. */
  id: string;
  name: EventName | string;
  ledger: number;
  at: string;
  txHash: string;
  /** The indexed address topic, where the event has one (contributor, owner, …). */
  address?: string;
  /** The event body, keyed by the field names declared on the contract's event structs. */
  data: Record<string, unknown>;
}

type Batch = Awaited<ReturnType<typeof server.getEvents>>;

/**
 * How far back the first poll looks. RPC only retains events for a limited window and
 * rejects a `startLedger` older than that, so we walk this ladder down until one is
 * accepted — a day of history where it exists, progressively less where it does not.
 */
const LOOKBACK_LADDER = [17_280, 8_640, 2_880, 720, 120, 10];

const FILTERS = [{ type: 'contract' as const, contractIds: [CONTRACT_ID] }];

const decode = (raw: Batch['events'][number]): CampaignEvent => {
  const [nameTopic, addressTopic] = raw.topic;
  return {
    id: raw.id,
    name: String(scValToNative(nameTopic)),
    ledger: raw.ledger,
    at: raw.ledgerClosedAt,
    txHash: raw.txHash,
    address: addressTopic ? String(scValToNative(addressTopic)) : undefined,
    data: (scValToNative(raw.value) ?? {}) as Record<string, unknown>,
  };
};

/** Seeds the stream with recent history, backing off until the RPC accepts the range. */
const firstBatch = async (): Promise<Batch> => {
  const { sequence } = await server.getLatestLedger();

  let lastError: unknown;
  for (const lookback of LOOKBACK_LADDER) {
    try {
      return await server.getEvents({
        startLedger: Math.max(sequence - lookback, 1),
        filters: FILTERS,
        limit: 200,
      });
    } catch (e) {
      lastError = e;
    }
  }
  throw fromRpcError(lastError);
};

export interface Subscription {
  stop: () => void;
}

/**
 * Streams contract events to `onEvents`, oldest first, starting with recent history.
 *
 * `onError` fires on a failed poll but the subscription keeps going: one flaky request
 * should not kill a live feed that will very likely recover on the next tick.
 */
export const subscribe = (
  onEvents: (events: CampaignEvent[]) => void,
  onError: (error: ReturnType<typeof fromRpcError>) => void,
): Subscription => {
  const seen = new Set<string>();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cursor: string | undefined;

  const tick = async () => {
    if (stopped) return;
    try {
      const batch = cursor
        ? await server.getEvents({ cursor, filters: FILTERS, limit: 200 })
        : await firstBatch();
      if (stopped) return;

      cursor = batch.cursor;

      const fresh = batch.events.filter((e) => !seen.has(e.id));
      fresh.forEach((e) => seen.add(e.id));
      if (fresh.length > 0) onEvents(fresh.map(decode));
    } catch (e) {
      if (!stopped) onError(fromRpcError(e));
    } finally {
      if (!stopped) timer = setTimeout(tick, EVENT_POLL_MS);
    }
  };

  void tick();

  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
};
