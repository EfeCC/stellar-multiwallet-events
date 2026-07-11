import { useMemo, useState } from 'react';

import { CampaignState, Spendable } from '../contract';
import { formatXlm, stroopsToXlm, xlmToStroops } from '../format';

/** Kept back for the network fee, so a "Max" contribution still leaves room to pay for itself. */
export const FEE_BUFFER = 10_000_000n; // 1 XLM

const QUICK_AMOUNTS = ['10', '50', '100'];

export const ContributeForm = ({
  campaign,
  spendable,
  myContribution,
  busy,
  onContribute,
  onRefund,
  onWithdraw,
  isOwner,
}: {
  campaign: CampaignState;
  spendable: Spendable | null;
  myContribution: bigint;
  busy: boolean;
  onContribute: (amount: bigint) => void;
  onRefund: () => void;
  onWithdraw: () => void;
  isOwner: boolean;
}) => {
  const [amount, setAmount] = useState('');

  const max = useMemo(() => {
    if (!spendable) return 0n;
    const room = spendable.spendable - FEE_BUFFER;
    return room > 0n ? room : 0n;
  }, [spendable]);

  /** Validated live so the button can be disabled before the wallet is ever opened. */
  const parsed = useMemo(() => {
    if (!amount.trim()) return { stroops: null as bigint | null, error: null as string | null };
    try {
      const stroops = xlmToStroops(amount);
      if (spendable && stroops > max) {
        return {
          stroops: null,
          error: `You can contribute at most ${formatXlm(max)} XLM — the rest of your balance is locked as the account reserve and the network fee.`,
        };
      }
      return { stroops, error: null };
    } catch (e) {
      return { stroops: null, error: (e as Error).message };
    }
  }, [amount, max, spendable]);

  const canRefund = campaign.ended && !campaign.goalReached && myContribution > 0n;
  const canWithdraw = isOwner && campaign.ended && campaign.goalReached && !campaign.withdrawn;

  return (
    <section className="card contribute">
      <header className="contribute__head">
        <h2>Back this campaign</h2>
        {spendable && (
          <span className="contribute__balance">
            Balance <strong>{formatXlm(spendable.balance)} XLM</strong>
          </span>
        )}
      </header>

      {campaign.ended ? (
        <p className="contribute__closed">
          This campaign closed at its deadline and is no longer accepting contributions.
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (parsed.stroops) onContribute(parsed.stroops);
          }}
        >
          <div className="field">
            <label htmlFor="amount">Amount</label>
            <div className="field__input">
              <input
                id="amount"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                disabled={busy}
                aria-invalid={!!parsed.error}
              />
              <span className="field__unit">XLM</span>
            </div>
          </div>

          <div className="quick">
            {QUICK_AMOUNTS.map((value) => (
              <button
                key={value}
                type="button"
                className="quick__btn"
                onClick={() => setAmount(value)}
                disabled={busy}
              >
                {value}
              </button>
            ))}
            <button
              type="button"
              className="quick__btn"
              onClick={() => setAmount(stroopsToXlm(max))}
              disabled={busy || max <= 0n}
              title="Everything except the account reserve and the network fee"
            >
              Max
            </button>
          </div>

          {parsed.error && <p className="field__error">{parsed.error}</p>}

          <button className="btn btn--primary" type="submit" disabled={busy || !parsed.stroops}>
            {busy ? 'Working…' : 'Contribute'}
          </button>
        </form>
      )}

      {myContribution > 0n && (
        <p className="contribute__mine">
          You have contributed <strong>{formatXlm(myContribution)} XLM</strong> to this campaign.
        </p>
      )}

      {canRefund && (
        <button className="btn btn--ghost" onClick={onRefund} disabled={busy}>
          Refund my {formatXlm(myContribution)} XLM
        </button>
      )}

      {canWithdraw && (
        <button className="btn btn--ghost" onClick={onWithdraw} disabled={busy}>
          Withdraw {formatXlm(campaign.totalRaised)} XLM
        </button>
      )}
    </section>
  );
};
