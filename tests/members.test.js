import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchAllMembers, retryAfterMs, _resetMemberFetchState } from '../src/utils/members.js';

const rlError = () => Object.assign(new Error('Request with opcode 8 was rate limited. Retry after 17.42 seconds.'), { name: 'GatewayRateLimitError' });

function fakeGuild(results) {
  const cache = new Map([['a', {}], ['b', {}]]);
  let calls = 0;
  return {
    id: 'g', get calls() { return calls; },
    members: { cache, fetch: async () => { const r = results[calls++]; if (r instanceof Error) throw r; return cache; } },
  };
}

test('retryAfterMs reads the wait from the error', () => {
  assert.equal(retryAfterMs(rlError()), 17420);
  assert.equal(retryAfterMs({ data: { retry_after: 2 } }), 2000);
  assert.equal(retryAfterMs(new Error('nope')), null);
});

test('rate limit: waits and retries once, then reuses the fresh result', async () => {
  _resetMemberFetchState();
  const g = fakeGuild([rlError(), 'ok']);
  const waits = [];
  await fetchAllMembers(g, { wait: async ms => waits.push(ms) });
  assert.equal(g.calls, 2);
  assert.equal(waits[0], 17920);
  await fetchAllMembers(g);
  assert.equal(g.calls, 2); // served from cache
});

test('rate limit after an earlier full fetch falls back to the cache', async () => {
  _resetMemberFetchState();
  const g = fakeGuild(['ok', rlError()]);
  await fetchAllMembers(g);
  const r = await fetchAllMembers(g, { freshMs: 0 });
  assert.equal(r.size, 2);
});

test('concurrent calls share one request', async () => {
  _resetMemberFetchState();
  const g = fakeGuild(['ok']);
  await Promise.all([fetchAllMembers(g), fetchAllMembers(g)]);
  assert.equal(g.calls, 1);
});
