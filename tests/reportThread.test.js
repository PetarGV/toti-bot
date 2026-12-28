import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType } from 'discord.js';
import { postReportThread, starterText, dayLabel } from '../src/leadership/reportThread.js';

function fakeChannel({ canThread = true } = {}) {
  const sent = [];
  const threads = [];
  const channel = {
    name: 'leadership-reports',
    type: ChannelType.GuildText,
    client: { user: { id: 'bot' } },
    guild: { members: { me: {} } },
    permissionsFor: () => ({ has: () => canThread }),
    threads: {
      cache: { find: fn => threads.find(fn) },
      fetchActive: async () => ({ threads: { find: fn => threads.find(fn) } }),
      fetchArchived: async () => ({ threads: { find: () => null } }),
    },
    send: async ({ content }) => {
      sent.push(content);
      return {
        startThread: async ({ name }) => {
          const t = { name, ownerId: 'bot', archived: false, sent: [], send: async ({ content: c }) => { t.sent.push(c); } };
          threads.push(t);
          return t;
        },
      };
    },
  };
  return { channel, sent, threads };
}

test('report goes into a thread; the channel only gets the starter', async () => {
  const { channel, sent, threads } = fakeChannel();
  const dest = await postReportThread(channel, { threadName: 'Leaders report 20.12.2026', starter: 'start', texts: ['# AXE', '# LGN'] });
  assert.deepEqual(sent, ['start']);
  assert.equal(threads.length, 1);
  assert.equal(dest, threads[0]);
  assert.deepEqual(threads[0].sent, ['# AXE', '# LGN']);
});

test('a second post with the same thread name reuses the thread, no new starter', async () => {
  const { channel, sent, threads } = fakeChannel();
  await postReportThread(channel, { threadName: 'Map check 15.12.2026', starter: 'start', texts: 'map watch' });
  await postReportThread(channel, { threadName: 'Map check 15.12.2026', starter: 'start', texts: 'no growth' });
  assert.deepEqual(sent, ['start']);
  assert.deepEqual(threads[0].sent, ['map watch', 'no growth']);
});

test('without thread permissions the report still goes into the channel', async () => {
  const { channel, sent, threads } = fakeChannel({ canThread: false });
  await postReportThread(channel, { threadName: 'x', starter: 'start', texts: 'report' });
  assert.deepEqual(sent, ['report']);
  assert.equal(threads.length, 0);
});

test('nothing to post posts nothing', async () => {
  const { channel, sent } = fakeChannel();
  assert.equal(await postReportThread(channel, { threadName: 'x', starter: 's', texts: [] }), null);
  assert.equal(sent.length, 0);
});

test('starter line and day label', () => {
  assert.equal(dayLabel('Europe/Sofia', new Date('2026-12-20T16:00:00Z')), '20.12.2026');
  assert.equal(starterText("📋 Weekly leaders' report", { day: '20.12.2026', note: 'AXE + LGN' }), "**📋 Weekly leaders' report · 20.12.2026** · AXE + LGN\nDetails in the thread 👇");
});

test('leaders are added to a new report thread, without the ones already in it', async () => {
  const { channel, threads } = fakeChannel();
  const role = name => ({ name });
  const member = (id, roles, bot = false) => [id, { id, user: { bot }, roles: { cache: { some: fn => roles.map(role).some(fn) } } }];
  const all = new Map([member('a', ['Leader']), member('b', ['Founder']), member('c', ['AXE']), member('bot2', ['Leader'], true)]);
  channel.guild = { id: 'g', members: { me: {}, cache: all, fetch: async () => all } };
  const origSend = channel.send;
  channel.send = async args => {
    const msg = await origSend(args);
    const start = msg.startThread;
    msg.startThread = async opts => {
      const t = await start(opts);
      t.added = [];
      t.members = { fetch: async () => new Map([['bot', {}], ['b', {}]]), add: async id => { t.added.push(id); } };
      return t;
    };
    return msg;
  };
  await postReportThread(channel, { threadName: 'Leaders report 20.12.2026', starter: 's', texts: 'r', leaderRoleNames: ['Founder', 'Leader'] });
  assert.deepEqual(threads[0].added, ['a']);
});

test('two posts started at the same moment share one thread', async () => {
  const { channel, sent, threads } = fakeChannel();
  const post = texts => postReportThread(channel, { threadName: 'Map check 22.12.2026', starter: 'start', texts });
  await Promise.all([post('map watch'), post('no growth')]);
  assert.deepEqual(sent, ['start']);
  assert.deepEqual(threads.map(t => t.sent), [['map watch', 'no growth']]);
});

test('a failed post does not block the next one', async () => {
  const { channel, threads } = fakeChannel();
  await postReportThread(channel, { threadName: 'x', starter: 's', texts: 'ok' });
  const send = threads[0].send;
  threads[0].send = async () => { throw new Error('boom'); };
  const failed = postReportThread(channel, { threadName: 'x', starter: 's', texts: 'lost' });
  await assert.rejects(failed, /boom/);
  threads[0].send = send;
  await postReportThread(channel, { threadName: 'x', starter: 's', texts: 'next' });
  assert.deepEqual(threads[0].sent, ['ok', 'next']);
});
