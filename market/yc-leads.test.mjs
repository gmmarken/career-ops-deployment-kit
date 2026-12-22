// YC leads from Google results (D132). Offline: fake search and fake board reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leadFromResult, YcTitleError, isYcJobLink, boardNameGuesses, findLeadBoard, leadKey, normTitle } from './yc-leads.mjs';
import { runDiscovery } from './discover.mjs';
import { openStore } from './store.mjs';
import { boardOf } from './record.mjs';
import { leadProps } from '../notion/sync.mjs';

const FERNHILL = { link: 'https://www.workatastartup.com/jobs/12345', title: 'Founding Deployment Strategist at Fernhill (W25)', snippet: 'New York, NY, US · $135K - $190K' };
const ENCORD = { link: 'https://www.ycombinator.com/companies/encord/jobs/O3v1WZP-deployment-strategist', title: 'Deployment Strategist at Encord | Y Combinator' };

test('isYcJobLink: Work at a Startup and ycombinator.com job pages only', () => {
  assert.equal(isYcJobLink(FERNHILL.link), true);
  assert.equal(isYcJobLink(ENCORD.link), true);
  assert.equal(isYcJobLink('https://www.workatastartup.com/companies/fernhill'), false);
  assert.equal(isYcJobLink('https://www.ycombinator.com/companies/encord'), false);
  assert.equal(isYcJobLink('https://jobs.ashbyhq.com/acme/1'), false);
});

test('leadFromResult: role, company and batch from Google\'s title; the page itself is never needed', () => {
  assert.deepEqual(leadFromResult(FERNHILL), { url: FERNHILL.link, title: 'Founding Deployment Strategist', company: 'Fernhill', batch: 'W25', yc_slug: null, snippet: FERNHILL.snippet });
  const e = leadFromResult({ ...ENCORD, link: `${ENCORD.link}?utm=x` });
  assert.equal(e.company, 'Encord'); assert.equal(e.title, 'Deployment Strategist'); assert.equal(e.yc_slug, 'encord'); assert.equal(e.url, ENCORD.link);
  assert.equal(leadFromResult({ link: FERNHILL.link, title: 'Founding GTM - Deployment Strategist at Credal.ai (W23)' }).company, 'Credal.ai');
  // " at " inside the role: the company is what follows the last one.
  assert.deepEqual(Object.values(leadFromResult({ link: FERNHILL.link, title: 'Ops at Scale Lead at Acme (S24)' })).slice(1, 3), ['Ops at Scale Lead', 'Acme']);
  assert.equal(leadFromResult({ link: 'https://jobs.lever.co/acme/1', title: 'x' }), null);
  // A YC link whose title doesn't say which part is the company is an error, not a guess.
  assert.throws(() => leadFromResult({ link: FERNHILL.link, title: 'Fernhill — open roles' }), YcTitleError);
});

test('leadFromResult: the other title shapes Google uses (D141)', () => {
  const W = 'https://www.workatastartup.com/jobs/110255';
  const pick = (r) => [r.title, r.company, r.batch];
  assert.deepEqual(pick(leadFromResult({ link: W, title: 'Kobalt Labs - Software Engineer (Full Stack)' })), ['Software Engineer (Full Stack)', 'Kobalt Labs', null]);
  assert.deepEqual(pick(leadFromResult({ link: W, title: 'Forward Deployed Engineer - Flair Labs' })), ['Forward Deployed Engineer', 'Flair Labs', null]);
  assert.deepEqual(pick(leadFromResult({ link: W, title: 'Deployment Strategist – Acme (S24) | Work at a Startup' })), ['Deployment Strategist', 'Acme', 'S24']);
  // ycombinator.com links name the company: a role alone is enough.
  const whatnot = leadFromResult({ link: 'https://www.ycombinator.com/companies/whatnot/jobs/9VqjpRG-strategy-operations-manager-senior-manager-commerce', title: 'Strategy & Operations Manager/Senior Manager, Commerce' });
  assert.deepEqual(pick(whatnot), ['Strategy & Operations Manager/Senior Manager, Commerce', 'Whatnot', null]);
  // …and settle "A - B" even when both sides read as roles.
  assert.deepEqual(pick(leadFromResult({ link: 'https://www.ycombinator.com/companies/lead-bank/jobs/abc12-x', title: 'Lead Bank - Operations Lead' })), ['Operations Lead', 'Lead Bank', null]);
  // Not readable: a role with no company, a tagline, both or neither side a role.
  for (const title of ['Robotics Software Engineer, Actuator Firmware', 'StackAI: The Enterprise AI Transformation Platform', 'Staff Engineer - Lead Designer', 'Acme - Rocket Co']) {
    assert.throws(() => leadFromResult({ link: W, title }), (e) => e instanceof YcTitleError && e.title === title && e.url === W, title);
  }
});

