import { STROOPS_PER_XLM } from './config';

/** `"12.5"` → `125000000n`. Throws on anything that is not a usable amount. */
export const xlmToStroops = (input: string): bigint => {
  const trimmed = input.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(trimmed)) {
    throw new Error('Enter a positive amount with at most 7 decimal places.');
  }
  const [whole, fraction = ''] = trimmed.split('.');
  const stroops = BigInt(whole) * STROOPS_PER_XLM + BigInt(fraction.padEnd(7, '0'));
  if (stroops <= 0n) throw new Error('Enter an amount greater than zero.');
  return stroops;
};

/** `125000000n` → `"12.5"`. Trailing zeros are dropped; `maxDecimals` caps the tail. */
export const stroopsToXlm = (stroops: bigint, maxDecimals = 7): string => {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_XLM;
  const fraction = (abs % STROOPS_PER_XLM).toString().padStart(7, '0').slice(0, maxDecimals);
  const trimmed = fraction.replace(/0+$/, '');
  const body = trimmed ? `${whole}.${trimmed}` : whole.toString();
  return negative ? `-${body}` : body;
};

/** Same as `stroopsToXlm`, with thousands separators for display. */
export const formatXlm = (stroops: bigint, maxDecimals = 2): string => {
  const asString = stroopsToXlm(stroops, maxDecimals);
  const [whole, fraction] = asString.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction ? `${grouped}.${fraction}` : grouped;
};

export const shortenAddress = (address: string, lead = 4, tail = 4): string =>
  address.length <= lead + tail ? address : `${address.slice(0, lead)}…${address.slice(-tail)}`;

/** `1791546262` → `"in 89 days"` / `"3 hours ago"`. */
export const relativeTime = (unixSeconds: number): string => {
  const deltaSeconds = unixSeconds - Math.floor(Date.now() / 1000);
  const future = deltaSeconds > 0;
  const abs = Math.abs(deltaSeconds);

  const units: [number, Intl.RelativeTimeFormatUnit][] = [
    [60, 'second'],
    [3600, 'minute'],
    [86400, 'hour'],
    [Infinity, 'day'],
  ];
  const divisors = [1, 60, 3600, 86400];

  let index = units.findIndex(([limit]) => abs < limit);
  if (index === -1) index = units.length - 1;

  const value = Math.round(abs / divisors[index]);
  const unit = units[index][1];
  const plural = value === 1 ? unit : `${unit}s`;
  return future ? `in ${value} ${plural}` : `${value} ${plural} ago`;
};

export const percent = (raised: bigint, goal: bigint): number => {
  if (goal <= 0n) return 0;
  // Scale before dividing so integer division does not floor the whole thing to 0.
  return Number((raised * 10_000n) / goal) / 100;
};
