import { txUrl } from '../config';
import { CampaignEvent } from '../events';
import { formatXlm, shortenAddress } from '../format';

/**
 * The live feed. Every entry here came off the ledger through `getEvents` — nothing in this
 * list is optimistic, so what you see is what the contract actually emitted.
 */
export const EventFeed = ({
  events,
  connected,
  live,
}: {
  events: CampaignEvent[];
  /** The connected address, so the user's own events can be called out. */
  connected?: string;
  live: boolean;
}) => (
  <section className="card feed">
    <header className="feed__head">
      <h2>Live activity</h2>
      <span className={`feed__status ${live ? 'feed__status--live' : 'feed__status--stalled'}`}>
        <span className="feed__dot" aria-hidden />
        {live ? 'Streaming' : 'Reconnecting'}
      </span>
    </header>

    {events.length === 0 ? (
      <p className="feed__empty">
        Listening for contract events. Anything this campaign emits — from anyone, anywhere —
        shows up here within a few seconds.
      </p>
    ) : (
      <ol className="feed__list">
        {events.map((event) => (
          <Entry key={event.id} event={event} mine={!!connected && event.address === connected} />
        ))}
      </ol>
    )}
  </section>
);

const Entry = ({ event, mine }: { event: CampaignEvent; mine: boolean }) => {
  const { icon, headline, body } = describe(event);

  return (
    <li className={`event event--${event.name} ${mine ? 'event--mine' : ''}`}>
      <span className="event__icon" aria-hidden>
        {icon}
      </span>
      <div className="event__body">
        <p className="event__headline">
          {headline}
          {mine && <span className="event__you">you</span>}
        </p>
        {body && <p className="event__detail">{body}</p>}
        <p className="event__meta">
          <span>ledger {event.ledger}</span>
          <span aria-hidden>·</span>
          <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString()}</time>
          <span aria-hidden>·</span>
          <a href={txUrl(event.txHash)} target="_blank" rel="noreferrer">
            {shortenAddress(event.txHash, 6, 4)} ↗
          </a>
        </p>
      </div>
    </li>
  );
};

/** Turns a decoded contract event into something a human wants to read. */
const describe = (event: CampaignEvent): { icon: string; headline: string; body?: string } => {
  const amount = big(event.data.amount);
  const who = event.address ? shortenAddress(event.address, 4, 4) : 'someone';

  switch (event.name) {
    case 'contribution': {
      const total = big(event.data.total_raised);
      const goal = big(event.data.goal);
      return {
        icon: '↑',
        headline: `${who} contributed ${formatXlm(amount)} XLM`,
        body: `${formatXlm(total)} of ${formatXlm(goal)} XLM raised`,
      };
    }
    case 'goal_reached':
      return {
        icon: '★',
        headline: 'Goal reached',
        body: `The campaign hit ${formatXlm(big(event.data.total_raised))} XLM`,
      };
    case 'withdrawn':
      return {
        icon: '↗',
        headline: `${who} withdrew ${formatXlm(amount)} XLM`,
        body: 'The owner claimed the funds',
      };
    case 'refunded':
      return {
        icon: '↩',
        headline: `${who} was refunded ${formatXlm(amount)} XLM`,
        body: 'The campaign missed its goal',
      };
    case 'initialized':
      return {
        icon: '◆',
        headline: 'Campaign created',
        body: `Goal: ${formatXlm(big(event.data.goal))} XLM`,
      };
    default:
      return { icon: '•', headline: event.name };
  }
};

/** i128 event fields decode to BigInt; anything else here is a bug we do not want to crash on. */
const big = (value: unknown): bigint => (typeof value === 'bigint' ? value : 0n);