test('runDiscovery: an unreadable YC title is listed once, never a run failure (D141)', async () => {
  const store = openStore(':memory:');
  const cfg = { every_days: 7, max_credits_per_run: 5, max_pages: 1, core_titles: ['deployment strategist'], rotating_titles: [], places: ['New York'] };
  const bad = { link: 'https://www.workatastartup.com/jobs/129361', title: 'Robotics Software Engineer, Actuator Firmware' };
  const r1 = await runDiscovery(store, cfg, async () => [bad], { listJobs: notFound });
  assert.deepEqual(r1.errors, []);
  assert.deepEqual(r1.ycUnreadable, [{ title: bad.title, url: bad.link }]);
  const r2 = await runDiscovery(store, cfg, async () => [bad], { listJobs: notFound });
  assert.deepEqual(r2.errors, []);
  assert.deepEqual(r2.ycUnreadable, []); // already listed
});

test('boardNameGuesses: YC slug, run together, hyphenated, without a trailing AI/Labs', () => {
  assert.deepEqual(boardNameGuesses('Credal.ai', 'credal-ai'), ['credal-ai', 'credalai', 'credal']);
  assert.deepEqual(boardNameGuesses('Fernhill'), ['fernhill']);
  assert.deepEqual(boardNameGuesses('Glimpse', 'glimpse-2'), ['glimpse']); // "-2" is YC's tiebreak, not a board name
  assert.deepEqual(boardNameGuesses('Kaizen Labs'), ['kaizenlabs', 'kaizen-labs', 'kaizen']);
});

const notFound = (b) => { throw new Error(`https://api.example/${b} returned HTTP 404. The posting may be closed, or the board name is wrong.`); };

test('findLeadBoard: a guessed board counts only if it lists the same role', async () => {
  const lead = leadFromResult({ link: FERNHILL.link, title: 'Founding GTM – Deployment Strategist at Credal.ai (W23)' });
  const tried = [];
  const r = await findLeadBoard(lead, async (b) => {
    tried.push(b);
    if (b === 'ashby:credalai') return [{ title: 'Founding GTM - Deployment Strategist' }];
    if (b === 'greenhouse:credal') return [{ title: 'Accountant' }];
    return notFound(b);
  });
  assert.deepEqual(r, { board: 'ashby:credalai' });
  assert.deepEqual(tried, ['ashby:credalai']); // stops at the first match
  const none = await findLeadBoard(leadFromResult(FERNHILL), async (b) => (b === 'greenhouse:fernhill' ? [{ title: 'Accountant' }] : notFound(b)));
  assert.deepEqual(none, { board: null, boardsWithoutRole: ['greenhouse:fernhill'] });
});

