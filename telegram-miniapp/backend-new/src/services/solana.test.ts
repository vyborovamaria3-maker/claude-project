import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hasExpectedMemoInstruction, type RpcTransaction } from './solana';

const memo = 'sub_0123456789abcdef0123456789abcdef0123456789abcdef';
const memoV2Program = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const memoV1Program = 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo';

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

  it('accepts an exact memo parsed from the legacy Memo program', () => {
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
});
