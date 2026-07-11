import { ISupportedWallet } from '@creit.tech/stellar-wallets-kit';
import { useCallback, useEffect, useRef, useState } from 'react';

import { CampaignCard } from './components/CampaignCard';
import { ContributeForm, FEE_BUFFER } from './components/ContributeForm';
import { ErrorBanner } from './components/ErrorBanner';
import { EventFeed } from './components/EventFeed';
import { TxStatus } from './components/TxStatus';
import { CONTRACT_ID, contractUrl } from './config';
import {
  CampaignState,
  Signer,
  Spendable,
  TxPhase,
  TxState,
  contribute,
  readCampaign,
  readContribution,
  readSpendable,
  refund,
  syncClock,
  withdraw,
} from './contract';
import { AppError, fromRpcError } from './errors';
import { CampaignEvent, subscribe } from './events';
import { formatXlm, shortenAddress } from './format';
import { Connection, connect, disconnect, listWallets, restore, sign } from './wallet';
import { WalletPicker } from './components/WalletPicker';

/**
 * A skewed clock used to be silently fatal here: transactions were stamped from the browser's
 * clock and judged by the network's, so a slow machine signed transactions that were already
 * expired. Writes are built against network time now, so this is informational — but a clock
 * this wrong will bite the user somewhere else, and they deserve to know.
 */
const ClockNotice = ({ skew }: { skew: number }) => {
  const minutes = Math.round(Math.abs(skew) / 60);
  const direction = skew > 0 ? 'behind' : 'ahead of';

  return (
    <div className="notice">
      <span className="notice__tag">Clock</span>
      <p>
        Your computer's clock is about <strong>{minutes} minute{minutes === 1 ? '' : 's'}</strong>{' '}
        {direction} the Stellar network. This app builds transactions against network time, so
        it still works — but it is worth fixing in your system settings.
      </p>
    </div>
  );
};