test('findLeadBoard: a board that can\'t be read (not a 404) is an error, never "no board"', async () => {
  await assert.rejects(findLeadBoard(leadFromResult(FERNHILL), async () => { throw new Error('Could not reach https://api.ashbyhq.com/…: fetch failed'); }), /Couldn't check ashby:fernhill for Fernhill — Founding Deployment Strategist: Could not reach/);
});

const cfg = { every_days: 7, max_credits_per_run: 50, max_pages: 1, core_titles: ['deployment strategist'], rotating_titles: [], places: ['New York'] };
const ycOnly = (results) => async (q) => (q.includes('site:www.workatastartup.com') ? results : []);

test('runDiscovery (D132): a YC role with no board we read becomes a lead; one on a board adds the board', async () => {
  const store = openStore(':memory:');
  const credal = { link: 'https://www.workatastartup.com/jobs/70840', title: 'Founding GTM - Deployment Strategist at Credal.ai (W23)' };
  const r = await runDiscovery(store, cfg, ycOnly([FERNHILL, credal, ENCORD, { link: 'https://www.workatastartup.com/jobs/70840', title: credal.title }]), {
    listJobs: async (b) => (b === 'ashby:credal-ai' ? [{ title: 'Founding GTM – Deployment Strategist' }] : b === 'ashby:encord' ? [{ title: 'Deployment Strategist' }] : notFound(b)),
  });
  assert.deepEqual(r.leads.map((l) => `${l.company}|${l.title}`), ['Fernhill|Founding Deployment Strategist']);
  assert.deepEqual(r.ycBoards.map((b) => b.board), ['ashby:credal-ai', 'ashby:encord']);
  assert.deepEqual(r.added.map((a) => a.board), ['ashby:credal-ai', 'ashby:encord']);
  assert.deepEqual(r.errors, []);
  const lead = store.lead(leadKey('Fernhill', 'Founding Deployment Strategist'));
  assert.equal(lead.board, null);
  assert.equal(lead.url_key, 'www.workatastartup.com/jobs/12345');
  assert.equal(lead.batch, 'W25');
  assert.ok(store.companies().some((c) => c.name === 'Fernhill')); // so Notion can link the lead to the company
  // The next run sees the same roles: nothing new, no board checks.
  let checks = 0;
  const again = await runDiscovery(store, cfg, ycOnly([FERNHILL, credal]), { listJobs: async () => { checks++; return []; } });
  assert.equal(again.leads.length, 0);
  assert.equal(checks, 0);
});

test('runDiscovery (D132): a YC role already graded (same company and role) is not a lead', async () => {
  const store = openStore(':memory:');
  store.seePosting({ company: 'Fernhill', title: 'Founding Deployment Strategist', board: 'file', locations: ['New York, NY'] });
  const r = await runDiscovery(store, cfg, ycOnly([FERNHILL]), { listJobs: async () => { throw new Error('not called'); } });
  assert.equal(r.leads.length, 0);
  assert.deepEqual(r.errors, []);
});

test('runDiscovery (D132): a failed board check is reported and the role tried again next run', async () => {
  const store = openStore(':memory:');
  const r = await runDiscovery(store, cfg, ycOnly([FERNHILL]), { listJobs: async () => { throw new Error('HTTP 503'); } });
  assert.equal(r.leads.length, 0);
  assert.match(r.errors[0], /Couldn't check ashby:fernhill/);
  assert.equal(store.leads().length, 0);
  const ok = await runDiscovery(store, cfg, ycOnly([FERNHILL]), { listJobs: async (b) => notFound(b) });
  assert.equal(ok.leads.length, 1);
});

test('runDiscovery (D132, D141): an unreadable YC title is listed for the candidate, the rest still run', async () => {
  const store = openStore(':memory:');
  const r = await runDiscovery(store, cfg, ycOnly([{ link: 'https://www.workatastartup.com/jobs/1', title: 'Jobs' }, FERNHILL]), { listJobs: async (b) => notFound(b) });
  assert.equal(r.errors.length, 0);
  assert.equal(r.ycUnreadable.length, 1);
  assert.equal(r.leads.length, 1);
});

test('leadProps (D132): an ungraded row marked Lead, with the link as its key', () => {
  const store = openStore(':memory:');
  const id = store.addLead({ lead_key: 'fernhill|x', url: FERNHILL.link, url_key: 'www.workatastartup.com/jobs/12345', source: 'yc', company: 'Fernhill', title: 'Founding Deployment Strategist', batch: 'W25', snippet: 'NYC', note: null });
  const [l] = store.leadsById([id]);
  const p = leadProps(l, 'page1');
  assert.equal(p.Status.select.name, 'Lead');
  assert.equal(p.Tier, undefined); // never graded here
  assert.equal(p.Key.rich_text[0].text.content, 'www.workatastartup.com/jobs/12345');
  assert.equal(p.Board.select.name, 'yc');
  assert.match(p.Why.rich_text[0].text.content, /YC W25.*Not graded/s);
  assert.deepEqual(p.Company.relation, [{ id: 'page1' }]);
});

test('relinkPosting (D132): a role graded without a link gets its real link; a link already taken is refused', () => {
  const store = openStore(':memory:');
  const { id } = store.seePosting({ company: 'Fernhill', title: 'Founding Deployment Strategist', board: 'file', locations: ['New York, NY'] });
  const oldKey = 'nourl:fernhill|founding deployment strategist';
  const r = store.relinkPosting(oldKey, FERNHILL.link, boardOf({ url: FERNHILL.link }));
  assert.deepEqual(r, { id, oldKey, newKey: 'www.workatastartup.com/jobs/12345', board: 'web:www.workatastartup.com' });
  const p = store.postings().find((x) => x.id === id);
  assert.equal(p.url, FERNHILL.link);
  assert.throws(() => store.relinkPosting(oldKey, FERNHILL.link, 'x'), /No posting with key/);
  store.seePosting({ company: 'B', title: 'T', board: 'file' });
  assert.throws(() => store.relinkPosting('nourl:b|t', FERNHILL.link, 'x'), /already posting/);
});

test('normTitle: dashes and case don\'t matter', () => {
  assert.equal(normTitle('Founding GTM – Deployment Strategist'), normTitle('founding gtm - deployment strategist'));
});
