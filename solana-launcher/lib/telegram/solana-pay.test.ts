import { afterEach, describe, expect, it, vi } from "vitest";
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  baseUnitsToDecimal, buildSolanaPayUrl, decimalToBaseUnits,
  findVerifiedSolanaPayment, generatePaymentReference, validateRecipientWallet, USDT_SOLANA_MINT,
} from "./solana-pay";

afterEach(() => {
  vi.restoreAllMocks();
});

const reference = Keypair.fromSeed(new Uint8Array(32).fill(7)).publicKey.toBase58();
const recipient = Keypair.fromSeed(new Uint8Array(32).fill(8)).publicKey.toBase58();
const payer = Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey;
const paymentSignature = "payment-signature";
const memoProgram = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

function encodeBase58(bytes: Uint8Array): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let encoded = "";
  while (value > 0n) {
    const remainder = Number(value % 58n);
    encoded = alphabet[remainder] + encoded;
    value /= 58n;
  }
  let leadingZeroes = 0;
  while (leadingZeroes < bytes.length && bytes[leadingZeroes] === 0) leadingZeroes += 1;
  return "1".repeat(leadingZeroes) + encoded;
}

function systemTransferData(lamports: bigint): string {
  const data = new Uint8Array(12);
  data[0] = 2; // SystemInstruction::Transfer, little-endian u32
  for (let index = 0; index < 8; index += 1) {
    data[4 + index] = Number(lamports & 0xffn);
    lamports >>= 8n;
  }
  return encodeBase58(data);
}

function signatureInfo(signature: string, blockTime: number) {
  return {
    signature,
    slot: 1,
    err: null,
    memo: null,
    blockTime,
    confirmationStatus: "finalized" as const,
  };
}

function rawSolTransfer(includeReference = true, inner = false, amount = 1_000_000_000n) {
  const accountKeys = [
    payer,
    new PublicKey(recipient),
    new PublicKey(reference),
    SystemProgram.programId,
    memoProgram,
  ];
  const transfer = {
    programIdIndex: 3,
    accounts: includeReference ? [0, 1, 2] : [0, 1],
    data: systemTransferData(amount),
  };
  const unrelatedReferenceInstruction = {
    programIdIndex: 4,
    accounts: [2],
    data: encodeBase58(Buffer.from("unrelated", "utf8")),
  };
  return {
    transaction: {
      message: {
        accountKeys,
        header: {
          numRequiredSignatures: 1,
          numReadonlySignedAccounts: 0,
          numReadonlyUnsignedAccounts: 3,
        },
        instructions: inner
          ? [unrelatedReferenceInstruction]
          : [transfer, ...(includeReference ? [] : [unrelatedReferenceInstruction])],
      },
    },
    meta: {
      err: null,
      loadedAddresses: { writable: [], readonly: [] },
      innerInstructions: inner ? [{ index: 0, instructions: [transfer] }] : [],
    },
  } as never;
}

function verifiedSolTransfer(inner = false, netCredit = 1_000_000_000) {
  const parsedInstruction = {
    program: "system",
    programId: SystemProgram.programId,
    parsed: {
      type: "transfer",
      info: { destination: recipient, lamports: 1_000_000_000 },
    },
  };
  return {
    blockTime: Math.floor(Date.now() / 1000),
    slot: 1,
    meta: {
      err: null,
      preBalances: [2_000_000_000, 0],
      postBalances: [2_000_000_000 + netCredit, 0],
      innerInstructions: inner ? [{ index: 0, instructions: [parsedInstruction] }] : [],
    },
    transaction: {
      message: {
        accountKeys: [{
          pubkey: new PublicKey(recipient),
          signer: false,
          writable: true,
        }, {
          pubkey: new PublicKey(reference),
          signer: false,
          writable: false,
        }],
        instructions: inner ? [] : [parsedInstruction],
      },
    },
  } as never;
}

function request(createdAt: string) {
  return {
    rpcUrl: "https://rpc.example.invalid",
    reference,
    recipient,
    currency: "SOL" as const,
    totalAmount: 1_000_000_000,
    createdAt,
  };
}

