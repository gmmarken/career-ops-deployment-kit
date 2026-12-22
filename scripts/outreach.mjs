// Application outcomes and networking follow-through (D142).
//   setup  add the Job Postings columns (Applied on, Outcome, Referral), the "Rejected" status
//          and the Outreach stages; record which roles were already Applied (their date isn't known)
//   run    today's changes (see outreach/track.mjs); the daily morning run calls this
// Needs outreach_data_source_id in private/config/notion.json. Never contacts anyone.
// Optional there: "outreach_rows_from_applications": false stops the "Find person" rows for new applications (D144).
// While those rows are on, "outreach_warm_paths" (a list of schools and employers to search for) is required (D145).
import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createClient, readToken, readProp, select, date, text, title } from '../notion/client.mjs';
import { loadNotionConfig } from '../notion/setup.mjs';
import { openStore } from '../market/store.mjs';
import { localDate, loadConfig, isWeeklyDay } from './daily.mjs';
import { plan, scoreboard, report, JOBS_V8, STAGES, APPLIED, REJECTED } from '../outreach/track.mjs';
import { STATUS_OPTIONS } from '../notion/schema.mjs';

const dataDir = process.env.CAREER_OPS_DATA_DIR;
if (!dataDir) throw new Error('CAREER_OPS_DATA_DIR is not set; run through scripts/outreach.sh.');
const preexistingPath = join(dataDir, 'data', 'outreach-preexisting.json');

function outreachId(cfg) {
  if (!cfg.outreach_data_source_id) throw new Error('private/config/notion.json has no outreach_data_source_id. Add the Outreach database\'s data source id (Notion → Outreach → ••• → Copy link to view, then the collection id), and share that database with the kit\'s integration.');
  return cfg.outreach_data_source_id;
}

/** Add missing options to a select without dropping the ones already there. */
async function addOptions(client, dsId, prop, names) {
  const ds = await client.api(`data_sources/${dsId}`);
  const have = ds.properties[prop]?.select?.options;
  if (!have) throw new Error(`Notion data source ${dsId} has no select property "${prop}".`);
  const missing = names.filter((n) => !have.some((o) => o.name === n));
  if (missing.length) await client.api(`data_sources/${dsId}`, 'PATCH', { properties: { [prop]: { select: { options: [...have, ...missing.map((name) => ({ name }))] } } } });
  return missing;
}

async function setup(client, cfg) {
  const ds = await client.api(`data_sources/${cfg.jobs_data_source_id}`);
  const cols = Object.fromEntries(Object.entries(JOBS_V8).filter(([k]) => !ds.properties[k]));
  if (Object.keys(cols).length) await client.api(`data_sources/${cfg.jobs_data_source_id}`, 'PATCH', { properties: cols });
  const status = await addOptions(client, cfg.jobs_data_source_id, 'Status', STATUS_OPTIONS);
  const oid = outreachId(cfg);
  const ods = await client.api(`data_sources/${oid}`);
  if (!ods.properties['Posting key']) await client.api(`data_sources/${oid}`, 'PATCH', { properties: { 'Posting key': { rich_text: {} } } });
  const stages = await addOptions(client, oid, 'Stage', STAGES);
  let marked = 0;
  if (!existsSync(preexistingPath)) {
    const rows = await client.queryAll(cfg.jobs_data_source_id, { filter: { property: 'Status', select: { equals: APPLIED } } });
    const keys = rows.map((p) => readProp(p.properties.Key)).filter(Boolean);
    writeFileSync(preexistingPath, `${JSON.stringify({ recorded: localDate(), keys }, null, 2)}\n`);
    marked = keys.length;
  }
  console.log(`Job Postings: added ${Object.keys(cols).join(', ') || 'no new columns'}; status options added: ${status.join(', ') || 'none'}`);
  console.log(`Outreach: stage options added: ${stages.join(', ') || 'none'}`);
  console.log(marked ? `Recorded ${marked} role(s) already Applied; their "Applied on" stays empty until you fill it (the real date isn't known)` : `Already-Applied list exists: ${preexistingPath}`);
}

