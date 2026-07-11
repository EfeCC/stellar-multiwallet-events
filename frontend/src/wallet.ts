/**
 * Multi-wallet support via StellarWalletsKit.
 *
 * `allowAllModules()` gives us every wallet that needs no extra configuration — Freighter,
 * xBull, Albedo, Rabet, Lobstr, Hana, Klever, HOT. The kit tells us which of them are
 * actually reachable in this browser (`isAvailable`), which is what lets us fail with a
 * real "wallet not found" message instead of a stack trace.
 */

import {
  allowAllModules,
  ISupportedWallet,
  StellarWalletsKit,
  WalletNetwork,
} from '@creit.tech/stellar-wallets-kit';

import { NETWORK_PASSPHRASE } from './config';
import { AppError, fromWalletError } from './errors';

const STORAGE_KEY = 'crowdfund:wallet';

export interface Connection {
  walletId: string;
  walletName: string;
  address: string;
}

export const kit = new StellarWalletsKit({
  network: NETWORK_PASSPHRASE as WalletNetwork,
  modules: allowAllModules(),
});

/** Every wallet the kit knows about, flagged with whether it is installed here. */
export const listWallets = (): Promise<ISupportedWallet[]> => kit.getSupportedWallets();

/**
 * Connects to one wallet.
 *
 * Three things can go wrong and each gets its own error: the wallet isn't installed, the
 * user rejects the connection prompt, or the wallet is pointed at the wrong network.
 */
export const connect = async (wallet: ISupportedWallet): Promise<Connection> => {
  if (!wallet.isAvailable) {
    throw new AppError(
      'WALLET_NOT_FOUND',
      `${wallet.name} not found`,
      `${wallet.name} is not installed in this browser, so it cannot be connected.`,
      {
        hint: 'Install it, refresh this page, and connect again.',
        action: wallet.url ? { label: `Get ${wallet.name}`, href: wallet.url } : undefined,
      },
    );
  }

  kit.setWallet(wallet.id);

  let address: string;
  try {
    ({ address } = await kit.getAddress());
  } catch (e) {
    throw fromWalletError(e, { name: wallet.name, url: wallet.url });
  }

  await assertRightNetwork(wallet);

  const connection = { walletId: wallet.id, walletName: wallet.name, address };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(connection));
  return connection;
};

/**
 * Some wallets let the user sit on Mainnet while the dapp expects Testnet. Signing would
 * then produce a transaction the network rejects, so we stop before the popup opens.
 * Wallets that cannot report their network (Albedo, for one) are given the benefit of the
 * doubt — the signature simply fails later if they are wrong.
 */
const assertRightNetwork = async (wallet: ISupportedWallet): Promise<void> => {
  let networkPassphrase: string;
  try {
    ({ networkPassphrase } = await kit.getNetwork());
  } catch {
    return;
  }
  if (!networkPassphrase || networkPassphrase === NETWORK_PASSPHRASE) return;

  const on = networkPassphrase.startsWith('Public') ? 'Mainnet' : networkPassphrase;
  throw new AppError(
    'WRONG_NETWORK',
    'Wrong network',
    `${wallet.name} is set to ${on}, but this campaign lives on Stellar Testnet.`,
    { hint: `Switch ${wallet.name} to Testnet and connect again.` },
  );
};

export const disconnect = async (): Promise<void> => {
  localStorage.removeItem(STORAGE_KEY);
  try {
    await kit.disconnect();
  } catch {
    // Only the async wallets (WalletConnect and friends) hold a connection to tear down;
    // for the rest there is nothing to disconnect and the throw is meaningless.
  }
};

/**
 * Restores the previous session on reload. Returns null whenever that is not possible —
 * the wallet was uninstalled, the user revoked access, or nothing was stored.
 */
export const restore = async (): Promise<Connection | null> => {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (!stored) return null;

  let saved: Connection;
  try {
    saved = JSON.parse(stored);
  } catch {
    localStorage.removeItem(STORAGE_KEY);
    return null;
  }

  const wallet = (await listWallets()).find((w) => w.id === saved.walletId);
  if (!wallet?.isAvailable) {
    localStorage.removeItem(STORAGE_KEY);
    return null;
  }

  try {
    kit.setWallet(saved.walletId);
    // `skipRequestAccess` keeps the reload silent: if the user already granted access we
    // get the address back, and if they didn't we fall through to a normal disconnected state.
    const { address } = await kit.getAddress({ skipRequestAccess: true });
    return { ...saved, address };
  } catch {
    localStorage.removeItem(STORAGE_KEY);
    return null;
  }
};

/** Asks the connected wallet to sign; a rejection here is a `USER_REJECTED` AppError. */
export const sign = async (xdr: string, connection: Connection): Promise<string> => {
  try {
    const { signedTxXdr } = await kit.signTransaction(xdr, {
      address: connection.address,
      networkPassphrase: NETWORK_PASSPHRASE as WalletNetwork,
    });
    return signedTxXdr;
  } catch (e) {
    throw fromWalletError(e, { name: connection.walletName });
  }
};
