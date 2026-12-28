import {
  Connection,
  type FetchFn,
  Keypair,
  ParsedInstruction,
  PartiallyDecodedInstruction,
  PublicKey,
  SystemProgram,
} from "@solana/web3.js";

export const USDT_SOLANA_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

export type SolanaPaymentCurrency = "SOL" | "USDT";

function pow10(decimals: number): bigint {
  return 10n ** BigInt(decimals);
}

export function decimalToBaseUnits(value: string, decimals: number): number {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) {
    throw new Error("Subscription price is invalid");
  }

  const [whole, fraction = ""] = normalized.split(".");
  if (fraction.length > decimals) {
    throw new Error(`Subscription price has more than ${decimals} decimals`);
  }

  const base = BigInt(whole) * pow10(decimals);
  const fractional = BigInt((fraction + "0".repeat(decimals)).slice(0, decimals) || "0");
  const total = base + fractional;
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Subscription price is too large");
  }
  return Number(total);
}

export function baseUnitsToDecimal(amount: number, decimals: number): string {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error("Payment amount is invalid");
  }
  const raw = BigInt(amount);
  const divisor = pow10(decimals);
  const whole = raw / divisor;
  const fraction = (raw % divisor).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function generatePaymentReference(): string {
  return Keypair.generate().publicKey.toBase58();
}

export function validateRecipientWallet(value: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new Error("Recipient Solana wallet is not configured in admin");
  }
  return new PublicKey(normalized).toBase58();
}

export function buildSolanaPayUrl(input: {
  recipient: string;
  reference: string;
  currency: SolanaPaymentCurrency;
  totalAmount: number;
}): string {
  const decimals = input.currency === "SOL" ? 9 : 6;
  const amount = baseUnitsToDecimal(input.totalAmount, decimals);
  const params = new URLSearchParams({
    amount,
    reference: input.reference,
    label: "Solana Launcher Pro",
    message: "30-day Solana Launcher Pro subscription",
  });
  if (input.currency === "USDT") {
    params.set("spl-token", USDT_SOLANA_MINT);
  }
  return `solana:${input.recipient}?${params.toString()}`;
}

export function getSubscriptionRpcUrl(): string {
  return (
    process.env.SOLANA_RPC_URL?.trim() ||
    process.env.NEXT_PUBLIC_HELIUS_RPC_URL?.trim() ||
    process.env.NEXT_PUBLIC_RPC_URL?.trim() ||
    "https://api.mainnet-beta.solana.com"
  );
}

function isParsedInstruction(
  instruction: ParsedInstruction | PartiallyDecodedInstruction
): instruction is ParsedInstruction {
  return "parsed" in instruction;
}

function validateSolTransfer(
  instructions: Array<ParsedInstruction | PartiallyDecodedInstruction>,
  recipient: string,
  expectedLamports: bigint
): boolean {
  let received = 0n;
  for (const instruction of instructions) {
    if (!isParsedInstruction(instruction) || instruction.program !== "system") continue;
    const parsed = instruction.parsed as {
      type?: string;
      info?: { destination?: string; lamports?: number | string };
    };
    if (parsed.type !== "transfer" || parsed.info?.destination !== recipient) continue;
    if (parsed.info.lamports === undefined) continue;
    try {
      received += BigInt(String(parsed.info.lamports));
    } catch {
      continue;
    }
  }
  return received === expectedLamports;
}

function validateSolSettlement(
  transaction: NonNullable<Awaited<ReturnType<Connection["getParsedTransaction"]>>>,
  recipient: string,
  expectedLamports: bigint,
): boolean {
  const index = transaction.transaction.message.accountKeys.findIndex(
    key => key.pubkey.toBase58() === recipient,
  );
  if (index < 0 || !transaction.meta) return false;
  const before = transaction.meta.preBalances?.[index];
  const after = transaction.meta.postBalances?.[index];
  if (typeof before !== "number" || typeof after !== "number" ||
      !Number.isSafeInteger(before) || !Number.isSafeInteger(after) ||
      before < 0 || after < 0) return false;
  // The merchant must actually receive the full amount, not only appear
  // as the destination of a transfer instruction.
  return BigInt(after) - BigInt(before) === expectedLamports;
}

