// Cover letter .docx (D138): a valid zip with the Word parts, the letter's text and bold labels in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync, crc32 } from 'node:zlib';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { coverLetterDocx, letterParagraphs, inlineRuns, documentXml } from './docx.mjs';
import { coverDocx } from '../scripts/packs.mjs';

/** Read a zip back through its central directory: { name → text }. Checks each CRC. */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end > 0, 'end-of-archive record');
  const count = buf.readUInt16LE(end + 10); let p = buf.readUInt32LE(end + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const crc = buf.readUInt32LE(p + 16), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString();
    const dataAt = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const raw = inflateRawSync(buf.subarray(dataAt, dataAt + size));
    assert.equal(crc32(raw), crc, `CRC of ${name}`);
    out[name] = raw.toString('utf8');
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

const LETTER = 'Dear Hiring Team,\n\nI am applying for the Chief of Staff role at Acme & Co.\n\n**Scoping:** I turned a vague ask into a <dashboard>.\n\nSincerely,\nPat Doe\n';
const PAT = { name: 'Pat Doe', email: 'pat@example.com', phone: '555-0100', location: 'Brooklyn, NY', linkedin: 'linkedin.com/in/pat' };

test('cover letter .docx: the Word parts, the letterhead, the text, escaped', () => {
  const files = unzip(coverLetterDocx(LETTER, PAT));
  assert.deepEqual(Object.keys(files).sort(), ['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'word/_rels/document.xml.rels', 'word/document.xml', 'word/styles.xml']);
  const doc = files['word/document.xml'];
  assert.match(doc, /<w:b\/><w:sz w:val="32"\/>.*Pat Doe/); // name, bold and larger
  assert.match(doc, /Brooklyn, NY · pat@example\.com · 555-0100 · linkedin\.com\/in\/pat/);
  assert.match(doc, /Acme &amp; Co\./);
  assert.match(doc, /&lt;dashboard&gt;/);
  assert.match(doc, /<w:b\/><\/w:rPr><w:t xml:space="preserve">Scoping:<\/w:t>/); // **label** stays bold
  assert.ok(!doc.includes('**'));
  assert.match(doc, /Sincerely,<\/w:t><\/w:r><w:r><w:br\/><\/w:r><w:r><w:t xml:space="preserve">Pat Doe/); // one line break, same paragraph
});

test('cover letter .docx: paragraphs and bold runs', () => {
  assert.deepEqual(letterParagraphs('A\n\nB\nC\n\n\nD'), [['A'], ['B', 'C'], ['D']]);
  assert.equal(inlineRuns('plain'), '<w:r><w:t xml:space="preserve">plain</w:t></w:r>');
  assert.equal((inlineRuns('**L:** text').match(/<w:r>/g) || []).length, 2);
  assert.doesNotMatch(documentXml('Hi', {}), /<w:sz w:val="32"/); // no name → no letterhead
  // LinkedIn as cv-payload.json stores it: a link object, shown by its display text.
  assert.match(documentXml('Hi', { name: 'P', linkedin: { url: 'https://linkedin.com/in/p', display: 'linkedin.com/in/p' } }), /> ?linkedin\.com\/in\/p</);
  assert.throws(() => documentXml('Hi', { name: 'P', phone: { n: 1 } }), /candidate\.phone has an unexpected shape/);
});

test('cover letter .docx: same input, same bytes; an empty letter fails loudly', () => {
  assert.ok(coverLetterDocx(LETTER, PAT).equals(coverLetterDocx(LETTER, PAT)));
  assert.throws(() => coverLetterDocx('  \n', PAT), /cover letter is empty/);
});

test('cover-docx command: writes the .docx from a pack folder; a missing letter throws', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-'));
  writeFileSync(join(dir, 'cover-letter.md'), LETTER);
  writeFileSync(join(dir, 'cv-payload.json'), JSON.stringify({ candidate: PAT }));
  coverDocx([dir]);
  assert.match(unzip(readFileSync(join(dir, 'cover-letter.docx')))['word/document.xml'], /Chief of Staff/);
  const empty = mkdtempSync(join(tmpdir(), 'pack-'));
  assert.throws(() => coverDocx([empty]), /ENOENT/);
  assert.ok(!existsSync(join(empty, 'cover-letter.docx')));
  assert.throws(() => coverDocx([]), /Usage/);
});
