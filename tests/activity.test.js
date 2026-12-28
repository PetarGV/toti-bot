import test from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb } from './helpers/testDb.js';
import { exec } from '../src/db/client.js';
import { parseFooter, parseDefSentEmbed } from '../src/activity/parse.js';
import { noGrowthStreak, buildScorecard, formatActivityReport } from '../src/activity/scorecard.js';
import { ingestFeedMessage } from '../src/activity/ingest.js';
import { contributionsSince, recordContribution, saveWeeklyStatus, previousWeekStatus, ensureActivityTables } from '../src/activity/store.js';
import { createRoom, replaceEntriesForMessage, ensurePushTables } from '../src/pushrooms/store.js';
import { makeResolver, contributionTotals } from '../src/jobs/activity.js';
import { leadershipConfig } from '../src/leadership/config.js';

test('parseFooter reads Travco def/resource footers', () => {
  assert.deepEqual(parseFooter('ReginaRage - Def sent: 4000'), { name: 'ReginaRage', amount: 4000 });
  assert.deepEqual(parseFooter('Jester - Resources sent: 12,500'), { name: 'Jester', amount: 12500 });
  assert.deepEqual(parseFooter('Jester'), { name: 'Jester', amount: null });
  assert.equal(parseFooter(''), null);
  assert.deepEqual(parseDefSentEmbed({ title: 'Update troops sent', footer: { text: 'ReginaRage - Def sent: 4000' } }),
    { kind: 'def', name: 'ReginaRage', amount: 4000 });
  assert.equal(parseDefSentEmbed({ title: 'New def call', footer: { text: 'X - Def sent: 1' } }), null);
});

test('noGrowthStreak counts trailing days without growth', () => {
  const s = pops => pops.map((population, i) => ({ day: `d${i}`, population }));
  assert.equal(noGrowthStreak(s([100, 110, 110, 110, 105])), 3);
  assert.equal(noGrowthStreak(s([100, 110, 120])), 0);
  assert.equal(noGrowthStreak(s([100])), 0);
  assert.equal(noGrowthStreak([]), 0);
});

test('buildScorecard ranks best to worst and colours statuses', () => {
  const s = pops => pops.map((population, i) => ({ day: `d${i}`, population }));
  const players = [
    { uid: 1, player: 'Grower', population: 1200 },
    { uid: 2, player: 'Sleeper', population: 1000 },
    { uid: 3, player: 'Helper', population: 900 },
    { uid: 4, player: 'Newbie', population: 100 },
  ];
  const card = buildScorecard({
    players,
    basePop: new Map([[1, 1000], [2, 1000], [3, 900]]),
    seriesByUid: new Map([[1, s([1000, 1100, 1200])], [2, s([1000, 1000, 1000, 1000])], [3, s([900, 900, 900, 900])]]),
    pushByUid: new Map([[3, 50000]]),
    prevStatus: new Map([[2, 'red']]),
  });
  const by = Object.fromEntries(card.rows.map(r => [r.player, r]));
  assert.deepEqual(card.rows.map(r => r.player), ['Grower', 'Helper', 'Sleeper', 'Newbie']);
  assert.equal(by.Grower.status, 'green');
  assert.equal(by.Sleeper.status, 'red');
  assert.equal(by.Sleeper.redTwice, true);
  assert.equal(by.Helper.status, 'yellow');
  assert.equal(by.Newbie.status, 'green');
  const text = formatActivityReport({ allianceTag: 'AXE', dateLabel: 'Sun', scorecard: card, baseDay: '2026-12-04' });
  assert.match(text, /Red two weeks in a row[\s\S]*Sleeper/);
  assert.match(text, /🟢 1\. \*\*Grower\*\* · \+200 pop \(\+20\.0%\)/);
  assert.match(text, /Travco troop-update freshness/);
});

