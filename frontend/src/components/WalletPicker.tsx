import { ISupportedWallet } from '@creit.tech/stellar-wallets-kit';

/**
 * The wallet chooser. Every wallet StellarWalletsKit supports is listed, installed or not —
 * an uninstalled one stays visible but is marked and links to its download page, which is
 * far more useful than hiding it and leaving the user wondering where their wallet went.
 */
export const WalletPicker = ({
  wallets,
  busyId,
  onSelect,
  onClose,
}: {
  wallets: ISupportedWallet[];
  busyId: string | null;
  onSelect: (wallet: ISupportedWallet) => void;
  onClose: () => void;
}) => {
  const available = wallets.filter((w) => w.isAvailable);
  const missing = wallets.filter((w) => !w.isAvailable);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Connect a wallet"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal__head">
          <div>
            <h2>Connect a wallet</h2>
            <p className="modal__sub">
              {available.length} of {wallets.length} wallets detected in this browser
            </p>
          </div>
          <button className="modal__close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        <ul className="wallets">
          {[...available, ...missing].map((wallet) => (
            <li key={wallet.id}>
              <button
                className="wallet"
                onClick={() => onSelect(wallet)}
                disabled={busyId !== null}
                data-available={wallet.isAvailable}
              >
                <img className="wallet__icon" src={wallet.icon} alt="" aria-hidden />
                <span className="wallet__name">{wallet.name}</span>
                {busyId === wallet.id ? (
                  <span className="wallet__state wallet__state--busy">Connecting…</span>
                ) : wallet.isAvailable ? (
                  <span className="wallet__state wallet__state--ready">Detected</span>
                ) : (
                  <span className="wallet__state wallet__state--missing">Not installed</span>
                )}
              </button>
            </li>
          ))}
        </ul>

        <footer className="modal__foot">
          Wallets are provided by{' '}
          <a href="https://github.com/Creit-Tech/Stellar-Wallets-Kit" target="_blank" rel="noreferrer">
            StellarWalletsKit
          </a>
          . This app runs on Testnet.
        </footer>
      </div>
    </div>
  );
};
