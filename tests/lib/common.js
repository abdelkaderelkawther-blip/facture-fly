'use strict';
/*
 * Shared helpers for the Phase 0 safety tests.
 *
 * Privacy rule: this repository is public. Invoice PDFs, their hashes, the golden
 * reference and the reports are PRIVATE and must live OUTSIDE the repository.
 * The private folder is given with --private <dir> or the FLY_PRIVATE_DIR variable;
 * the scripts refuse to run if it is inside the repository.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = path.resolve(__dirname, '..', '..');
const APP_FILES = ['engine.js', 'index.html', 'pdf-lib.min.js', 'fallback-fonts.js', 'pdf.min.mjs', 'pdf.worker.min.mjs'];

// Info-dictionary entries that Fly stamps anew on every export of the same invoice.
// The trailer /ID (also regenerated on every export) is never part of the fingerprint.
const VARIABLE_INFO_KEYS = ['CreationDate', 'ModDate'];

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function privateDir() {
  const dir = arg('--private') || process.env.FLY_PRIVATE_DIR;
  if (!dir) fail('Private folder missing: pass --private <dir> or set FLY_PRIVATE_DIR (see tests/README.md).');
  if (!fs.existsSync(dir)) fail(`Private folder not found: ${dir}`);
  const real = fs.realpathSync(dir);
  const repo = fs.realpathSync(REPO);
  if (real === repo || real.startsWith(repo + path.sep)) fail('Refusing to run: the private folder is inside the public repository. Move it outside.');
  return real;
}

function fail(msg) { console.error('ERROR: ' + msg); process.exit(2); }

function loadPdfLib() { return require(path.join(REPO, 'pdf-lib.min.js')); }

// Loads the application's engine exactly as shipped (files are only read).
function loadEngine() {
  const PDFLib = loadPdfLib();
  const fonts = require(path.join(REPO, 'fallback-fonts.js'));
  const factory = require(path.join(REPO, 'engine.js'));
  return { PDFLib, Engine: factory(PDFLib, fonts) };
}

function appFileHashes() {
  const out = {};
  for (const f of APP_FILES) out[f] = sha256(fs.readFileSync(path.join(REPO, f)));
  return out;
}

/*
 * Normalised fingerprint of a PDF: every indirect object (dictionaries as written,
 * streams decoded), in object-number order, EXCEPT the variable export fields
 * (Info /CreationDate, /ModDate and the trailer /ID). Two exports of the same
 * invoice made at different times have the same normalised fingerprint; any change
 * to page content, fonts, images, amounts or structure changes it.
 */
async function fingerprint(bytes, PDFLib = loadPdfLib()) {
  const { PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } = PDFLib;
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const info = ctx.trailerInfo.Info;
  const infoNum = info instanceof PDFRef ? info.objectNumber : -1;
  const objs = ctx.enumerateIndirectObjects().sort((a, b) => a[0].objectNumber - b[0].objectNumber || a[0].generationNumber - b[0].generationNumber);
  const h = crypto.createHash('sha256');
  for (const [ref, obj] of objs) {
    h.update(`#${ref.objectNumber} ${ref.generationNumber}\n`);
    if (obj instanceof PDFRawStream) {
      const d = obj.dict.clone(ctx); d.delete(PDFName.of('Length'));
      h.update(d.toString());
      let data; try { data = decodePDFRawStream(obj).decode(); } catch (e) { data = obj.contents; }
      h.update(Buffer.from(data));
    } else if (ref.objectNumber === infoNum && obj.clone) {
      const d = obj.clone(ctx); for (const k of VARIABLE_INFO_KEYS) d.delete(PDFName.of(k));
      h.update(d.toString());
    } else {
      h.update(obj.toString());
    }
    h.update('\n');
  }
  h.update(`pages=${doc.getPageCount()}`);
  return h.digest('hex');
}

/*
 * Simulates a second Fly export of the same invoice: same bytes except a different
 * creation date and file ID (same lengths, so the file stays valid).
 * Returns null if the file has neither field in plain text.
 */
function simulateReExport(bytes) {
  let s = Buffer.from(bytes).toString('latin1'); let changed = false;
  s = s.replace(/(\/CreationDate\s*\(D:)(\d{14})/, (m, a, d) => { changed = true; return a + (d === '20000101000000' ? '20010101000000' : '20000101000000'); });
  s = s.replace(/(\/ID\s*\[\s*<)([0-9A-Fa-f]+)(>\s*<)([0-9A-Fa-f]+)(>)/, (m, a, x, b, y, c) => {
    changed = true; const rot = (hex) => hex.replace(/[0-9A-Fa-f]/g, (ch) => ((parseInt(ch, 16) + 1) % 16).toString(16).toUpperCase());
    return a + rot(x) + b + rot(y) + c;
  });
  return changed ? new Uint8Array(Buffer.from(s, 'latin1')) : null;
}

/* Changes ONE character of the page drawing (a coordinate) to prove the fingerprint detects real changes. */
async function tamperOneNumber(bytes, PDFLib = loadPdfLib()) {
  const { PDFDocument, PDFName, PDFArray, PDFRawStream, decodePDFRawStream } = PDFLib;
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = doc.getPages()[0].node; const c = page.get(PDFName.of('Contents'));
  let ref = c; const v = doc.context.lookup(c); if (v instanceof PDFArray) ref = v.get(0);
  const obj = doc.context.lookup(ref); if (!(obj instanceof PDFRawStream)) return null;
  let s = Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1');
  const m = /(\d)(\.?\d*\s+-?\d+\.?\d*\s+Td)/.exec(s); if (!m) return null;
  s = s.slice(0, m.index) + ((+m[1] + 1) % 10) + s.slice(m.index + 1);
  doc.context.assign(ref, doc.context.flateStream(Buffer.from(s, 'latin1')));
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

function listPdfs(dir) { return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.pdf$/i.test(f)).sort() : []; }

function hashTree(dir) {
  const out = {};
  for (const sub of ['originals', 'references']) for (const f of listPdfs(path.join(dir, sub))) out[`${sub}/${f}`] = sha256(fs.readFileSync(path.join(dir, sub, f)));
  return out;
}

module.exports = { REPO, APP_FILES, VARIABLE_INFO_KEYS, sha256, arg, privateDir, fail, loadPdfLib, loadEngine, appFileHashes, fingerprint, simulateReExport, tamperOneNumber, listPdfs, hashTree };