test('ingest records Travco def sends only, resolver credits players', async () => {
  await setupTestDb();
  ensureActivityTables(); ensurePushTables();
  exec('DELETE FROM activity_contrib'); exec('DELETE FROM push_entries');
  const cfg = leadershipConfig({ ALLIANCE_TAG: 'AXE' });
  const base = { guild: {}, webhookId: 'w', author: { bot: true }, createdTimestamp: Date.now() };
  const def = { ...base, id: 'm1', channel: { name: '🔔def-call🔔' }, embeds: [{ title: 'Update troops sent', footer: { text: 'ReginaRage - Def sent: 4000' } }] };
  assert.equal(ingestFeedMessage(def, cfg).length, 1);
  assert.equal(ingestFeedMessage(def, cfg).length, 0); // edit re-delivery adds nothing
  const sent = total => ({ ...base, id: `r${total}`, channel: { name: '🌾push-req🌾' },
    embeds: [{ title: 'resources sent', footer: { text: 'Jester' }, fields: [{ name: 'Village', value: '-45/-58 - Ama' }, { name: 'total sent', value: `${total}/100000` }] }] });
  // The footer of a "resources sent" post is the push's owner, not the sender.
  assert.deepEqual(ingestFeedMessage(sent(10000), cfg), []);
  assert.deepEqual(ingestFeedMessage(sent(25000), cfg), []);
  // A row stored before that was known must not count either.
  recordContribution({ messageId: 'old', kind: 'push', name: 'Jester', nameKey: 'jester', amount: 878700 });
  assert.equal(ingestFeedMessage({ ...def, author: { bot: false }, webhookId: null }, cfg).length, 0);

  const since = Math.floor(Date.now() / 1000) - 3600;
  assert.deepEqual(contributionsSince('def', since).map(r => r.total), [4000]);

  createRoom({ channelId: 'c1', village: 'v', x: 1, y: 1, target: 1000 });
  replaceEntriesForMessage('c1', { id: 'd1', authorId: 'u9' }, [{ key: 'u9', name: 'Reggie', amount: 3000 }]);
  const players = [{ uid: 1, player: 'ReginaRage', population: 10 }, { uid: 2, player: 'Jester', population: 10 }];
  const members = [{ id: 'u9', displayName: 'ReginaRage', altNames: [], roleNames: [] }];
  const totals = contributionTotals(makeResolver(players, members), since);
  assert.equal(totals.def.get(1), 4000);
  assert.equal(totals.push.get(1), 3000);
  assert.equal(totals.push.get(2), undefined);
});

test('weekly status is stored for the two-weeks-red check', async () => {
  await setupTestDb();
  saveWeeklyStatus('2026-12-06', [{ uid: 1, player: 'A', status: 'red' }]);
  saveWeeklyStatus('2026-12-13', [{ uid: 1, player: 'A', status: 'green' }]);
  assert.equal(previousWeekStatus('2026-12-13').get(1), 'red');
  assert.equal(previousWeekStatus('2026-12-06').size, 0);
});

test('def credit: static def counts, and a second send to the same call adds only the new troops', async () => {
  await setupTestDb();
  ensureActivityTables();
  exec('DELETE FROM activity_contrib');
  const cfg = leadershipConfig({ ALLIANCE_TAG: 'AXE' });
  let id = 0;
  const post = (channel, embed) => ingestFeedMessage({ guild: {}, webhookId: 'w', author: { bot: true }, createdTimestamp: Date.now(), id: `s${id++}`, channel: { name: channel }, embeds: [embed] }, cfg);
  const village = { name: 'Defender village', value: '[0/113 - All Systems Critical](https://travcotools.com/x)' };
  const open = { title: 'New permanent defense call', footer: { text: 'Obsession' }, fields: [{ name: 'Village', value: village.value }] };
  const sent = (name, n, total) => ({ title: 'Update troops sent', footer: { text: `${name} - Def sent: ${n}` }, fields: [village, { name: 'total sent', value: `${total}/2000` }] });
  const amounts = rows => rows.map(r => [r.name, r.amount]);

  // The real posts of the 0|113 call, 18-19 Dec.
  post('🧱static-def🧱', open);
  for (const s of [['mjackbrow', 30, 30], ['Sledgehammer', 30, 60], ['Fireman', 50, 110], ['IamMoose', 500, 610]]) post('🧱static-def🧱', sent(...s));
  assert.deepEqual(amounts(post('🧱static-def🧱', sent('mjackbrow', 60, 640))), [['mjackbrow', 30]]);
  const totals = Object.fromEntries(contributionsSince('def', 0).map(r => [r.name, r.total]));
  assert.deepEqual(totals, { mjackbrow: 60, Sledgehammer: 30, Fireman: 50, IamMoose: 500 });

  // A new call for the village starts from zero; a def call there is separate.
  post('🧱static-def🧱', open);
  assert.deepEqual(amounts(post('🧱static-def🧱', sent('IamMoose', 700, 700))), [['IamMoose', 700]]);
  assert.deepEqual(amounts(post('🔔def-call🔔', sent('Lntn', 100, 100))), [['Lntn', 100]]);
});
