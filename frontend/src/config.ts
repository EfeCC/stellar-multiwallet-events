/**
 * Network + contract configuration.
 *
 * The defaults point at the campaign this repo already deployed to testnet, so the app
 * runs with no setup. Override any of them in `.env` (see `.env.example`) to point the
 * frontend at your own deployment.
 */

// `?? {}` keeps this module importable outside Vite (the error-mapping tests run under
// plain Node, where `import.meta.env` does not exist).
const env: Partial<ImportMetaEnv> = import.meta.env ?? {};

export const CONTRACT_ID =
  env.VITE_CONTRACT_ID || 'CC3HP3DE7W4KGMWEUCTETYA3GCRNDQSKJ32O36GNW77TVQHO6ONQTGLS';

/** Stellar Asset Contract for native XLM on testnet — the asset the campaign raises. */
export const NATIVE_TOKEN_ID =
  env.VITE_NATIVE_TOKEN_ID || 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

export const RPC_URL = env.VITE_RPC_URL || 'https://soroban-testnet.stellar.org';
export const HORIZON_URL = env.VITE_HORIZON_URL || 'https://horizon-testnet.stellar.org';
export const NETWORK_PASSPHRASE =
  env.VITE_NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015';
export const EXPLORER_BASE =
  env.VITE_EXPLORER_BASE || 'https://stellar.expert/explorer/testnet';

export const STROOPS_PER_XLM = 10_000_000n;

/** How often we ask the RPC for new contract events. */
export const EVENT_POLL_MS = 4_000;

/**
 * Stellar requires every account to hold a minimum XLM balance it cannot spend
 * (0.5 XLM base reserve × (2 + subentries)). We subtract it when working out how much a
 * contributor can actually send, otherwise the wallet would sign a transaction that is
 * guaranteed to fail.
 */
export const BASE_RESERVE_XLM = 0.5;

export const txUrl = (hash: string) => `${EXPLORER_BASE}/tx/${hash}`;
export const contractUrl = (id: string) => `${EXPLORER_BASE}/contract/${id}`;
export const accountUrl = (id: string) => `${EXPLORER_BASE}/account/${id}`;