function validateUsdtTransfer(
  meta: NonNullable<Awaited<ReturnType<Connection["getParsedTransaction"]>>>["meta"],
  recipient: string,
  expectedAmount: bigint
): boolean {
  if (!meta) return false;
  if (!meta.preTokenBalances || !meta.postTokenBalances) return false;

  const preBalances = meta.preTokenBalances;
  const postBalances = meta.postTokenBalances;
  function total(balances: typeof preBalances): bigint | null {
    let result = 0n;
    const seen = new Set<number>();
    for (const balance of balances) {
      if (balance.mint !== USDT_SOLANA_MINT || balance.owner !== recipient) continue;
      if (seen.has(balance.accountIndex) || balance.uiTokenAmount.decimals !== 6 ||
          !/^\d+$/.test(balance.uiTokenAmount.amount)) return null;
      seen.add(balance.accountIndex);
      result += BigInt(balance.uiTokenAmount.amount);
    }
    return result;
  }

  // Include merchant accounts present only in pre-balances as well: a closed
  // or reassigned account must not disappear from the net settlement calculation.
  const before = total(preBalances);
  const after = total(postBalances);
  return before !== null && after !== null && after - before === expectedAmount;
}

const SPL_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

type RawAccountKey = PublicKey | string;
type RawCompiledInstruction = {
  programIdIndex: number;
  accounts?: number[];
  accountKeyIndexes?: number[];
  data: string | Uint8Array;
};
type RawSolanaTransaction = {
  transaction: {
    message: {
      accountKeys?: RawAccountKey[];
      staticAccountKeys?: RawAccountKey[];
      header?: {
        numRequiredSignatures: number;
        numReadonlySignedAccounts: number;
        numReadonlyUnsignedAccounts: number;
      };
      instructions?: RawCompiledInstruction[];
      compiledInstructions?: RawCompiledInstruction[];
    };
  };
  meta?: {
    err?: unknown;
    loadedAddresses?: {
      writable?: RawAccountKey[];
      readonly?: RawAccountKey[];
    } | null;
    innerInstructions?: Array<{ instructions: RawCompiledInstruction[] }> | null;
    postTokenBalances?: Array<{ accountIndex: number; mint: string; owner?: string }> | null;
  } | null;
};

function decodeBase58Bytes(value: string): Uint8Array | null {
  if (!value) return new Uint8Array();
  let decoded = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) return null;
    decoded = decoded * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (decoded > 0n) {
    bytes.push(Number(decoded & 0xffn));
    decoded >>= 8n;
  }
  bytes.reverse();
  let leadingZeroes = 0;
  while (leadingZeroes < value.length && value[leadingZeroes] === "1") leadingZeroes += 1;
  return new Uint8Array([...new Array(leadingZeroes).fill(0), ...bytes]);
}

function accountKeyToBase58(key: RawAccountKey | undefined): string | null {
  if (key instanceof PublicKey) return key.toBase58();
  return typeof key === "string" ? key : null;
}

/**
 * Solana Pay references must be read-only, non-signer accounts on the actual
 * transfer instruction. A reference in an unrelated instruction or merely in
 * the transaction account-key list is not sufficient.
 */