describe("findVerifiedSolanaPayment signature pagination and reference binding", () => {
  it("finds a finalized payment beyond the newest 100 signatures", async () => {
    const now = Math.floor(Date.now() / 1000);
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      signatureInfo(`filler-${index}`, now)
    );
    const secondPage = [signatureInfo(paymentSignature, now)];

    const signaturesSpy = vi.spyOn(Connection.prototype, "getSignaturesForAddress")
      .mockResolvedValueOnce(firstPage as never)
      .mockResolvedValueOnce(secondPage as never);
    vi.spyOn(Connection.prototype, "getTransaction").mockImplementation(
      async (signature) => signature === paymentSignature ? rawSolTransfer() : null
    );
    vi.spyOn(Connection.prototype, "getParsedTransaction").mockImplementation(
      async (signature) => signature === paymentSignature ? verifiedSolTransfer() : null
    );

    const result = await findVerifiedSolanaPayment(request(new Date((now - 60) * 1000).toISOString()));

    expect(result).toEqual(expect.objectContaining({ signature: paymentSignature, blockTime: expect.any(Number), slot: 1 }));
    expect(signaturesSpy).toHaveBeenCalledTimes(2);
    expect(signaturesSpy.mock.calls[1][1]?.before).toBe("filler-99");
  });

  it("stops scanning once signatures cross the order creation window", async () => {
    const now = Math.floor(Date.now() / 1000);
    const createdAt = new Date((now - 60) * 1000).toISOString();
    const createdAfter = Math.floor(new Date(createdAt).getTime() / 1000) - 300;
    const page = Array.from({ length: 100 }, (_, index) =>
      signatureInfo(`filler-${index}`, index === 99 ? createdAfter - 1 : now)
    );

    const signaturesSpy = vi.spyOn(Connection.prototype, "getSignaturesForAddress")
      .mockResolvedValueOnce(page as never);
    vi.spyOn(Connection.prototype, "getTransaction").mockResolvedValue(null);

    const result = await findVerifiedSolanaPayment(request(createdAt));

    expect(result).toBeNull();
    expect(signaturesSpy).toHaveBeenCalledTimes(1);
  });

  it("accepts a finalized SOL transfer represented in inner instructions", async () => {
    const now = Math.floor(Date.now() / 1000);
    vi.spyOn(Connection.prototype, "getSignaturesForAddress")
      .mockResolvedValueOnce([signatureInfo(paymentSignature, now)] as never);
    vi.spyOn(Connection.prototype, "getTransaction").mockResolvedValue(rawSolTransfer(true, true));
    vi.spyOn(Connection.prototype, "getParsedTransaction").mockResolvedValue(verifiedSolTransfer(true));

    const result = await findVerifiedSolanaPayment(request(new Date((now - 60) * 1000).toISOString()));

    expect(result).toEqual(expect.objectContaining({ signature: paymentSignature, blockTime: expect.any(Number), slot: 1 }));
  });

  it("rejects a reference that appears in another instruction but not the matching transfer", async () => {
    const now = Math.floor(Date.now() / 1000);
    vi.spyOn(Connection.prototype, "getSignaturesForAddress")
      .mockResolvedValueOnce([signatureInfo(paymentSignature, now)] as never);
    vi.spyOn(Connection.prototype, "getTransaction").mockResolvedValue(rawSolTransfer(false));
    vi.spyOn(Connection.prototype, "getParsedTransaction").mockResolvedValue(verifiedSolTransfer());

    const result = await findVerifiedSolanaPayment(request(new Date((now - 60) * 1000).toISOString()));

    expect(result).toBeNull();
  });

  it("stops safely if an RPC provider repeats the same pagination cursor", async () => {
    const now = Math.floor(Date.now() / 1000);
    const page = Array.from({ length: 100 }, (_, index) =>
      signatureInfo(`filler-${index}`, now)
    );

    const signaturesSpy = vi.spyOn(Connection.prototype, "getSignaturesForAddress")
      .mockResolvedValueOnce(page as never)
      .mockResolvedValueOnce(page as never);
    vi.spyOn(Connection.prototype, "getTransaction").mockResolvedValue(null);

    const result = await findVerifiedSolanaPayment(request(new Date((now - 60) * 1000).toISOString()));

    expect(result).toBeNull();
    expect(signaturesSpy).toHaveBeenCalledTimes(2);
  });
});

const RECIPIENT = "11111111111111111111111111111111";

