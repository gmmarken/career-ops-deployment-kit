// Application outcomes and networking follow-through (D142). Pure logic: what to change in
// Notion today, given the Job Postings and Outreach rows. scripts/outreach.mjs does the reading
// and writing. Nothing here contacts anyone: the kit only fills dates, makes "find a person" rows
// with LinkedIn search strings to paste by hand, and lists what's due in the morning text.

export const APPLIED = 'Applied';
export const REJECTED = 'Rejected';
export const OUTCOMES = ['No reply', 'Auto-reject', 'After recruiter screen', 'After hiring manager', 'After take-home', 'Final round', 'Offer'];

/** Job Postings columns added by D142: yours to edit; the kit only fills them when empty. */
export const JOBS_V8 = {
  'Applied on': { date: {} },
  Outcome: { select: { options: OUTCOMES.map((name) => ({ name, color: name === 'Offer' ? 'green' : name === 'No reply' ? 'gray' : 'red' })) } },
  Referral: { checkbox: {} },
};

// Outreach stages. The first, Followed up and the rest already existed in the Outreach database;
// "To contact" means a person is found and the note is ready to send.
export const STAGE = { find: 'Find person', ready: 'To contact', sent: 'Messaged', followed: 'Followed up', none: 'No response', warm: 'Staying warm' };
export const STAGES = ['Find person', 'To contact', 'Messaged', 'Followed up', 'Replied', 'Call booked', 'Call done', 'Staying warm', 'Referral', 'No response'];
const REPLIED = ['Replied', 'Call booked', 'Call done', 'Referral'];
const ACTION = { 'Find person': 'find a person', 'To contact': 'send the note', Messaged: 'follow up', 'Staying warm': 'check in' };

export const NO_REPLY_DAYS = 21; // Applied this long ago, no outcome yet → "No reply"
export const FOLLOW_UP_DAYS = 7; // a message sent → one follow-up a week later
export const GIVE_UP_DAYS = 10; // after the follow-up → "No response"
export const NEW_ROWS_WITHIN = 14; // only applications this recent get "find a person" rows
export const DUE_SHOWN = 3;

/** YYYY-MM-DD plus n days (calendar days, UTC so no daylight-saving drift). */
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const FAMILY_WORDS = {
  deployment_ai_strategist: ['deployment', 'forward deployed', 'solutions'],
  strategy_operations: ['strategy operations', 'bizops', 'business operations'],
  bizops_so: ['strategy operations', 'bizops', 'business operations'],
  chief_of_staff: ['chief of staff', 'founder', 'CEO'],
};
export const WARM_PATHS = ['Slalom', 'University of Washington', 'Seattle University', 'H&R Block'];

/** LinkedIn search strings for one company, to paste by hand (the kit never opens LinkedIn). */
export function searchTerms(company, family) {
  const q = `"${company}"`;
  const words = FAMILY_WORDS[family] ?? ['strategy', 'operations'];
  return {
    team: words.map((w) => `${q} ${/\s/.test(w) ? `"${w}"` : w}`),
    recruiter: `${q} recruiter`,
    warm: WARM_PATHS.map((w) => `${q} ${/\s|&/.test(w) ? `"${w}"` : w}`),
  };
}

function rowsFor(job, today) {
  const t = searchTerms(job.company, job.family);
  const why = `Applied ${job.appliedOn} to ${job.role}.`;
  const drafts = job.packFolder ? ` Note drafts: ${job.packFolder}/outreach.md.` : '';
  const warm = `Warm paths first (LinkedIn search): ${t.warm.join(' · ')}`;
  return [
    { person: `Find: hiring manager / team lead at ${job.company}`, type: 'Ops / hiring manager', notes: `LinkedIn search: ${t.team.join(' · ')}.${drafts}\n${warm}` },
    { person: `Find: peer on the team at ${job.company}`, type: 'Team peer', notes: `LinkedIn search: ${t.team[0]} · ${t.recruiter}.${drafts}\n${warm}` },
  ].map((r) => ({ ...r, company: job.company, postingKey: job.key, stage: STAGE.find, whyNow: why, nextTouch: addDays(today, 2) }));
}

/**
 * Today's changes. jobs: [{id, role, company, family, key, status, appliedOn, outcome, packFolder}];
 * outreach: [{id, person, company, stage, lastTouch, nextTouch, postingKey}]. Nothing a person
 * entered is overwritten: dates and outcomes are filled only when empty. findPeople: false makes no
 * "Find person" rows from applications (D144); everything else still runs.
 */
