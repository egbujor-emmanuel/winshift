import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { hasStreamFailure, parseQuota, parseTirionResult } from '../../src/fix/result.ts';

import { QUOTA_LINE } from './fake.ts';

const OK = { schema_version: 1, session_id: 's-1', outcome: { status: 'completed' }, exit_code: 0, exit_classification: 'success', final_text: 'fixed it', usage: { turn: { estimated_usd_micros: 2500 } } };

describe('parseTirionResult', () => {
  test('reads the session, outcome, classification, final text and cost', () => {
    const parsed = parseTirionResult(JSON.stringify(OK));
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.result, { sessionId: 's-1', outcomeStatus: 'completed', exitClassification: 'success', exitCode: 0, finalText: 'fixed it', costMicros: 2500 });
  });

  test('a banner around the JSON object is tolerated', () => {
    const parsed = parseTirionResult(`starting\n${JSON.stringify(OK)}\nbye\n`);
    assert.ok(parsed.ok && parsed.result.sessionId === 's-1');
  });

  test('missing optional fields stay undefined; the final text is bounded', () => {
    const parsed = parseTirionResult(JSON.stringify({ session_id: 's', final_text: 'x'.repeat(50_000) }));
    assert.ok(parsed.ok);
    assert.equal(parsed.result.costMicros, undefined);
    assert.equal(parsed.result.exitClassification, undefined);
    assert.equal(parsed.result.finalText.length, 20_000);
  });

  test('wrong types are ignored, and what is not a Tirion result is refused with a reason', () => {
    const odd = parseTirionResult(JSON.stringify({ session_id: 's', usage: { turn: { estimated_usd_micros: 'lots' } }, outcome: 'ok' }));
    assert.ok(odd.ok && odd.result.costMicros === undefined && odd.result.outcomeStatus === undefined);
    for (const text of ['', 'not json', '[1,2]', '{"unrelated":true}', '{ broken', 'null', '}{']) {
      const parsed = parseTirionResult(text);
      assert.ok(!parsed.ok, text);
      assert.ok(parsed.detail.length > 0);
    }
  });
});

describe('parseQuota', () => {
  test('the exact quota line gives the wait and the local reset time as printed', () => {
    assert.deepEqual(parseQuota(`warning: something\n${QUOTA_LINE}\n`), { line: QUOTA_LINE, resetsIn: '1h 6m', resetsAt: '2026-12-21 20:10' });
  });

  test('a quota line without a time still counts; other text does not', () => {
    assert.deepEqual(parseQuota('error: quota exhausted; the stated reset has passed'), { line: 'error: quota exhausted; the stated reset has passed' });
    assert.equal(parseQuota('provider stream failed'), undefined);
    assert.equal(parseQuota(''), undefined);
  });

  test('a prefix before the message and CRLF line ends are fine', () => {
    const quota = parseQuota(`error: ${QUOTA_LINE}\r\nmore\r\n`);
    assert.equal(quota?.resetsAt, '2026-12-21 20:10');
    assert.equal(quota?.resetsIn, '1h 6m');
  });
});

test('hasStreamFailure finds the provider stream failure', () => {
  assert.ok(hasStreamFailure('error: provider stream failed: connection reset'));
  assert.ok(!hasStreamFailure('all fine'));
});
