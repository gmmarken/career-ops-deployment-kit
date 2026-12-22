import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, scoreboard, report, searchTerms, addDays, NO_REPLY_DAYS } from './track.mjs';

const today = '2026-12-19';
const job = (o) => ({ id: 'j1', role: 'Deployment Strategist', company: 'Acme', family: 'deployment_ai_strategist', key: 'k1', status: 'Applied', appliedOn: null, outcome: null, packFolder: null, backfilled: false, ...o });

test('a role newly marked Applied gets today as its apply date and two "find a person" rows', () => {
  const p = plan({ jobs: [job({ packFolder: '/packs/acme' })], outreach: [], today, warmPaths: ['Initech'] });
  assert.deepEqual(p.appliedOn, [{ id: 'j1', date: today }]);
  assert.equal(p.create.length, 2);
  assert.ok(p.create.every((r) => r.stage === 'Find person' && r.postingKey === 'k1' && r.nextTouch === addDays(today, 2)));
  assert.match(p.create[0].notes, /"Acme" deployment/);
  assert.match(p.create[0].notes, /\/packs\/acme\/outreach\.md/);
  assert.match(p.create[0].notes, /"Acme" Initech/);
  assert.equal(p.due.length, 0, 'not due until two days later');
});

test('findPeople off (D144): no rows from applications; dates, outcomes and follow-ups still run', () => {
  const old = job({ id: 'j2', key: 'k2', appliedOn: addDays(today, -NO_REPLY_DAYS) });
  const p = plan({ jobs: [job({}), old], outreach: [{ id: 'o1', stage: 'Messaged', lastTouch: today, nextTouch: null }], today, findPeople: false });
  assert.equal(p.create.length, 0);
  assert.deepEqual(p.appliedOn, [{ id: 'j1', date: today }]);
  assert.deepEqual(p.noReply, [{ id: 'j2' }]);
  assert.equal(p.nextTouch.length, 1);
});

test('roles Applied before tracking began get no guessed date and no rows', () => {
  const p = plan({ jobs: [job({ backfilled: true })], outreach: [], today });
  assert.equal(p.appliedOn.length, 0);
  assert.equal(p.create.length, 0);
  assert.equal(p.noReply.length, 0);
});

test('a filled-in date is never overwritten, and a role that already has outreach rows gets no more', () => {
  const p = plan({ jobs: [job({ appliedOn: '2026-12-18' })], outreach: [{ id: 'o1', postingKey: 'k1', stage: 'Messaged', lastTouch: '2026-12-18', nextTouch: '2026-12-25' }], today });
  assert.equal(p.appliedOn.length, 0);
  assert.equal(p.create.length, 0);
});

test(`no answer ${NO_REPLY_DAYS} days after applying → Outcome "No reply", unless an outcome is already set`, () => {
  const old = addDays(today, -NO_REPLY_DAYS);
  assert.equal(plan({ jobs: [job({ appliedOn: old })], outreach: [{ postingKey: 'k1' }], today }).noReply.length, 1);
  assert.equal(plan({ jobs: [job({ appliedOn: addDays(old, 1) })], outreach: [{ postingKey: 'k1' }], today }).noReply.length, 0);
  assert.equal(plan({ jobs: [job({ appliedOn: old, outcome: 'Auto-reject' })], outreach: [], today }).noReply.length, 0);
  assert.equal(plan({ jobs: [job({ appliedOn: old, status: 'Rejected' })], outreach: [], today }).noReply.length, 0);
});

test('old applications whose date you fill in later do not flood the outreach list', () => {
  assert.equal(plan({ jobs: [job({ appliedOn: addDays(today, -30) })], outreach: [], today }).create.length, 0);
});

