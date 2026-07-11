import { AppError } from '../errors';

/** Human labels for each failure the app knows how to produce. */
const KIND_LABEL: Record<AppError['kind'], string> = {
  WALLET_NOT_FOUND: 'Wallet not found',
  USER_REJECTED: 'Rejected in wallet',
  INSUFFICIENT_BALANCE: 'Insufficient balance',
  WRONG_NETWORK: 'Wrong network',
  ACCOUNT_NOT_FUNDED: 'Account not funded',
  CONTRACT_ERROR: 'Contract error',
  INVALID_INPUT: 'Invalid input',
  NETWORK_ERROR: 'Network error',
  UNKNOWN: 'Error',
};

export const ErrorBanner = ({
  error,
  onDismiss,
}: {
  error: AppError;
  onDismiss: () => void;
}) => (
  <div className={`banner banner--${error.kind.toLowerCase()}`} role="alert">
    <div className="banner__body">
      <div className="banner__head">
        <span className="banner__tag">{KIND_LABEL[error.kind]}</span>
        <strong>{error.title}</strong>
      </div>
      <p className="banner__message">{error.message}</p>
      {error.hint && <p className="banner__hint">{error.hint}</p>}
      {error.action && (
        <a className="banner__action" href={error.action.href} target="_blank" rel="noreferrer">
          {error.action.label} ↗
        </a>
      )}
    </div>
    <button className="banner__close" onClick={onDismiss} aria-label="Dismiss">
      ×
    </button>
  </div>
);