async function run(client, cfg, today, { dryRun = false } = {}) {
  if (!existsSync(preexistingPath)) throw new Error(`Run scripts/outreach.sh setup first (${preexistingPath} is missing).`);
  const pre = new Set(JSON.parse(readFileSync(preexistingPath, 'utf8')).keys);
  const oid = outreachId(cfg);
  const findPeople = cfg.outreach_rows_from_applications ?? true;
  if (typeof findPeople !== 'boolean') throw new Error('private/config/notion.json: outreach_rows_from_applications must be true or false.');
  const warmPaths = cfg.outreach_warm_paths;
  if (findPeople && !(Array.isArray(warmPaths) && warmPaths.every((w) => typeof w === 'string' && w.trim()))) throw new Error('private/config/notion.json: outreach_warm_paths must be a list of schools and employers to search LinkedIn for, e.g. ["Example University", "Example Inc"]; use [] for none.');
  const pages = await client.queryAll(cfg.jobs_data_source_id, { filter: { or: [APPLIED, REJECTED, 'Interviewing', 'Offer'].map((s) => ({ property: 'Status', select: { equals: s } })) } });
  const companyName = new Map();
  const store = openStore(join(dataDir, 'data', 'market.db'));
  const jobs = [];
  try {
    for (const pg of pages) {
      const p = pg.properties;
      const key = readProp(p.Key);
      const status = readProp(p.Status);
      let company = null;
      const rel = p.Company?.relation?.[0]?.id;
      // Company names are needed only for roles that may get outreach rows (not the ones Applied before D142).
      if (rel && status === APPLIED && !pre.has(key)) {
        if (!companyName.has(rel)) companyName.set(rel, readProp((await client.api(`pages/${rel}`)).properties.Name));
        company = companyName.get(rel);
      }
      const pack = key ? store.db.prepare('SELECT k.folder FROM prep_packs k JOIN postings p ON p.id = k.posting_id WHERE p.url_key = ?').get(key) : null;
      jobs.push({ id: pg.id, role: readProp(p.Role), company, family: readProp(p.Family), key, status, appliedOn: readProp(p['Applied on']), outcome: readProp(p.Outcome), packFolder: pack?.folder ?? null, backfilled: pre.has(key) });
    }
  } finally { store.close(); }
  const outreach = (await client.queryAll(oid)).map((pg) => ({ id: pg.id, person: readProp(pg.properties.Person), company: readProp(pg.properties.Company), stage: readProp(pg.properties.Stage), lastTouch: readProp(pg.properties['Last touch']), nextTouch: readProp(pg.properties['Next touch']), postingKey: readProp(pg.properties['Posting key']) }));
  if (findPeople) for (const j of jobs) if (j.status === APPLIED && !j.backfilled && !j.company) throw new Error(`Job Postings row "${j.role}" (${j.key}) has no Company; can't make its outreach rows.`);
  const p = plan({ jobs, outreach, today, findPeople, warmPaths });
  if (!dryRun) {
    for (const a of p.appliedOn) await client.api(`pages/${a.id}`, 'PATCH', { properties: { 'Applied on': date(a.date) } });
    for (const n of p.noReply) await client.api(`pages/${n.id}`, 'PATCH', { properties: { Outcome: select('No reply') } });
    for (const r of p.create) {
      await client.api('pages', 'POST', { parent: { type: 'data_source_id', data_source_id: oid }, properties: {
        Person: title(r.person), Company: text(r.company), Type: select(r.type), Stage: select(r.stage), Play: select('Target team'),
        'Why now': text(r.whyNow), Notes: text(r.notes), 'Next touch': date(r.nextTouch), 'Posting key': text(r.postingKey),
      } });
    }
    for (const n of p.nextTouch) await client.api(`pages/${n.id}`, 'PATCH', { properties: { 'Next touch': date(n.date) } });
    for (const n of p.noResponse) await client.api(`pages/${n.id}`, 'PATCH', { properties: { Stage: select('No response') } });
  }
  const weekly = isWeeklyDay(today, loadConfig(dataDir).weekly_email.day);
  for (const line of report(p, weekly ? scoreboard({ jobs, outreach, today }) : null)) console.log(line);
  if (!findPeople) console.log('"Find person" rows from applications are off (outreach_rows_from_applications in notion.json)');
  if (dryRun) console.log('(dry run: nothing written to Notion)');
}

const [cmd = 'run', ...rest] = process.argv.slice(2);
const cfg = loadNotionConfig(dataDir);
const client = createClient(readToken(dataDir));
if (cmd === 'setup') await setup(client, cfg);
else if (cmd === 'run') await run(client, cfg, localDate(), { dryRun: rest.includes('--dry-run') });
else throw new Error(`Unknown command "${cmd}". Use: setup | run [--dry-run]`);
