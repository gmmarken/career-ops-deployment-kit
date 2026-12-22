// YC leads (D132): roles that YC's Work at a Startup lists, found through Google results
// (Serper), never by opening YC's pages. YC's Terms of Use forbid robots and scraping on its
// sites, so only Google's title, snippet and link are used.
//
// For each role found: if the company posts the same role on a job board we read (Ashby,
// Greenhouse, Lever), that board is added and the normal scan reads and grades it. If not,
// the role is a lead: it goes in the morning text and on a Notion row marked "Lead", ungraded,
// for the candidate to open by hand. Pure functions here; no file or network access.

import { companyKey } from './classify.mjs';

/** Job pages on YC's sites that Google indexes. */
const WAAS_JOB = /^https?:\/\/(?:www\.)?workatastartup\.com\/jobs\/(\d+)\/?$/i;
const YC_JOB = /^https?:\/\/(?:www\.)?ycombinator\.com\/companies\/([a-z0-9-]+)\/jobs\/([A-Za-z0-9]+)(?:-[a-z0-9-]*)?\/?$/;

/** Is this link a YC job page (Work at a Startup or ycombinator.com/companies/…/jobs/…)? */
export const isYcJobLink = (link) => WAAS_JOB.test(String(link ?? '')) || YC_JOB.test(String(link ?? ''));

/** A YC job link whose Google title doesn't say which part is the role and which the company (D141). */
export class YcTitleError extends Error {
  constructor(title, url) {
    super(`YC result "${title ?? ''}" (${url}) doesn't say which part is the role and which the company.`);
    this.name = 'YcTitleError';
    this.title = String(title ?? '');
    this.url = url;
  }
}

// Words that mark a job title. In "Kobalt Labs - Software Engineer" only one side has one.
const ROLE_WORD = /\b(engineer|engineering|manager|strategist|designer|lead|intern|internship|director|analyst|scientist|associate|head|founding|specialist|consultant|operations|developer|representative|executive|officer|architect|researcher|recruiter|counsel|accountant|marketer|writer|technician|administrator|coordinator|generalist|chief|vp|deployed|staff|principal)\b/i;
const letters = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const BATCH = /\s+\(([A-Z]\d{2})\)$/;
const nameFromSlug = (slug) => slug.replace(/-\d+$/, '').split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

/**
 * A lead from one search result, or null when the link isn't a YC job page.
 * Google titles come in several shapes (D132, D141):
 *   "Founding Deployment Strategist at Fernhill (W25)", "Deployment Strategist at Encord | Y Combinator",
 *   "Kobalt Labs - Software Engineer (Full Stack)", "Forward Deployed Engineer - Flair Labs",
 *   and on ycombinator.com/companies/<slug>/jobs/… the role alone (the company is in the link).
 * Throws YcTitleError when the title doesn't say which part is the company (a role alone on a
 * Work at a Startup link, a company tagline, or "A - B" where both or neither side reads as a role),
 * so it's listed for the candidate instead of guessed at.
 */