describe("Solana Pay amount conversion", () => {
  it("converts SOL and USDT decimal prices without floating-point rounding", () => {
    expect(decimalToBaseUnits("0.125", 9)).toBe(125_000_000);
    expect(decimalToBaseUnits("12.345678", 6)).toBe(12_345_678);
    expect(decimalToBaseUnits("1", 9)).toBe(1_000_000_000);
  });

  it("formats base units without losing precision or trailing zeroes", () => {
    expect(baseUnitsToDecimal(125_000_000, 9)).toBe("0.125");
    expect(baseUnitsToDecimal(12_345_600, 6)).toBe("12.3456");
    expect(baseUnitsToDecimal(1_000_000_000, 9)).toBe("1");
  });

  it.each(["-1", "+1", "1e-3", "1.0000000001", "1,25", ""])(
    "rejects malformed or over-precision prices: %s",
    (value) => {
      expect(() => decimalToBaseUnits(value, 9)).toThrow();
    }
  );

  it("rejects unsafe integer amounts when formatting", () => {
    expect(() => baseUnitsToDecimal(Number.MAX_SAFE_INTEGER + 1, 9)).toThrow(
      "Payment amount is invalid"
    );
    expect(() => baseUnitsToDecimal(-1, 9)).toThrow("Payment amount is invalid");
  });
});

describe("Solana Pay request construction", () => {
  it("normalizes a valid recipient wallet", () => {
    expect(validateRecipientWallet(RECIPIENT)).toBe(RECIPIENT);
  });

  it("rejects missing and malformed recipient wallets", () => {
    expect(() => validateRecipientWallet("  ")).toThrow(
      "Recipient Solana wallet is not configured in admin"
    );
    expect(() => validateRecipientWallet("not-a-wallet")).toThrow();
  });

  it("generates a valid unique reference public key", () => {
    const first = generatePaymentReference();
    const second = generatePaymentReference();
    expect(validateRecipientWallet(first)).toBe(first);
    expect(second).not.toBe(first);
  });

  it("builds exact SOL and USDT payment URLs", () => {
    const sol = new URL(
      buildSolanaPayUrl({
        recipient: RECIPIENT,
        reference: RECIPIENT,
        currency: "SOL",
        totalAmount: 250_000_000,
      })
    );
    expect(sol.protocol).toBe("solana:");
    expect(sol.pathname).toBe(RECIPIENT);
    expect(sol.searchParams.get("amount")).toBe("0.25");
    expect(sol.searchParams.get("reference")).toBe(RECIPIENT);
    expect(sol.searchParams.has("spl-token")).toBe(false);

    const usdt = new URL(
      buildSolanaPayUrl({
        recipient: RECIPIENT,
        reference: RECIPIENT,
        currency: "USDT",
        totalAmount: 50_000_000,
      })
    );
    expect(usdt.searchParams.get("amount")).toBe("50");
    expect(usdt.searchParams.get("spl-token")).toBe(
      "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"
    );
  });
});


describe("finalized payment evidence", () => {
  function mockSignature(now: number) {
    vi.spyOn(Connection.prototype, "getSignaturesForAddress")
      .mockResolvedValueOnce([signatureInfo(paymentSignature, now)] as never);
  }

  it("accepts version-0 compiled instruction bytes and account indexes", async () => {
    const now = Math.floor(Date.now() / 1000);
    mockSignature(now);
    const data = new Uint8Array(12);
    data[0] = 2;
    new DataView(data.buffer).setBigUint64(4, 1_000_000_000n, true);
    vi.spyOn(Connection.prototype, "getTransaction").mockResolvedValue({
      transaction: { message: {
        staticAccountKeys: [payer, new PublicKey(recipient), SystemProgram.programId],
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
        compiledInstructions: [{ programIdIndex: 2, accountKeyIndexes: [0, 1, 3], data }],
      } },
      meta: { err: null, loadedAddresses: { writable: [], readonly: [new PublicKey(reference)] } },
    } as never);
    vi.spyOn(Connection.prototype, "getParsedTransaction").mockResolvedValue(verifiedSolTransfer());
    expect(await findVerifiedSolanaPayment(request(new Date((now - 60) * 1000).toISOString())))
      .toEqual(expect.objectContaining({ signature: paymentSignature, blockTime: expect.any(Number), slot: 1 }));
  });

  it("rejects a reference bound to a transfer of the wrong amount", async () => {
    const now = Math.floor(Date.now() / 1000);
    mockSignature(now);
    vi.spyOn(Connection.prototype, "getTransaction").mockResolvedValue(rawSolTransfer(true, false, 0n));
    vi.spyOn(Connection.prototype, "getParsedTransaction").mockResolvedValue(verifiedSolTransfer());
    expect(await findVerifiedSolanaPayment(request(new Date((now - 60) * 1000).toISOString())))
      .toBeNull();
  });

  it("rejects a parsed transaction without execution metadata", async () => {
    const now = Math.floor(Date.now() / 1000);
    mockSignature(now);
    vi.spyOn(Connection.prototype, "getTransaction").mockResolvedValue(rawSolTransfer());
    vi.spyOn(Connection.prototype, "getParsedTransaction").mockResolvedValue({
      blockTime: now, meta: null, transaction: { message: { instructions: [] } },
    } as never);
    expect(await findVerifiedSolanaPayment(request(new Date((now - 60) * 1000).toISOString())))
      .toBeNull();
  });
});


