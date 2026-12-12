// Standalone Docker build cannot import repository-level packages/contracts.
// Keep the byte-length invariant aligned with contracts/src/canonical-ids.ts.
// A public key shape or a literal mention is NOT an on-chain mint attestation.
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export const SOLANA_ADDRESS_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ADDRESS_LITERAL = /(?<![A-Za-z0-9_])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9_])/g;

export function isSolanaPublicKey(value: unknown): value is string {
  if (typeof value !== 'string' || !SOLANA_ADDRESS_REGEX.test(value)) return false;
  let number = 0n;
  for (const char of value) number = number * 58n + BigInt(BASE58.indexOf(char));
  let bytes = 0;
  while (number > 0n) { number >>= 8n; bytes++; }
  for (const char of value) { if (char !== '1') break; bytes++; }
  return bytes === 32;
}

export function addressLiterals(text: string): string[] {
  return [...new Set((text.match(ADDRESS_LITERAL) ?? []).filter(isSolanaPublicKey))];
}

export function mentionsAddress(text: string, address: string): boolean {
  return isSolanaPublicKey(address) && addressLiterals(text).includes(address);
}

export function partitionTokenMentions<T extends { id: string; text: string }>(
  address: string, addressRows: readonly T[], tickerRows: readonly T[],
): { exact: T[]; unverified: T[] } {
  if (!isSolanaPublicKey(address)) throw new TypeError('Invalid Solana public key');
  // Conflicting representations of the same post must not be promoted.
  const rows = new Map<string, T>();
  const conflicts = new Set<string>();
  for (const row of [...addressRows, ...tickerRows]) {
    const previous = rows.get(row.id);
    if (previous && previous.text !== row.text) conflicts.add(row.id);
    if (!previous) rows.set(row.id, row);
  }
  const exact: T[] = [], unverified: T[] = [];
  for (const row of rows.values()) {
    (mentionsAddress(row.text, address) && !conflicts.has(row.id) ? exact : unverified).push(row);
  }
  return { exact, unverified };
}

export function tokenSearchCacheInput(provider: string, address: string, ticker: string, pages: number, limit: number): string {
  if (!isSolanaPublicKey(address)) throw new TypeError('Invalid Solana public key');
  return JSON.stringify([provider, address, ticker.toLowerCase(), pages, limit, 'v4.0-exact']);
}
