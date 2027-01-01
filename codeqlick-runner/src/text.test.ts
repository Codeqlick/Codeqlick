import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanLine, cleanTail, describeError } from './text.ts';

describe('text from outside', () => {
  it('removes control, bidirectional and zero-width characters, keeping line feeds', () => {
    const dirty = 'a\u0000b\u001b[31mred\u202Eevil\u200Bx\u2066y\uFEFFz\r\nnext\tline\u0085';
    assert.equal(cleanTail(dirty, 1000), 'ab[31mredevilxyz\nnext\tline');
  });

  it('keeps the END of an output and the START of an error', () => {
    assert.equal(cleanTail('0123456789', 4), '6789');
    assert.equal(cleanLine('0123456789', 4), '0123');
    assert.equal(cleanLine('a\n b \t c', 100), 'a b c');
  });

  it('describes an error with its cause', () => {
    assert.equal(describeError(new Error('outer', { cause: new Error('inner') })), 'outer: inner');
    assert.equal(describeError('plain'), 'plain');
  });
});
