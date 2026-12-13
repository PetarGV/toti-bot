import test from 'node:test';
import assert from 'node:assert/strict';
import { nameSimilarity, matchAllMembers, editDistance, AUTO_SCORE, SUGGEST_SCORE } from '../src/utils/nameMatch.js';
import { compareDiscordToGame, formatLeadersReport } from '../src/leadership/report.js';

const m = (id, displayName, altNames = [], roleNames = ['AXE']) => ({ id, displayName, altNames, roleNames, bot: false });
const pl = (uid, player, alliance = 'AXE') => ({ uid, player, alliance, villages: 1, population: 100 });

test('editDistance counts swapped neighbours as one edit', () => {
  assert.equal(editDistance('darcklife', 'dracklife'), 1);
  assert.equal(editDistance('david8577', 'davide9577'), 2);
  assert.equal(editDistance('abc', 'abcdefgh', 3), 4);
});

test('nameSimilarity: real AXE cases are strong enough to link', () => {
  for (const [discord, ign] of [
    ['darcklife', 'dracklife.'],
    ['Latoya (cynicalnina)', 'Latoya1876!'],
    ['Jelic76', 'jelic'],
    ['Moose', 'IamMoose'],
    ['David8577', 'Davide9577'],
  ]) {
    assert.ok(nameSimilarity(discord, ign) >= AUTO_SCORE, `${discord} ~ ${ign}: ${nameSimilarity(discord, ign)}`);
  }
});

test('nameSimilarity: weak likeness is only a suggestion, unrelated names score 0', () => {
  const evil = nameSimilarity('Evilstratos', 'EVILAlex');
  assert.ok(evil >= SUGGEST_SCORE && evil < AUTO_SCORE, String(evil));
  assert.equal(nameSimilarity('SejeLF', 'Lars'), 0);
  assert.equal(nameSimilarity('Bob', 'Bobby'), 0); // too short to trust
  assert.equal(nameSimilarity('Moosehunter2000', 'Moose') < AUTO_SCORE, true);
  assert.equal(nameSimilarity('Twix', 'Ghost'), 0);
});

test('matchAllMembers links the real cases and leaves the rest', () => {
  const players = [pl(1, 'dracklife.'), pl(2, 'Latoya1876!'), pl(3, 'jelic'), pl(4, 'IamMoose'), pl(5, 'mjackbrow'),
    pl(6, 'Davide9577'), pl(7, 'Lars'), pl(8, 'EVILAlex'), pl(9, 'Ghost')];
  const members = [m('a', 'darcklife'), m('b', 'Latoya', ['cynicalnina']), m('c', 'Jelic76'), m('d', 'Moose'),
    m('e', 'İsmail-Mjackbrow'), m('f', 'David8577'), m('g', 'SejeLF'), m('h', 'Evilstratos'), m('i', 'Shelby')];
  const r = matchAllMembers(members, players);
  const got = Object.fromEntries([...r.byId].map(([id, p]) => [id, p.player]));
  assert.deepEqual(got, { a: 'dracklife.', b: 'Latoya1876!', c: 'jelic', d: 'IamMoose', e: 'mjackbrow', f: 'Davide9577' });
  assert.deepEqual(r.fuzzy.map(f => f.member.id).sort(), ['a', 'b', 'd', 'f']); // Jelic76 already matches the exact rule
  assert.deepEqual(r.unsure.map(u => [u.member.id, u.candidates.map(c => c.player.player)]), [['h', ['EVILAlex']]]);
});

test('matchAllMembers: two close players means ask, not guess', () => {
  const r = matchAllMembers([m('a', 'Davidx')], [pl(1, 'Davide'), pl(2, 'Davida')]);
  assert.equal(r.byId.size, 0);
  assert.deepEqual(r.unsure[0].candidates.map(c => c.player.player).sort(), ['Davida', 'Davide']);
});

test('matchAllMembers: two members guessing the same player are both asked', () => {
  const r = matchAllMembers([m('a', 'Moose'), m('b', 'Moose77')], [pl(1, 'IamMoose')]);
  assert.equal(r.byId.size, 0);
  assert.equal(r.unsure.length, 2);
});

test('matchAllMembers: a player already matched exactly is not guessed again', () => {
  const r = matchAllMembers([m('a', 'IamMoose'), m('b', 'Moose')], [pl(1, 'IamMoose')]);
  assert.equal(r.byId.get('a').uid, 1);
  assert.equal(r.byId.has('b'), false);
  assert.equal(r.unsure.length, 0);
});

test('matchAllMembers: /admin links always win, and linked members are never guessed', () => {
  const players = [pl(1, 'IamMoose'), pl(2, 'Ghost')];
  const links = new Map([['a', ['Ghost']], ['b', ['SomeoneOutside']]]);
  const r = matchAllMembers([m('a', 'IamMoose'), m('b', 'Moose')], players, links);
  assert.equal(r.byId.get('a').player, 'Ghost');
  assert.equal(r.byId.has('b'), false);
  assert.equal(r.fuzzy.length + r.unsure.length, 0);
});

test('compareDiscordToGame uses guesses and reports them; other alliances block guesses', () => {
  const players = [pl(1, 'dracklife.'), pl(2, 'Ghost'), pl(3, 'EVILAlex')];
  const lgn = pl(10, 'Moose', 'LGN');
  const members = [m('a', 'darcklife'), m('b', 'Evilstratos'), m('c', 'IamMoose', [], ['LGN'])];
  const r = compareDiscordToGame({ members, players, memberRoleName: 'AXE', matchPool: [...players, lgn] });
  assert.deepEqual(r.notOnDiscord.map(p => p.player), ['Ghost', 'EVILAlex']);
  assert.deepEqual(r.fuzzy.map(f => `${f.member.displayName}=${f.player.player}`), ['darcklife=dracklife.']);
  assert.deepEqual(r.unsure.map(u => u.member.displayName), ['Evilstratos']);
  // The LGN member matched the LGN player, so only the unconfirmed guess is flagged.
  assert.deepEqual(r.roleButNotInGame.map(x => x.id), ['b']);
  const text = formatLeadersReport({ allianceTag: 'AXE', dateLabel: 'x', comparison: r, noSitter: [], sitterChannelFound: false, growth: null });
  assert.match(text, /Matched by similar name \(1\)\n• \*\*darcklife\*\* → dracklife\./);
  assert.match(text, /Possible matches, please confirm \(1\)\n• \*\*Evilstratos\*\* → EVILAlex\?/);
});
