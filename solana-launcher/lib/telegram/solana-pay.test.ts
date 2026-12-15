import { afterEach, describe, expect, it, vi } from "vitest";
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { findVerifiedSolanaPayment } from "./solana-pay";

afterEach(() => {
  vi.restoreAllMocks();
});

const reference = Keypair.fromSeed(new Uint8Array(32).fill(7)).publicKey.toBase58();
const recipient = Keypair.fromSeed(new Uint8Array(32).fill(8)).publicKey.toBase58();
const paymentSignature = "payment-signature";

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

function verifiedSolTransfer() {
  return {
    blockTime: Math.floor(Date.now() / 1000),
    meta: { err: null },
    transaction: {
      message: {
        accountKeys: [{
          pubkey: new PublicKey(reference),
          signer: false,
          writable: false,
        }],
        instructions: [{
          program: "system",
          programId: SystemProgram.programId,
          parsed: {
            type: "transfer",
            info: { destination: recipient, lamports: 1_000_000_000 },
          },
        }],
      },
    },
  } as never;
}

describe("findVerifiedSolanaPayment signature pagination", () => {
  it("finds a finalized payment beyond the newest 100 signatures", async () => {
    const now = Math.floor(Date.now() / 1000);
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      signatureInfo(`filler-${index}`, now)
    );
    const secondPage = [signatureInfo(paymentSignature, now)];

    const signaturesSpy = vi.spyOn(Connection.prototype, "getSignaturesForAddress")
      .mockResolvedValueOnce(firstPage as never)
      .mockResolvedValueOnce(secondPage as never);
    vi.spyOn(Connection.prototype, "getParsedTransaction").mockImplementation(
      async (signature) => signature === paymentSignature ? verifiedSolTransfer() : null
    );

    const result = await findVerifiedSolanaPayment({
      rpcUrl: "https://rpc.example.invalid",
      reference,
      recipient,
      currency: "SOL",
      totalAmount: 1_000_000_000,
      createdAt: new Date((now - 60) * 1000).toISOString(),
    });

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
    vi.spyOn(Connection.prototype, "getParsedTransaction").mockResolvedValue(null);

    const result = await findVerifiedSolanaPayment({
      rpcUrl: "https://rpc.example.invalid",
      reference,
      recipient,
      currency: "SOL",
      totalAmount: 1_000_000_000,
      createdAt,
    });

    expect(result).toBeNull();
    expect(signaturesSpy).toHaveBeenCalledTimes(1);
  });


  it("accepts a finalized SOL transfer represented in inner instructions", async () => {
    const now = Math.floor(Date.now() / 1000);
    vi.spyOn(Connection.prototype, "getSignaturesForAddress")
      .mockResolvedValueOnce([signatureInfo(paymentSignature, now)] as never);
    vi.spyOn(Connection.prototype, "getParsedTransaction").mockResolvedValue({
      blockTime: now,
      meta: {
        err: null,
        innerInstructions: [{
          index: 0,
          instructions: [{
            program: "system",
            programId: SystemProgram.programId,
            parsed: {
              type: "transfer",
              info: { destination: recipient, lamports: 1_000_000_000 },
            },
          }],
        }],
      },
      transaction: {
        message: {
          accountKeys: [{
            pubkey: new PublicKey(reference),
            signer: false,
            writable: false,
          }],
          instructions: [],
        },
      },
    } as never);

    const result = await findVerifiedSolanaPayment({
      rpcUrl: "https://rpc.example.invalid",
      reference,
      recipient,
      currency: "SOL",
      totalAmount: 1_000_000_000,
      createdAt: new Date((now - 60) * 1000).toISOString(),
    });

    expect(result).toBe(paymentSignature);
  });

  it("stops safely if an RPC provider repeats the same pagination cursor", async () => {
    const now = Math.floor(Date.now() / 1000);
    const page = Array.from({ length: 100 }, (_, index) =>
      signatureInfo(`filler-${index}`, now)
    );

    const signaturesSpy = vi.spyOn(Connection.prototype, "getSignaturesForAddress")
      .mockResolvedValueOnce(page as never)
      .mockResolvedValueOnce(page as never);
    vi.spyOn(Connection.prototype, "getParsedTransaction").mockResolvedValue(null);

    const result = await findVerifiedSolanaPayment({
      rpcUrl: "https://rpc.example.invalid",
      reference,
      recipient,
      currency: "SOL",
      totalAmount: 1_000_000_000,
      createdAt: new Date((now - 60) * 1000).toISOString(),
    });

    expect(result).toBeNull();
    expect(signaturesSpy).toHaveBeenCalledTimes(2);
  });
});