export function plan({ jobs, outreach, today, findPeople = true }) {
  const appliedOn = []; const noReply = []; const create = []; const nextTouch = []; const noResponse = [];
  const keysWithRows = new Set(outreach.map((o) => o.postingKey).filter(Boolean));
  for (const j of jobs) {
    if (j.status !== APPLIED) continue;
    // The day the kit first sees "Applied" (the run is daily, so within a day). Rows already
    // Applied before this existed stay empty: their real date isn't known, and isn't guessed.
    const applied = j.appliedOn ?? (j.backfilled ? null : today);
    if (!j.appliedOn && applied) appliedOn.push({ id: j.id, date: applied });
    if (!applied) continue;
    if (!j.outcome && applied <= addDays(today, -NO_REPLY_DAYS)) noReply.push({ id: j.id });
    if (findPeople && j.key && !keysWithRows.has(j.key) && applied >= addDays(today, -NEW_ROWS_WITHIN)) create.push(...rowsFor({ ...j, appliedOn: applied }, today));
  }
  for (const o of outreach) {
    if (o.stage === STAGE.sent && o.lastTouch && !o.nextTouch) nextTouch.push({ id: o.id, date: addDays(o.lastTouch, FOLLOW_UP_DAYS) });
    if (o.stage === STAGE.followed && o.lastTouch && o.lastTouch <= addDays(today, -GIVE_UP_DAYS)) noResponse.push({ id: o.id });
  }
  const planned = new Map(nextTouch.map((n) => [n.id, n.date]));
  const due = [...outreach.map((o) => ({ ...o, nextTouch: o.nextTouch ?? planned.get(o.id) ?? null })), ...create]
    .filter((o) => ACTION[o.stage] && o.nextTouch && o.nextTouch <= today)
    .sort((a, b) => a.nextTouch.localeCompare(b.nextTouch));
  return { appliedOn, noReply, create, nextTouch, noResponse, due };
}

/** The week's scoreboard (Sundays): messages, replies and application outcomes. */
export function scoreboard({ jobs, outreach, today }) {
  const since = addDays(today, -7);
  const recent = outreach.filter((o) => o.lastTouch && o.lastTouch > since);
  const sent = recent.filter((o) => [STAGE.sent, STAGE.followed].includes(o.stage) || REPLIED.includes(o.stage)).length;
  const replies = recent.filter((o) => REPLIED.includes(o.stage)).length;
  const referrals = recent.filter((o) => o.stage === 'Referral').length;
  const outcomes = {};
  for (const j of jobs) if (j.outcome) outcomes[j.outcome] = (outcomes[j.outcome] ?? 0) + 1;
  const applied = jobs.filter((j) => [APPLIED, REJECTED, 'Interviewing', 'Offer'].includes(j.status)).length;
  return { sent, replies, referrals, outcomes, applied };
}

/** The step's output lines; scripts/daily.mjs reads the 🤝 lines into the morning text. */
export function report(p, board = null) {
  const lines = [];
  if (p.appliedOn.length) lines.push(`Applied on: filled for ${p.appliedOn.length} role(s) marked Applied today`);
  if (p.noReply.length) lines.push(`Outcome "No reply": ${p.noReply.length} role(s) applied ${NO_REPLY_DAYS}+ days ago with no answer`);
  if (p.create.length) lines.push(`Outreach rows added: ${p.create.length} ("Find person", with LinkedIn search terms)`);
  if (p.nextTouch.length) lines.push(`Follow-ups scheduled: ${p.nextTouch.length}`);
  if (p.noResponse.length) lines.push(`Marked "No response" ${GIVE_UP_DAYS} days after the follow-up: ${p.noResponse.length}`);
  if (p.due.length) {
    const shown = p.due.slice(0, DUE_SHOWN).map((o) => `${o.person.replace(/^Find: /, '')} (${o.company}): ${ACTION[o.stage]}`);
    lines.push(`🤝 Networking today (${p.due.length} due): ${shown.join(' · ')}${p.due.length > DUE_SHOWN ? ` · +${p.due.length - DUE_SHOWN} more` : ''}`);
  }
  if (board) {
    const out = Object.entries(board.outcomes).map(([k, n]) => `${n} ${k}`).join(', ') || 'none recorded yet';
    lines.push(`🤝 This week: ${board.sent} message(s) sent · ${board.replies} repl${board.replies === 1 ? 'y' : 'ies'} · ${board.referrals} referral(s). Outcomes so far (${board.applied} applied): ${out}`);
  }
  if (!lines.length) lines.push('Outreach: nothing due, nothing to update');
  return lines;
}