function hasReferenceOnMatchingTransferInstruction(
  raw: RawSolanaTransaction,
  reference: PublicKey,
  recipient: string,
  currency: SolanaPaymentCurrency,
  expectedAmount: bigint
): boolean {
  if (!raw.meta || raw.meta.err) return false;
  const message = raw.transaction.message;
  const staticKeys = message.staticAccountKeys ?? message.accountKeys ?? [];
  const loadedWritable = raw.meta.loadedAddresses?.writable ?? [];
  const loadedReadonly = raw.meta.loadedAddresses?.readonly ?? [];
  const accountKeys = [...staticKeys, ...loadedWritable, ...loadedReadonly];
  const referenceIndex = accountKeys.findIndex(
    (key) => accountKeyToBase58(key) === reference.toBase58()
  );
  if (referenceIndex < 0) return false;

  // Reference accounts must be read-only and non-signers.
  if (referenceIndex < staticKeys.length) {
    const header = message.header;
    if (!header || referenceIndex < header.numRequiredSignatures) return false;
    const firstReadonlyUnsigned = staticKeys.length - header.numReadonlyUnsignedAccounts;
    if (referenceIndex < firstReadonlyUnsigned) return false;
  } else if (referenceIndex < staticKeys.length + loadedWritable.length) {
    return false;
  }

  const instructions = [
    ...(message.compiledInstructions ?? message.instructions ?? []),
    ...(raw.meta.innerInstructions ?? []).flatMap((group) => group.instructions ?? []),
  ];

  const recipientIndex = accountKeys.findIndex((key) => accountKeyToBase58(key) === recipient);
  const merchantTokenAccounts = new Set(
    (raw.meta.postTokenBalances ?? [])
      .filter((balance) => balance.mint === USDT_SOLANA_MINT && balance.owner === recipient)
      .map((balance) => balance.accountIndex)
  );
  let matchedAmount = 0n;
  for (const instruction of instructions) {
    const accounts = instruction.accountKeyIndexes ?? instruction.accounts ?? [];
    if (!accounts.includes(referenceIndex)) continue;
    const program = accountKeyToBase58(accountKeys[instruction.programIdIndex]);
    const data = typeof instruction.data === "string"
      ? decodeBase58Bytes(instruction.data)
      : instruction.data;
    if (!data) continue;
    let amountOffset: number;
    if (currency === "SOL") {
      if (recipientIndex < 0 || program !== SystemProgram.programId.toBase58() ||
          data.length !== 12 || data[0] !== 2 || data[1] !== 0 ||
          data[2] !== 0 || data[3] !== 0 || accounts[1] !== recipientIndex) continue;
      amountOffset = 4;
    } else {
      if (program !== SPL_TOKEN_PROGRAM_ID) continue;
      if (data[0] === 3 && data.length === 9 && merchantTokenAccounts.has(accounts[1])) {
        amountOffset = 1;
      } else if (data[0] === 12 && data.length === 10 && data[9] === 6 &&
          accountKeyToBase58(accountKeys[accounts[1]]) === USDT_SOLANA_MINT &&
          merchantTokenAccounts.has(accounts[2])) {
        amountOffset = 1;
      } else {
        continue;
      }
    }
    // The referenced instruction itself must carry the expected payment,
    // not merely a zero-value or unrelated transfer in the same transaction.
    const amount = new DataView(data.buffer, data.byteOffset, data.byteLength)
      .getBigUint64(amountOffset, true);
    matchedAmount += amount;
  }
  return matchedAmount === expectedAmount;
}

export type VerifiedSolanaPayment = {
  signature: string;
  blockTime: number;
  slot: number;
};