describe("USDT finalized transfer evidence", () => {
  const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  const sourceAccount = Keypair.fromSeed(new Uint8Array(32).fill(10)).publicKey;
  const merchantAccount = Keypair.fromSeed(new Uint8Array(32).fill(11)).publicKey;
  const amount = 50_000_000;
  const fixtureNow = Math.floor(Date.now() / 1000);

  function fixture(options: {
    checked?: boolean;
    referenceIncluded?: boolean;
    mint?: string;
    owner?: string;
    decimals?: number;
    transferred?: number;
    balanceDelta?: number;
    finalized?: boolean;
  } = {}) {
    const {
      checked = true, referenceIncluded = true, mint = USDT_SOLANA_MINT,
      owner = recipient, decimals = 6, transferred = amount,
      balanceDelta = amount, finalized = true,
    } = options;
    const data = new Uint8Array(checked ? 10 : 9);
    data[0] = checked ? 12 : 3;
    new DataView(data.buffer).setBigUint64(1, BigInt(transferred), true);
    if (checked) data[9] = decimals;
    const accounts = checked ? [1, 3, 2, 0] : [1, 2, 0];
    if (referenceIncluded) accounts.push(4);
    const balance = {
      accountIndex: 2, mint, owner,
      uiTokenAmount: { amount: "100000000", decimals, uiAmount: null, uiAmountString: "" },
    };
    vi.spyOn(Connection.prototype, "getSignaturesForAddress").mockResolvedValueOnce([{
      ...signatureInfo(paymentSignature, fixtureNow),
      confirmationStatus: finalized ? "finalized" : "confirmed",
    }] as never);
    vi.spyOn(Connection.prototype, "getTransaction").mockResolvedValue({
      transaction: { message: {
        accountKeys: [
          payer, sourceAccount, merchantAccount, new PublicKey(mint),
          new PublicKey(reference), tokenProgram,
        ],
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 3 },
        instructions: [{ programIdIndex: 5, accounts, data: encodeBase58(data) }],
      } },
      meta: { err: null, postTokenBalances: [balance] },
    } as never);
    vi.spyOn(Connection.prototype, "getParsedTransaction").mockResolvedValue({
      blockTime: fixtureNow,
      slot: 1,
      transaction: { message: { instructions: [] } },
      meta: {
        err: null, preTokenBalances: [balance],
        postTokenBalances: [{
          ...balance,
          uiTokenAmount: { ...balance.uiTokenAmount, amount: String(100_000_000 + balanceDelta) },
        }],
      },
    } as never);
    return findVerifiedSolanaPayment({
      ...request(new Date((fixtureNow - 60) * 1000).toISOString()),
      currency: "USDT", totalAmount: amount,
    });
  }

  it.each([true, false])("accepts exact referenced SPL payment (checked=%s)", async (checked) => {
    expect(await fixture({ checked })).toEqual({ signature: paymentSignature, blockTime: fixtureNow, slot: 1 });
  });

  it.each([
    { referenceIncluded: false },
    { mint: SystemProgram.programId.toBase58() },
    { owner: payer.toBase58() },
    { decimals: 9 },
    { transferred: amount - 1 },
    { balanceDelta: amount - 1 },
    { balanceDelta: amount + 1 },
    { finalized: false },
  ])("rejects incomplete or mismatched payment evidence: %j", async (options) => {
    expect(await fixture(options)).toBeNull();
  });
});


describe("SOL net settlement evidence", () => {
  it.each([0, 999_999_999, 1_000_000_001])("rejects unexpected merchant net credit %s", async (netCredit) => {
    const now = Math.floor(Date.now() / 1000);
    vi.spyOn(Connection.prototype, "getSignaturesForAddress")
      .mockResolvedValueOnce([signatureInfo(paymentSignature, now)] as never);
    vi.spyOn(Connection.prototype, "getTransaction").mockResolvedValue(rawSolTransfer());
    vi.spyOn(Connection.prototype, "getParsedTransaction").mockResolvedValue(verifiedSolTransfer(false, netCredit));
    expect(await findVerifiedSolanaPayment(request(new Date((now - 60) * 1000).toISOString())))
      .toBeNull();
  });
});
