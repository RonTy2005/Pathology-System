import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RETENTION_MS, retentionDeadline, hasExpired } from './retention.mjs';

test('retention expires at exactly 90 elapsed days regardless of time zone', () => {
  const start = '2026-01-01T00:00:00Z';
  const deadline = Date.parse(start) + RETENTION_MS;
  assert.equal(retentionDeadline('2026-01-01T05:30:00+05:30'), deadline);
  assert.equal(hasExpired(start, deadline - 1), false);
  assert.equal(hasExpired(start, deadline), true);
});

test('invalid or absent dates are not given a guessed expiry', () => {
  for (const value of ['', null, 'not-a-date']) {
    assert.equal(retentionDeadline(value), null);
    assert.equal(hasExpired(value), false);
  }
});