export const App = () => {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [wallets, setWallets] = useState<ISupportedWallet[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [connecting, setConnecting] = useState<string | null>(null);

  const [campaign, setCampaign] = useState<CampaignState | null>(null);
  const [myContribution, setMyContribution] = useState(0n);
  const [spendable, setSpendable] = useState<Spendable | null>(null);

  const [events, setEvents] = useState<CampaignEvent[]>([]);
  const [feedLive, setFeedLive] = useState(true);
  const [flash, setFlash] = useState(false);

  const [tx, setTx] = useState<TxState>({ phase: 'idle' });
  const [error, setError] = useState<AppError | null>(null);
  /** Seconds this machine's clock is away from the network's. Usually 0; occasionally not. */
  const [clockSkew, setClockSkew] = useState(0);

  const busy = tx.phase !== 'idle' && tx.phase !== 'success' && tx.phase !== 'failed';

  // ---------------------------------------------------------------- initial load

  const refreshCampaign = useCallback(async () => {
    try {
      setCampaign(await readCampaign());
    } catch (e) {
      setError(e instanceof AppError ? e : fromRpcError(e));
    }
  }, []);

  useEffect(() => {
    void refreshCampaign();
    void listWallets().then(setWallets).catch(() => setWallets([]));
    void restore().then(setConnection).catch(() => setConnection(null));
    // Must land before the first write: transactions are built against network time.
    void syncClock().then(setClockSkew);
  }, [refreshCampaign]);

  /** Everything that depends on who is connected. */
  const refreshAccount = useCallback(async (address: string) => {
    const [contribution, balance] = await Promise.allSettled([
      readContribution(address),
      readSpendable(address),
    ]);
    if (contribution.status === 'fulfilled') setMyContribution(contribution.value);
    // An unfunded account is a perfectly normal state to be in; it only becomes an error
    // once the user actually tries to contribute, so we don't shout about it here.
    setSpendable(balance.status === 'fulfilled' ? balance.value : null);
  }, []);

  useEffect(() => {
    if (!connection) {
      setMyContribution(0n);
      setSpendable(null);
      return;
    }
    void refreshAccount(connection.address);
  }, [connection, refreshAccount]);

  // --------------------------------------------------- live events → state sync

  // `subscribe` should outlive re-renders, so the callbacks it holds must not go stale.
  const connectionRef = useRef(connection);
  connectionRef.current = connection;

  useEffect(() => {
    const subscription = subscribe(
      (incoming) => {
        setFeedLive(true);
        // Newest first in the UI; the RPC hands them to us oldest first.
        setEvents((current) => [...incoming].reverse().concat(current).slice(0, 50));

        // The events *are* the state change, so let them drive the refresh rather than
        // polling contract storage on a second, independent timer.
        void refreshCampaign();
        const address = connectionRef.current?.address;
        if (address) void refreshAccount(address);

        setFlash(true);
        setTimeout(() => setFlash(false), 1_200);
      },
      () => setFeedLive(false),
    );
    return subscription.stop;
  }, [refreshCampaign, refreshAccount]);

  // ------------------------------------------------------------------- wallets

  const openPicker = async () => {
    setError(null);
    try {
      setWallets(await listWallets());
    } catch {
      // Show whatever we already have rather than blocking the modal on a refresh.
    }
    setPickerOpen(true);
  };

  const onSelectWallet = async (wallet: ISupportedWallet) => {
    setConnecting(wallet.id);
    setError(null);
    try {
      setConnection(await connect(wallet));
      setPickerOpen(false);
    } catch (e) {
      setError(e instanceof AppError ? e : fromRpcError(e));
      setPickerOpen(false);
    } finally {
      setConnecting(null);
    }
  };

  const onDisconnect = async () => {
    await disconnect();
    setConnection(null);
    setTx({ phase: 'idle' });
  };

  // -------------------------------------------------------------------- writes

  /**
   * Runs one contract write, tracking which phase it reached so a failure can be reported
   * against the step that actually broke.
   */
  const run = async (
    call: (signer: Signer, onPhase: (state: TxState) => void) => Promise<string>,
  ) => {
    if (!connection) return;
    setError(null);

    let reached: TxPhase = 'simulating';
    let hash: string | undefined;

    const signer: Signer = {
      address: connection.address,
      sign: (xdr) => sign(xdr, connection),
    };

    try {
      await call(signer, (state) => {
        reached = state.phase;
        hash = state.hash ?? hash;
        setTx(state);
      });
      void refreshCampaign();
      void refreshAccount(connection.address);
    } catch (e) {
      const appError = e instanceof AppError ? e : fromRpcError(e);
      setTx({ phase: 'failed', failedAt: reached, hash, error: appError });
      setError(appError);
    }
  };

  const onContribute = async (amount: bigint) => {
    // Catching this here — before anything is built or signed — is what turns a cryptic
    // simulation failure into an error the user can act on.
    if (spendable && amount + FEE_BUFFER > spendable.spendable) {
      const locked = spendable.balance - spendable.spendable;
      setError(
        new AppError(
          'INSUFFICIENT_BALANCE',
          'Not enough XLM',
          `You tried to contribute ${formatXlm(amount)} XLM but can only spend ${formatXlm(
            spendable.spendable - FEE_BUFFER,
          )} XLM. Your balance is ${formatXlm(spendable.balance)} XLM, of which ${formatXlm(
            locked,
          )} XLM is locked as the account's minimum reserve, and 1 XLM is kept back for the network fee.`,
          { hint: 'Lower the amount, or top your testnet account up with Friendbot.' },
        ),
      );
      return;
    }
    await run((signer, onPhase) => contribute(signer, amount, onPhase));
  };

  const onRefund = () => run(refund);
  const onWithdraw = () => run(withdraw);

  // ---------------------------------------------------------------------- view

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar__brand">
          <span className="topbar__mark" aria-hidden>
            ✦
          </span>
          <div>
            <strong>Stellar Crowdfund</strong>
            <span className="topbar__net">Testnet</span>
          </div>
        </div>

        <div className="topbar__right">
          <a
            className="topbar__contract"
            href={contractUrl(CONTRACT_ID)}
            target="_blank"
            rel="noreferrer"
            title={CONTRACT_ID}
          >
            {shortenAddress(CONTRACT_ID, 6, 6)} ↗
          </a>

          {connection ? (
            <div className="account">
              <span className="account__wallet">{connection.walletName}</span>
              <code className="account__address">{shortenAddress(connection.address, 4, 4)}</code>
              <button className="btn btn--small" onClick={onDisconnect}>
                Disconnect
              </button>
            </div>
          ) : (
            <button className="btn btn--primary btn--small" onClick={openPicker}>
              Connect wallet
            </button>
          )}
        </div>
      </header>

      <main className="main">
        {Math.abs(clockSkew) > 60 && <ClockNotice skew={clockSkew} />}
        {error && <ErrorBanner error={error} onDismiss={() => setError(null)} />}

        <div className="grid">
          <div className="col">
            {campaign ? (
              <CampaignCard campaign={campaign} justUpdated={flash} />
            ) : (
              <section className="card campaign campaign--loading">
                <p>Reading the campaign from the contract…</p>
              </section>
            )}

            {campaign &&
              (connection ? (
                <ContributeForm
                  campaign={campaign}
                  spendable={spendable}
                  myContribution={myContribution}
                  busy={busy}
                  onContribute={onContribute}
                  onRefund={onRefund}
                  onWithdraw={onWithdraw}
                  isOwner={connection.address === campaign.owner}
                />
              ) : (
                <section className="card connect-cta">
                  <h2>Back this campaign</h2>
                  <p>
                    Connect a Stellar wallet to contribute. The campaign accepts real testnet
                    XLM — every contribution is a signed call to the contract.
                  </p>
                  <button className="btn btn--primary" onClick={openPicker}>
                    Connect wallet
                  </button>
                </section>
              ))}

            <TxStatus tx={tx} onDismiss={() => setTx({ phase: 'idle' })} />
          </div>

          <div className="col">
            <EventFeed events={events} connected={connection?.address} live={feedLive} />
          </div>
        </div>
      </main>

      {pickerOpen && (
        <WalletPicker
          wallets={wallets}
          busyId={connecting}
          onSelect={onSelectWallet}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
};
