import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isPureNormalisation, undoNormalisation, withoutNormalisedPairs } from '../../src/inspect/separator-normalisation.ts';

describe('undoNormalisation', () => {
  test('removes each normaliser, with any quote style and spacing', () => {
    for (const call of ['.replaceAll(sep, "/")', ".replaceAll(path.sep, '/')", '.replaceAll( sep , `/` )', '.split(sep).join("/")', ".split(path.sep).join('/')", '.replace(/\\\\/g, "/")', '.replaceAll("\\\\", "/")']) {
      assert.equal(undoNormalisation(`x${call}`), 'x', call);
    }
  });
  test('reads posix calls as native ones', () => {
    assert.equal(undoNormalisation('posix.join(a)'), 'join(a)');
    assert.equal(undoNormalisation('path.posix.relative(a)'), 'path.relative(a)');
    assert.equal(undoNormalisation('posix.resolve(a)+posix.normalize(b)'), 'resolve(a)+normalize(b)');
  });
  test('leaves a different replacement alone', () => {
    assert.equal(undoNormalisation('x.replaceAll(sep, "-")'), 'x.replaceAll(sep,"-")');
  });
});

describe('isPureNormalisation', () => {
  test('is exact, whitespace aside', () => {
    assert.ok(isPureNormalisation('expect(a).to.eql(b);', 'expect( a.replaceAll(sep, "/") ).to.eql(b);'));
    assert.ok(!isPureNormalisation('expect(a).to.eql(b);', 'expect(a.replaceAll(sep, "/")).to.eql(c);'));
  });
});

describe('withoutNormalisedPairs', () => {
  test('pairs by order and keeps the rest', () => {
    const left = withoutNormalisedPairs(['f(a)', 'g(b)'], ['f(a.replaceAll(sep, "/"))', 'h(b)']);
    assert.deepEqual(left, { removed: ['g(b)'], added: ['h(b)'] });
  });
  test('an added line with no partner is kept', () => {
    assert.deepEqual(withoutNormalisedPairs([], ['f(a)']), { removed: [], added: ['f(a)'] });
  });
});
