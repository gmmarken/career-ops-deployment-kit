// Rippling (D60, D143) and a16z (D61) readers: parsing only, with made-up data (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJobUrl, boardFromUrl, fromRippling, ripplingBoard, ripplingPay } from './ats.mjs';
import { listCompanyPages, parseCompanyPage } from './a16z.mjs';

test('Rippling links: job URL and board key', () => {
  assert.deepEqual(parseJobUrl('https://ats.rippling.com/pace/jobs/abc-123'), { ats: 'rippling', board: 'pace', id: 'abc-123' });
  assert.equal(boardFromUrl('https://ats.rippling.com/pace/jobs/abc-123'), 'rippling:pace');
  assert.equal(boardFromUrl('https://ats.rippling.com/es-419/drivepoint/jobs/abc-123'), 'rippling:drivepoint'); // language code skipped
  assert.equal(parseJobUrl('https://ats.rippling.com/pt-BR/acme/jobs/x1').board, 'acme');
  assert.deepEqual(parseJobUrl('https://jobs.ashbyhq.com/hippocratic%20ai/abc-1'), { ats: 'ashby', board: 'hippocratic ai', id: 'abc-1' });
});

test('Rippling board (official API, D143): one posting per job, all its locations', () => {
  // The API lists a job once per location (shape seen live on 2026-12-19).
  const r = ripplingBoard('pace', [
    { uuid: 'a', name: 'Deployment Strategist', url: 'https://ats.rippling.com/pace/jobs/a', department: { id: 'Eng', label: 'Eng' }, workLocation: { label: 'New York, NY', id: 'New York, NY' } },
    { uuid: 'a', name: 'Deployment Strategist', url: 'https://ats.rippling.com/pace/jobs/a', workLocation: { label: 'San Francisco, CA', id: 'San Francisco, CA' } },
    { uuid: 'b', name: 'Support Lead', url: 'https://ats.rippling.com/pace/jobs/b', workLocation: { label: 'Remote (US)', id: 'Remote (US)' } },
  ]);
  assert.deepEqual(r.map((i) => [i.title, i.locations, i.workplace, i.company]), [
    ['Deployment Strategist', ['New York, NY', 'San Francisco, CA'], 'unclear', 'pace'],
    ['Support Lead', ['Remote (US)'], 'remote', 'pace'],
  ]);
  assert.ok(r.every((i) => i.pay === null && i.posted_at === null), 'pay and dates come from the job itself, never guessed');
});
test('Rippling board in an unknown shape fails loudly', () => {
  assert.throws(() => ripplingBoard('pace', { jobs: [] }), /no job list/);
  assert.throws(() => ripplingBoard('pace', [{ name: 'x' }]), /format the kit doesn't read/);
  assert.deepEqual(ripplingBoard('pace', []), [], 'an empty board is a real answer: no open roles');
});

test('Rippling job (official API): hard facts and description text', () => {
  const job = {
    name: 'Deployment Strategist', companyName: 'Pace', workLocations: ['New York, NY'], createdOn: '2026-01-26T18:05:56-08:00',
    payRangeDetails: [], description: { company: '<p>Pace builds AI agents.</p>', role: '<ul><li>Deploy with customers</li></ul>' },
  };
  const { posting, jdText } = fromRippling(job, 'https://ats.rippling.com/pace/jobs/1');
  assert.equal(posting.title, 'Deployment Strategist');
  assert.equal(posting.company, 'Pace');
  assert.equal(posting.pay, null);
  assert.match(jdText, /Pace builds AI agents\.[\s\S]*Deploy with customers/);
});
test('Rippling pay in an unknown format is reported, never guessed', () => {
  assert.equal(ripplingPay([], 'x'), null);
  assert.throws(() => ripplingPay([{ min: 1 }], 'x'), /format the kit doesn't read yet/);
  // The format first seen on 2026-11-04 (Drivepoint).
  const ny = { location: 'New York, NY', currency: 'USD', frequency: 'YEAR', rangeStart: 140000, rangeEnd: 175000, isRemote: false };
  assert.deepEqual(ripplingPay([ny], 'x'), { min: 140000, max: 175000, currency: 'USD', interval: 'year', kind: 'unknown', source: 'ats' });
  const sf = { ...ny, location: 'San Francisco, CA', rangeStart: 150000, rangeEnd: 190000 };
  assert.equal(ripplingPay([sf, ny], 'x').min, 140000); // different by place → the New York range
  assert.throws(() => ripplingPay([sf, { ...sf, location: 'Austin, TX', rangeStart: 120000 }], 'x'), /not one clear New York range/);
  assert.throws(() => ripplingPay([{ ...ny, frequency: 'WEEK' }], 'x'), /format the kit doesn't read yet/);
});
test('Rippling job with no name fails loudly', () => {
  assert.throws(() => fromRippling({}, 'u'), /no job on it/);
});

const sitemap = (urls) => `<?xml version="1.0"?><urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;
test('a16z sitemap: only company job pages', async () => {
  const pages = await listCompanyPages('https://jobs.vc/', async () => sitemap(['https://jobs.vc/', 'https://jobs.vc/company/patch', 'https://jobs.vc/jobs/patch', 'https://jobs.vc/jobs/eka-robotics']));
  assert.deepEqual(pages.map((p) => p.slug), ['patch', 'eka-robotics']);
  await assert.rejects(listCompanyPages('https://jobs.vc', async () => sitemap(['https://jobs.vc/'])), /no company job pages/);
});

const ld = (graph) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph })}</script>`;
test('a16z company page: name, titles and readable boards', () => {
  const html = ld([{ '@type': 'Organization', name: 'Andreessen Horowitz' }]) + ld([
    { '@type': 'Organization', name: 'Patch' },
    { '@type': 'ItemList', itemListElement: [{ name: 'Embedded Climate Strategist' }, { name: 'Account Executive' }] },
  ]) + '<a href="https://jobs.ashbyhq.com/patch.io/a9/application">Apply</a><a href="https://jobs.ashbyhq.com/patch.io/b1">x</a>';
  assert.deepEqual(parseCompanyPage(html), { company: 'Patch', titles: ['Embedded Climate Strategist', 'Account Executive'], boards: ['ashby:patch.io'], unreadable: [] });
});
test('a16z company page: jobs on a site we cannot read are named; no job list fails loudly', () => {
  const html = ld([{ '@type': 'Organization', name: 'Big' }, { '@type': 'ItemList', itemListElement: [{ name: 'Chief of Staff' }] }]) + '<a href="https://big.com/careers/job?gh_jid=1">x</a>';
  assert.deepEqual(parseCompanyPage(html).unreadable, ['big.com']);
  assert.throws(() => parseCompanyPage(ld([{ '@type': 'Organization', name: 'Big' }]), 'p'), /no job list/);
});