test('a sent message gets one follow-up a week later; after the follow-up, 10 quiet days → No response', () => {
  const p = plan({ jobs: [], today, outreach: [
    { id: 'a', person: 'Peter', company: 'Erebor', stage: 'Messaged', lastTouch: '2026-12-10', nextTouch: null },
    { id: 'b', person: 'Sam', company: 'Acme', stage: 'Followed up', lastTouch: addDays(today, -10) },
    { id: 'c', person: 'Kim', company: 'Acme', stage: 'Followed up', lastTouch: addDays(today, -9) },
    { id: 'd', person: 'Lee', company: 'Acme', stage: 'Messaged', lastTouch: '2026-12-10', nextTouch: '2027-01-05' },
  ] });
  assert.deepEqual(p.nextTouch, [{ id: 'a', date: '2026-12-17' }]);
  assert.deepEqual(p.noResponse, [{ id: 'b' }]);
  assert.deepEqual(p.due.map((o) => o.id), ['a'], 'the new follow-up date is already past, so it is due today');
});

test('due list: only open stages with a next touch on or before today, oldest first', () => {
  const p = plan({ jobs: [], today, outreach: [
    { id: '1', person: 'A', company: 'X', stage: 'To contact', nextTouch: today },
    { id: '2', person: 'B', company: 'Y', stage: 'Find person', nextTouch: '2026-12-01' },
    { id: '3', person: 'C', company: 'Z', stage: 'Replied', nextTouch: '2026-12-01' },
    { id: '4', person: 'D', company: 'W', stage: 'To contact', nextTouch: addDays(today, 1) },
    { id: '5', person: 'E', company: 'V', stage: 'To contact', nextTouch: null },
  ] });
  assert.deepEqual(p.due.map((o) => o.id), ['2', '1']);
  const lines = report(p);
  assert.match(lines.at(-1), /^🤝 Networking today \(2 due\): B \(Y\): find a person · A \(X\): send the note$/);
});

test('report says when there is nothing to do, and shows the weekly scoreboard', () => {
  assert.deepEqual(report({ appliedOn: [], noReply: [], create: [], nextTouch: [], noResponse: [], due: [] }), ['Outreach: nothing due, nothing to update']);
  const board = scoreboard({ today, jobs: [job({ outcome: 'No reply' }), job({ status: 'Rejected', outcome: 'Auto-reject' }), job({ status: 'Passed' })], outreach: [
    { stage: 'Messaged', lastTouch: '2026-12-15' }, { stage: 'Referral', lastTouch: '2026-12-18' }, { stage: 'Messaged', lastTouch: '2026-12-01' },
  ] });
  assert.deepEqual(board, { sent: 2, replies: 1, referrals: 1, outcomes: { 'No reply': 1, 'Auto-reject': 1 }, applied: 2 });
  assert.match(report({ appliedOn: [], noReply: [], create: [], nextTouch: [], noResponse: [], due: [] }, board)[0], /^🤝 This week: 2 message\(s\) sent · 1 reply · 1 referral\(s\)\. Outcomes so far \(2 applied\): 1 No reply, 1 Auto-reject$/);
});

test('LinkedIn search strings quote the company and multi-word terms', () => {
  const t = searchTerms('Acme AI', 'deployment_ai_strategist', ['Example & Co', 'Example University', 'Initech']);
  assert.deepEqual(t.team, ['"Acme AI" deployment', '"Acme AI" "forward deployed"', '"Acme AI" solutions']);
  assert.deepEqual(t.warm, ['"Acme AI" "Example & Co"', '"Acme AI" "Example University"', '"Acme AI" Initech']);
  assert.deepEqual(searchTerms('Acme AI', 'chief_of_staff').warm, []);
  assert.equal(searchTerms('Acme', 'chief_of_staff').team[0], '"Acme" "chief of staff"');
});

test('warm paths come from settings; none set means no warm-path line', () => {
  const withPaths = plan({ jobs: [job({})], outreach: [], today, warmPaths: ['Initech'] });
  assert.ok(withPaths.create.some((r) => /Warm paths first \(LinkedIn search\): .*Initech/.test(r.notes)));
  const none = plan({ jobs: [job({})], outreach: [], today, warmPaths: [] });
  assert.ok(none.create.length > 0 && none.create.every((r) => !/Warm paths/.test(r.notes)));
});