export function leadFromResult({ link, title, snippet }) {
  const url = String(link ?? '').split(/[?#]/)[0];
  const waas = url.match(WAAS_JOB);
  const yc = url.match(YC_JOB);
  if (!waas && !yc) return null;
  const slug = yc ? yc[1] : null;
  const t = String(title ?? '').replace(/\s*[|·–-]\s*(?:Y Combinator|Work at a Startup|YC)\s*$/i, '').trim();
  const lead = (role, company, batch = null) => ({
    url, title: role.trim(), company: company.trim(), batch, yc_slug: slug,
    snippet: snippet ? String(snippet).trim().slice(0, 500) : null,
  });
  const at = t.match(/^(.+)\s+at\s+(.+?)(?:\s+\(([A-Z]\d{2})\))?$/);
  if (at) return lead(at[1], at[2], at[3] ?? null);
  const sides = t.split(/\s+[-–|]\s+/);
  if (sides.length === 2) {
    const [a, b] = sides.map((x) => x.trim());
    const batchOf = (c) => c.match(BATCH)?.[1] ?? null;
    const clean = (c) => c.replace(BATCH, '');
    // The link's company name settles it; otherwise exactly one side must read as a role.
    if (slug && letters(clean(a)) === letters(nameFromSlug(slug))) return lead(b, clean(a), batchOf(a));
    if (slug && letters(clean(b)) === letters(nameFromSlug(slug))) return lead(a, clean(b), batchOf(b));
    const ra = ROLE_WORD.test(a), rb = ROLE_WORD.test(b);
    if (ra && !rb) return lead(a, clean(b), batchOf(b));
    if (rb && !ra) return lead(b, clean(a), batchOf(a));
  }
  // A ycombinator.com job link names the company; the title is the role.
  if (slug && t && !sides.slice(1).length) return lead(t, nameFromSlug(slug));
  throw new YcTitleError(title, url);
}

/** A role title reduced to letters and digits, for matching across sites. */
export const normTitle = (t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** One lead identity per company + role, whichever YC site the link came from. */
export const leadKey = (company, title) => `${companyKey(company)}|${normTitle(title)}`;

/**
 * Board names to try for a company on Ashby, Greenhouse and Lever, most likely first:
 * YC's own slug ("credal-ai"), the name run together ("credalai"), hyphenated ("credal-ai"),
 * and without a trailing ".ai"/"AI"/"Labs"/"HQ" ("credal").
 */
export function boardNameGuesses(company, ycSlug = null) {
  const lower = String(company).toLowerCase().trim();
  const words = lower.replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const out = [];
  const add = (s) => { if (s && !out.includes(s)) out.push(s); };
  add(ycSlug && !/-\d+$/.test(ycSlug) ? ycSlug : null); // "glimpse-2" is YC's way to tell two companies apart, not a board name
  add(words.join(''));
  add(words.join('-'));
  const core = words.filter((w, i) => !(i > 0 && /^(ai|labs?|hq|inc|io|app|co|com|technologies|tech)$/.test(w)));
  add(core.join(''));
  return out;
}

/** The ATS that may hold a YC company's roles. Rippling boards aren't guessed (their names are long ids). */
export const GUESS_ATS = ['ashby', 'greenhouse', 'lever'];

/** "HTTP 404" from a board read = no board by that name. Anything else is a real problem. */
export const isNotFound = (message) => /\bHTTP 404\b/.test(String(message ?? ''));

/**
 * Find the board that lists this lead's role. `listJobs(board)` returns the board's open
 * postings ([{ title }]) and throws on failure. Returns { board } when a guessed board lists a
 * role with the same title; { board: null, boardsWithoutRole: [...] } when no board does;
 * throws when a board can't be read for any reason other than "not found", so the lead is
 * tried again next run instead of being called board-less on a guess.
 */
export async function findLeadBoard(lead, listJobs) {
  const want = normTitle(lead.title);
  const boardsWithoutRole = [];
  for (const name of boardNameGuesses(lead.company, lead.yc_slug)) {
    for (const ats of GUESS_ATS) {
      const board = `${ats}:${name}`;
      let jobs;
      try { jobs = await listJobs(board); } catch (err) {
        if (isNotFound(err.message)) continue;
        throw new Error(`Couldn't check ${board} for ${lead.company} — ${lead.title}: ${err.message}`);
      }
      if (!Array.isArray(jobs)) throw new Error(`The ${board} reader returned no job list.`);
      // A board with this role is the company's (a same-named other company won't list it).
      if (jobs.some((j) => { const t = normTitle(j.title); return t && (t === want || t.includes(want) || want.includes(t)); })) return { board };
      boardsWithoutRole.push(board);
    }
  }
  return { board: null, boardsWithoutRole };
}

/** "Fernhill — Founding Deployment Strategist" for the morning text. */
export const leadLabel = (l) => `${l.company} — ${l.title}`;
