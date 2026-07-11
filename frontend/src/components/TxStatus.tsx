import { txUrl } from '../config';
import { TxPhase, TxState } from '../contract';

/**
 * Transaction status tracking: where the current write is, in the order Soroban actually
 * does it. Everything up to `signing` is free and reversible; from `submitting` on there is
 * a hash, and we link it to the explorer even when the call ends up failing.
 */
const STEPS: { phase: TxPhase; label: string; detail: string }[] = [
  {
    phase: 'simulating',
    label: 'Simulating',
    detail: 'Asking the network what this call would do, and what it would cost.',
  },
  {
    phase: 'signing',
    label: 'Awaiting signature',
    detail: 'Approve the transaction in your wallet.',
  },
  {
    phase: 'submitting',
    label: 'Submitting',
    detail: 'Sending the signed transaction to the network.',
  },
  { phase: 'pending', label: 'Pending', detail: 'Waiting for the ledger to close.' },
  { phase: 'success', label: 'Confirmed', detail: 'The contract call is on-chain.' },
];

const ORDER = STEPS.map((s) => s.phase);

export const TxStatus = ({ tx, onDismiss }: { tx: TxState; onDismiss: () => void }) => {
  if (tx.phase === 'idle') return null;

  const failed = tx.phase === 'failed';
  const settled = failed || tx.phase === 'success';
  const brokeIndex = failed ? Math.max(ORDER.indexOf(tx.failedAt ?? 'simulating'), 0) : -1;
  const currentIndex = failed ? brokeIndex : ORDER.indexOf(tx.phase);

  return (
    <section className={`card tx ${failed ? 'tx--failed' : ''}`} aria-live="polite">
      <header className="tx__head">
        <h2>
          {failed
            ? 'Transaction failed'
            : tx.phase === 'success'
              ? 'Transaction confirmed'
              : 'Transaction in flight'}
        </h2>
        {settled && (
          <button className="tx__close" onClick={onDismiss} aria-label="Dismiss">
            ×
          </button>
        )}
      </header>

      <ol className="steps">
        {STEPS.map((step, index) => {
          const done = index < currentIndex;
          const broke = failed && index === brokeIndex;
          const active = !settled && index === currentIndex;
          const succeeded = tx.phase === 'success' && step.phase === 'success';

          return (
            <li
              key={step.phase}
              className={[
                'step',
                done || succeeded ? 'step--done' : '',
                active ? 'step--active' : '',
                broke ? 'step--broke' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              <span className="step__dot" aria-hidden>
                {done || succeeded ? '✓' : broke ? '×' : ''}
              </span>
              <span className="step__text">
                <strong>{step.label}</strong>
                <em>{broke && tx.error ? tx.error.message : step.detail}</em>
              </span>
            </li>
          );
        })}
      </ol>

      {tx.hash && (
        <a className="tx__hash" href={txUrl(tx.hash)} target="_blank" rel="noreferrer">
          <span className="tx__hash-label">Transaction hash</span>
          <code>{tx.hash}</code>
          <span className="tx__hash-go">View on Stellar Expert ↗</span>
        </a>
      )}
    </section>
  );
};
