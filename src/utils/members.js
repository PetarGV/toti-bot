// One shared way to get every guild member. A full members.fetch() is a
// gateway opcode 8 request with a tight rate limit, so: reuse a recent full
// fetch (the GuildMembers intent keeps the cache current after that), share
// one in-flight request, and on a rate limit fall back to the cache or wait
// the requested time and try once more.
import { logger } from './logger.js';

const FRESH_MS = 30 * 60 * 1000;
const lastFull = new Map();   // guildId -> ms
const inFlight = new Map();   // guildId -> Promise

const sleep = ms => new Promise(r => setTimeout(r, ms));

export function retryAfterMs(err) {
  const s = err?.data?.retry_after ?? err?.retryAfter
    ?? Number.parseFloat(String(err?.message ?? '').match(/retry after ([\d.]+)/i)?.[1]);
  return Number.isFinite(Number(s)) && s != null ? Math.ceil(Number(s) * 1000) : null;
}

export const isRateLimit = err => /rate ?limit/i.test(String(err?.name ?? '') + String(err?.message ?? '')) || retryAfterMs(err) != null;

export async function fetchAllMembers(guild, { freshMs = FRESH_MS, wait = sleep } = {}) {
  const at = lastFull.get(guild.id);
  if (at && Date.now() - at < freshMs && guild.members.cache.size > 0) return guild.members.cache;
  if (inFlight.has(guild.id)) return inFlight.get(guild.id);

  const run = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const members = await guild.members.fetch();
        lastFull.set(guild.id, Date.now());
        return members;
      } catch (err) {
        if (!isRateLimit(err)) throw err;
        // A full fetch already happened (e.g. at startup): the cache is current.
        if (lastFull.has(guild.id) && guild.members.cache.size > 1) return guild.members.cache;
        if (attempt === 1) throw err;
        const ms = (retryAfterMs(err) ?? 5000) + 500;
        logger.warn(`Member fetch rate limited, retrying in ${Math.round(ms / 1000)}s`);
        await wait(ms);
      }
    }
    return guild.members.cache;
  })();
  inFlight.set(guild.id, run);
  try { return await run; } finally { inFlight.delete(guild.id); }
}

// For tests.
export function _resetMemberFetchState() { lastFull.clear(); inFlight.clear(); }
