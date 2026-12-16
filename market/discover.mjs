// Search-engine discovery run (D66, D69): once every `every_days`, search for the target titles
// on readable job-board sites in New York, and add each company board found to the scan.
// Spending is capped per run (`max_credits_per_run`); one search page = one credit.
// `core_titles` are searched first, every run. `rotating_titles` share what's left of the cap,
// each run continuing where the last one stopped, so every title gets its turn.

import { existsSync, readFileSync } from 'node:fs';
import { buildQueries, boardsFromLinks } from '../extractor/serper.mjs';
import { urlKey } from './store.mjs';
import { leadFromResult, leadKey, findLeadBoard, YcTitleError } from './yc-leads.mjs';

export const SOURCE = 'serper';
export const ROTATE_KEY = 'serper_rotation_next';
const DAY_MS = 86_400_000;

/** Check and return the serper settings from sources.json. */
export function checkSerperConfig(cfg, where = 'sources.json') {
  const s = cfg?.serper;
  if (!s || typeof s !== 'object') throw new Error(`${where}: "serper" settings are missing. See market/sources.example.json.`);
  for (const k of ['every_days', 'max_credits_per_run', 'max_pages']) {
    if (!Number.isInteger(s[k]) || s[k] < 1) throw new Error(`${where}: serper.${k} must be a whole number of at least 1.`);
  }
  if ('titles' in s) throw new Error(`${where}: serper.titles was split in two (D69): core_titles (searched every run) and rotating_titles (take turns). See market/sources.example.json.`);
  if (!Array.isArray(s.core_titles) || !s.core_titles.length) throw new Error(`${where}: serper.core_titles must be a non-empty list.`);
  if (!Array.isArray(s.rotating_titles)) throw new Error(`${where}: serper.rotating_titles must be a list (it may be empty).`);
  const all = [...s.core_titles, ...s.rotating_titles].map((t) => String(t).toLowerCase());
  if (new Set(all).size !== all.length) throw new Error(`${where}: a title is listed twice in serper.core_titles / rotating_titles.`);
  planQueries(s, 0); // checks titles and places
  return s;
}

/**
 * The searches for one run, in order: every core search, then the rotating searches starting
 * at position `next` and wrapping around. Returns [{ q, ats, title, rotating }].
 */
export function planQueries(cfg, next = 0) {
  const core = buildQueries({ titles: cfg.core_titles, places: cfg.places }).map((x) => ({ ...x, rotating: false }));
  const rot = cfg.rotating_titles.length ? buildQueries({ titles: cfg.rotating_titles, places: cfg.places }).map((x) => ({ ...x, rotating: true })) : [];
  const start = rot.length ? ((Number(next) || 0) % rot.length + rot.length) % rot.length : 0;
  return [...core, ...rot.slice(start), ...rot.slice(0, start)];
}

/**
 * Calendar days between two moments on the Mac's own calendar (D119): yesterday 7:40 AM to today
 * 7:35 AM is 1 day, though it's under 24 hours.
 */
export function calendarDaysSince(lastAt, now = new Date()) {
  const day = (d) => { const x = new Date(d); return Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()) / DAY_MS; };
  return day(now) - day(lastAt);
}

/** Is a run due once every `everyDays` calendar days? Only a run that finished OK counts. */
export function dueEvery(lastOkAt, everyDays, now = new Date()) {
  if (!lastOkAt) return { due: true, nextInDays: 0 };
  const left = everyDays - calendarDaysSince(lastOkAt, now);
  return left <= 0 ? { due: true, nextInDays: 0 } : { due: false, nextInDays: left };
}

/** Is a discovery run due? Returns { due, nextInDays }. */
export const discoveryDue = dueEvery;

/**
 * One discovery run. `search(q, page)` returns results ([{ link, title, snippet }], or bare links).
 * A full first page (10 results) that turned up a new board or YC lead earns the next page,
 * up to max_pages, while credits last.
 * An error that means every search would fail (bad key, no credits) stops the run.
 * A board not yet known is added only if `readable(board)` succeeds (one free read of the
 * board), so a dead or unreadable board doesn't fail every daily scan. It is listed instead,
 * and tried again next run.
 * YC job pages in the results (D132) are never opened: each is checked against the company's
 * likely Ashby/Greenhouse/Lever boards with `listJobs(board)` (the board's open postings). A
 * board listing the role is added; otherwise the role is recorded as a lead to open by hand.
 * Returns { searches, credits, found, added: [{board, q}], unreadable: [{board, why}], capped, stopped, errors: [],
 *   leads: [{ id, company, title, url }] (new, board-less), ycBoards: [{ board, company, title }] (YC roles found on a board),
 *   ycUnreadable: [{ title, url }] (YC results whose title doesn't name the company; each listed once, D141),
 *   rotation: { total, done, nextTitle } }.
 */
/** Meta key: YC result links already listed as unreadable, so each is listed once (D141). */
const YC_UNREADABLE_KEY = 'yc_unreadable_listed';