export async function findVerifiedSolanaPayment(input: {
  rpcUrl: string;
  reference: string;
  recipient: string;
  currency: SolanaPaymentCurrency;
  totalAmount: number;
  createdAt: string;
  budget?: { maxPages: number; maxTransactions: number; timeoutMs: number; requireGenesisHash: string };
}): Promise<VerifiedSolanaPayment | null> {
  const reference = new PublicKey(input.reference);
  const recipient = new PublicKey(input.recipient).toBase58();
  if (!Number.isSafeInteger(input.totalAmount) || input.totalAmount <= 0) {
    throw new Error("Expected payment amount is invalid");
  }
  const expectedAmount = BigInt(input.totalAmount);
  const createdAfter = Math.floor(new Date(input.createdAt).getTime() / 1000) - 300;
  if (!Number.isFinite(createdAfter)) {
    throw new Error("Subscription order timestamp is invalid");
  }

  const budget = input.budget;
  if (budget && (!Number.isInteger(budget.maxPages) || budget.maxPages < 1 || budget.maxPages > 20 ||
      !Number.isInteger(budget.maxTransactions) || budget.maxTransactions < 1 || budget.maxTransactions > 40 ||
      !Number.isInteger(budget.timeoutMs) || budget.timeoutMs < 1 || budget.timeoutMs > 15000)) {
    throw new Error("Invalid verifier budget");
  }
  const deadline = budget && AbortSignal.timeout(budget.timeoutMs);
  const connection = new Connection(input.rpcUrl, budget ? {
    commitment: "finalized",
    disableRetryOnRateLimit: true,
    fetch: (async (url, opts) => {
      deadline?.throwIfAborted();
      // Never forward the configured RPC key to a redirected endpoint.
      const response = await globalThis.fetch(url as unknown as string, {
        ...(opts as unknown as RequestInit), signal: deadline, redirect: "error",
      });
      return response as unknown as Awaited<ReturnType<FetchFn>>;
    }) as FetchFn,
  } : "finalized");
  if (budget && await connection.getGenesisHash() !== budget.requireGenesisHash) {
    throw new Error("Unexpected payment network");
  }
  const pageSize = 100;
  const maxPages = budget?.maxPages ?? 20;
  let transactionCount = 0;
  const seenCursors = new Set<string>();
  let before: string | undefined;

  for (let page = 0; page < maxPages; page += 1) {
    const signatures = await connection.getSignaturesForAddress(reference, {
      limit: pageSize,
      before,
    });
    if (signatures.length === 0) return null;

    let reachedOrderWindow = false;
    for (const signatureInfo of signatures) {
      // getSignaturesForAddress returns newest-first. Once the order's
      // allowed time window is crossed, every remaining page is older.
      if (signatureInfo.blockTime != null && signatureInfo.blockTime < createdAfter) {
        reachedOrderWindow = true;
        break;
      }
      if (signatureInfo.err || signatureInfo.confirmationStatus !== "finalized") continue;

      if (budget && ++transactionCount > budget.maxTransactions) {
        throw new Error("Verifier scan budget exceeded");
      }
      deadline?.throwIfAborted();
      const rawTransaction = await connection.getTransaction(signatureInfo.signature, {
        commitment: "finalized",
        maxSupportedTransactionVersion: 0,
      });
      if (!rawTransaction || rawTransaction.meta?.err) continue;
      if (!hasReferenceOnMatchingTransferInstruction(
        rawTransaction as unknown as RawSolanaTransaction,
        reference,
        recipient,
        input.currency,
        expectedAmount
      )) continue;

      const transaction = await connection.getParsedTransaction(signatureInfo.signature, {
        commitment: "finalized",
        maxSupportedTransactionVersion: 0,
      });
      if (!transaction?.meta || transaction.meta.err) continue;
      const blockTime = transaction.blockTime ?? signatureInfo.blockTime;
      const slot = transaction.slot;
      if (blockTime == null || !Number.isSafeInteger(blockTime) || blockTime < createdAfter ||
          !Number.isSafeInteger(slot) || slot < 0) continue;

      const valid =
        input.currency === "SOL"
          ? validateSolTransfer(
              [
                ...transaction.transaction.message.instructions,
                ...(transaction.meta?.innerInstructions ?? []).flatMap(
                  (group) => group.instructions
                ),
              ],
              recipient,
              expectedAmount
            ) && validateSolSettlement(transaction, recipient, expectedAmount)
          : validateUsdtTransfer(transaction.meta, recipient, expectedAmount);

      if (valid) return { signature: signatureInfo.signature, blockTime, slot };
    }

    if (reachedOrderWindow || signatures.length < pageSize) return null;

    const nextBefore = signatures[signatures.length - 1]?.signature;
    if (!nextBefore || seenCursors.has(nextBefore)) return null;
    seenCursors.add(nextBefore);
    before = nextBefore;
  }

  // Bound RPC work if a reference account has an unusually large history.
  // Never claim a payment was absent merely because the newest page was full.
  if (budget) throw new Error("Verifier scan budget exceeded");
  return null;
}
