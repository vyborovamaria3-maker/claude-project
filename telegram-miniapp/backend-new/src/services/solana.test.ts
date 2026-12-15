import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hasExpectedMemoInstruction, type RpcTransaction } from './solana';

const memo = 'sub_0123456789abcdef0123456789abcdef0123456789abcdef';
const memoV2Program = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const memoV1Program = 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo';
const memoV4Program = 'Memo4c2pN8afCj432Lb7RMVKi9PbQnnW7ewFFaV3oAH';

function encodeBase58(bytes: Uint8Array): string {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let encoded = '';
  while (value > 0n) {
    const remainder = Number(value % 58n);
    encoded = alphabet[remainder] + encoded;
    value /= 58n;
  }
  let leadingZeroes = 0;
  while (leadingZeroes < bytes.length && bytes[leadingZeroes] === 0) leadingZeroes += 1;
  return '1'.repeat(leadingZeroes) + encoded;
}

function transaction(overrides: Partial<RpcTransaction> = {}): RpcTransaction {
  return {
    transaction: {
      message: {
        instructions: [],
      },
    },
    meta: {
      innerInstructions: [],
      logMessages: [],
    },
    ...overrides,
  };
}

describe('hasExpectedMemoInstruction', () => {
  it('accepts an exact memo parsed from the canonical Memo v2 program', () => {
    const tx = transaction({
      transaction: {
        message: {
          instructions: [{ programId: memoV2Program, program: 'spl-memo', parsed: memo }],
        },
      },
    });
    assert.equal(hasExpectedMemoInstruction(tx, memo), true);
  });

  it('accepts an exact memo parsed from the legacy Memo v1 program', () => {
    const tx = transaction({
      transaction: {
        message: {
          instructions: [{ programId: memoV1Program, program: 'spl-memo', parsed: memo }],
        },
      },
    });
    assert.equal(hasExpectedMemoInstruction(tx, memo), true);
  });

  it('accepts a canonical memo instruction in inner instructions', () => {
    const tx = transaction({
      meta: {
        innerInstructions: [{
          instructions: [{ programId: memoV2Program, program: 'spl-memo', parsed: memo }],
        }],
        logMessages: [],
      },
    });
    assert.equal(hasExpectedMemoInstruction(tx, memo), true);
  });

  it('accepts exact UTF-8 memo data encoded as base58 for Memo v4', () => {
    const tx = transaction({
      transaction: {
        message: {
          instructions: [{
            programId: memoV4Program,
            data: encodeBase58(Buffer.from(memo, 'utf8')),
          }],
        },
      },
    });
    assert.equal(hasExpectedMemoInstruction(tx, memo), true);
  });

  it('rejects the memo string when it appears only in transaction logs', () => {
    const tx = transaction({
      meta: {
        innerInstructions: [],
        logMessages: [`Program log: ${memo}`],
      },
    });
    assert.equal(hasExpectedMemoInstruction(tx, memo), false);
  });

  it('rejects the memo string in an instruction from another program', () => {
    const tx = transaction({
      transaction: {
        message: {
          instructions: [{ programId: '11111111111111111111111111111111', parsed: memo }],
        },
      },
    });
    assert.equal(hasExpectedMemoInstruction(tx, memo), false);
  });

  it('rejects substring and prefix matches', () => {
    const tx = transaction({
      transaction: {
        message: {
          instructions: [{ programId: memoV2Program, parsed: `prefix-${memo}-suffix` }],
        },
      },
    });
    assert.equal(hasExpectedMemoInstruction(tx, memo), false);
  });

  it('rejects a spoofed program label without the canonical program id', () => {
    const tx = transaction({
      transaction: {
        message: {
          instructions: [{ program: 'spl-memo', parsed: memo }],
        },
      },
    });
    assert.equal(hasExpectedMemoInstruction(tx, memo), false);
  });

  it('rejects a memo-like object instead of an exact parsed string', () => {
    const tx = transaction({
      transaction: {
        message: {
          instructions: [{ programId: memoV2Program, parsed: { memo } }],
        },
      },
    });
    assert.equal(hasExpectedMemoInstruction(tx, memo), false);
  });

  it('rejects invalid base58 data for a canonical Memo program', () => {
    const tx = transaction({
      transaction: {
        message: {
          instructions: [{ programId: memoV4Program, data: '0OIl-not-base58' }],
        },
      },
    });
    assert.equal(hasExpectedMemoInstruction(tx, memo), false);
  });

  it('rejects invalid UTF-8 in base58 memo data', () => {
    const tx = transaction({
      transaction: {
        message: {
          instructions: [{
            programId: memoV4Program,
            data: encodeBase58(new Uint8Array([0xff, 0xfe])),
          }],
        },
      },
    });
    assert.equal(hasExpectedMemoInstruction(tx, memo), false);
  });
});
