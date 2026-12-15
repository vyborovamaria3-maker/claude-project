import { describe, expect, it } from "vitest";
import {
  baseUnitsToDecimal,
  buildSolanaPayUrl,
  decimalToBaseUnits,
  generatePaymentReference,
  validateRecipientWallet,
} from "./solana-pay";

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