export async function runDiscovery(store, cfg, search, { pause = () => Promise.resolve(), readable = async () => {}, known = new Set(), listJobs = null } = {}) {
  const out = { searches: 0, credits: 0, found: 0, added: [], unreadable: [], capped: false, stopped: false, errors: [], leads: [], ycBoards: [], ycUnreadable: [] };
  const knownRoles = new Set(store.postings().map((p) => leadKey(p.company, p.title)));
  const knownKeys = new Set(store.postings().map((p) => p.url_key));
  const seenLeads = new Set();
  const unreadableSeen = new Set(JSON.parse(store.getMeta(YC_UNREADABLE_KEY) ?? '[]'));
  // One YC result → a board added, a new lead, or nothing new. Returns true when something is new.
  const handleYc = async (r, q) => {
    let lead;
    try { lead = leadFromResult(r); } catch (err) {
      if (!(err instanceof YcTitleError)) { out.errors.push(err.message); return false; }
      // D141: a title that doesn't say which part is the company is listed once for the candidate to open, not a failure.
      const k = urlKey(err.url);
      if (!unreadableSeen.has(k)) { unreadableSeen.add(k); out.ycUnreadable.push({ title: err.title, url: err.url }); }
      return false;
    }
    if (!lead) return false;
    const key = leadKey(lead.company, lead.title);
    if (seenLeads.has(key)) return false;
    seenLeads.add(key);
    if (store.lead(key)) { store.seeLeadAgain(key); return false; }
    const uKey = urlKey(lead.url);
    if (knownRoles.has(key) || knownKeys.has(uKey)) return false; // already a posting (read from a board, or graded by hand)
    if (!listJobs) throw new Error('runDiscovery: a YC result needs listJobs to check the company\'s job boards.');
    let found;
    try { found = await findLeadBoard(lead, listJobs); } catch (err) { out.errors.push(err.message); return false; } // tried again next run
    const base = { lead_key: key, url: lead.url, url_key: uKey, source: 'yc', company: lead.company, title: lead.title, batch: lead.batch, snippet: lead.snippet, query: q };
    if (found.board) {
      if (!have.has(found.board) && store.addBoard(found.board, lead.company, SOURCE, q).added) { out.added.push({ board: found.board, q }); have.add(found.board); }
      store.addLead({ ...base, board: found.board });
      out.ycBoards.push({ board: found.board, company: lead.company, title: lead.title });
      return true;
    }
    const note = found.boardsWithoutRole.length ? `A board named ${found.boardsWithoutRole.join(', ')} exists but doesn't list this role, so it wasn't added (it may be another company's).` : null;
    store.company(lead.company);
    const id = store.addLead({ ...base, board: null, note });
    out.leads.push({ id, company: lead.company, title: lead.title, url: lead.url });
    return true;
  };
  const seen = new Set();
  const have = new Set([...known, ...store.boards().map((b) => b.board)]);
  const rotTotal = cfg.rotating_titles.length ? buildQueries({ titles: cfg.rotating_titles, places: cfg.places }).length : 0;
  const from = rotTotal ? (Number(store.getMeta(ROTATE_KEY)) || 0) % rotTotal : 0;
  let rotDone = 0;
  // Save where the rotation stopped, so the next run picks up from there.
  const finish = (extra = {}) => {
    store.setMeta(YC_UNREADABLE_KEY, JSON.stringify([...unreadableSeen].slice(-1000)));
    const nextPos = rotTotal ? (from + rotDone) % rotTotal : 0;
    if (rotTotal) store.setMeta(ROTATE_KEY, nextPos);
    const next = rotTotal ? planQueries(cfg, nextPos).find((x) => x.rotating) : null;
    return { ...out, ...extra, rotation: { total: rotTotal, done: rotDone, nextTitle: next?.title ?? null } };
  };
  for (const { q, rotating } of planQueries(cfg, from)) {
    for (let page = 1; page <= cfg.max_pages; page++) {
      if (out.credits >= cfg.max_credits_per_run) { out.capped = true; break; }
      let results;
      try {
        await pause();
        out.credits++;
        results = (await search(q, page)).map((r) => (typeof r === 'string' ? { link: r } : r));
      } catch (err) {
        out.errors.push(err.message);
        if ([400, 401, 403].includes(err.status)) return finish({ stopped: true });
        if (page === 1 && rotating) rotDone++; // tried; reported above, retried when its turn comes again
        break;
      }
      if (page === 1 && rotating) rotDone++;
      if (page === 1) out.searches++;
      let newHere = 0;
      const links = results.map((r) => r.link);
      for (const r of results) if (await handleYc(r, q)) newHere++;
      for (const board of boardsFromLinks(links)) {
        if (seen.has(board)) continue;
        seen.add(board); out.found++;
        if (have.has(board)) continue;
        try { await readable(board); } catch (err) { out.unreadable.push({ board, why: err.message }); continue; }
        const company = board.slice(board.indexOf(':') + 1);
        if (store.addBoard(board, company, SOURCE, q).added) { out.added.push({ board, q }); have.add(board); newHere++; }
      }
      if (links.length < 10 || newHere === 0) break;
    }
    if (out.capped) break;
  }
  return finish();
}

/** Read and check <data dir>/config/sources.json: investor boards and the Serper block. Missing file = clear error. */
export function loadSourcesFile(path) {
  if (!existsSync(path)) throw new Error(`${path} not found. Copy market/sources.example.json there and list the investor job boards to read.`);
  let cfg;
  try { cfg = JSON.parse(readFileSync(path, 'utf-8')); } catch (e) { throw new Error(`${path} is not valid JSON: ${e.message}`); }
  for (const key of ['getro_boards', 'a16z_boards']) {
    if (!Array.isArray(cfg[key])) throw new Error(`${path}: "${key}" must be a list (it can be empty). See market/sources.example.json.`);
    for (const b of cfg[key]) if (!b?.name || !/^https:\/\//.test(b?.url ?? '')) throw new Error(`${path}: each ${key} entry needs a "name" and an https "url".`);
  }
  checkSerperConfig(cfg, path);
  return cfg;
}
