import { afterEach, describe, expect, it, vi } from "vitest";
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { findVerifiedSolanaPayment } from "./solana-pay";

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

function rawSolTransfer(includeReference = true, inner = false) {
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
    data: systemTransferData(1_000_000_000n),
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

function verifiedSolTransfer(inner = false) {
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
    meta: {
      err: null,
      innerInstructions: inner ? [{ index: 0, instructions: [parsedInstruction] }] : [],
    },
    transaction: {
      message: {
        accountKeys: [{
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

    expect(result).toBe(paymentSignature);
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

    expect(result).toBe(paymentSignature);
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
