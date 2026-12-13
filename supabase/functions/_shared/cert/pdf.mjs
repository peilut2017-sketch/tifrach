// Server-side certificate PDF: A4, embedded Hebrew font (Heebo, OFL), full RTL, letterhead images from Storage.
// Template body format (plain text, after {{variables}} are filled):
//   "# text"   → centred bold heading        blank line → paragraph gap        anything else → right-aligned paragraph
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { cleanText, visualRuns, runsWidth, wrapLogical } from './bidi.mjs';

const A4 = [595.28, 841.89];

function isPng(b) { return b && b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47; }
function isJpg(b) { return b && b.length > 3 && b[0] === 0xff && b[1] === 0xd8; }
async function embedImage(pdf, bytes) {
  if (!bytes || !bytes.length) return null;
  try { return isPng(bytes) ? await pdf.embedPng(bytes) : isJpg(bytes) ? await pdf.embedJpg(bytes) : null; } catch { return null; }
}
function fit(img, maxW, maxH) { const k = Math.min(maxW / img.width, maxH / img.height, 1); return { w: img.width * k, h: img.height * k }; }

/**
 * @param {object} o
 * @param {string} o.title        document heading (usually the certificate type name)
 * @param {string} o.body         rendered template text (plain)
 * @param {string} [o.orgName]    printed under the logo / as the letterhead when there is no logo
 * @param {string} [o.footer]     letterhead footer (association details)
 * @param {Uint8Array} [o.logo] [o.signature] [o.stamp]   PNG/JPEG bytes
 * @param {{regular:Uint8Array,bold:Uint8Array}} o.fonts  TTF bytes
 * @returns {Promise<{bytes:Uint8Array, truncated:boolean}>}  truncated = the text did not fit on one page
 */
export async function renderCertificatePdf(o) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const regular = await pdf.embedFont(o.fonts.regular, { subset: true });
  const bold = await pdf.embedFont(o.fonts.bold, { subset: true });
  pdf.setTitle(cleanText(o.title || 'אישור'));
  pdf.setProducer('tifrach'); pdf.setCreator('tifrach');

  // Drop characters the font can't draw (pdf-lib throws on them) instead of failing the whole certificate.
  const cs = new Set(regular.getCharacterSet());
  const safe = (s) => [...cleanText(s)].map((c) => (c === '\n' || c === ' ' || cs.has(c.codePointAt(0)) ? c : '?')).join('');

  const [PW, PH] = A4, M = 62, W = PW - 2 * M;
  const page = pdf.addPage(A4);
  const ink = rgb(0.1, 0.1, 0.14), grey = rgb(0.4, 0.42, 0.48), line = rgb(0.75, 0.78, 0.84);
  // Draws one logical line; `right` is the right edge (RTL) — chunks are laid out left→right.
  const drawRuns = (text, size, font, x0, y, color) => {
    let x = x0;
    for (const r of visualRuns(text)) { page.drawText(r, { x, y, size, font, color }); x += font.widthOfTextAtSize(r, size); }
  };
  const lineWidth = (text, size, font) => runsWidth(visualRuns(text), font, size);
  const drawRtl = (text, size, font, right, y, color = ink) => drawRuns(text, size, font, right - lineWidth(text, size, font), y, color);
  const drawCentre = (text, size, font, y, color = ink) => drawRuns(text, size, font, (PW - lineWidth(text, size, font)) / 2, y, color);

  // ── letterhead ──
  let y = PH - 50;
  const logo = await embedImage(pdf, o.logo);
  if (logo) { const { w, h } = fit(logo, 170, 80); page.drawImage(logo, { x: (PW - w) / 2, y: y - h, width: w, height: h }); y -= h + 8; }
  if (o.orgName) { drawCentre(safe(o.orgName), logo ? 12 : 20, bold, y - (logo ? 12 : 20), logo ? grey : ink); y -= logo ? 22 : 34; }
  page.drawLine({ start: { x: M, y: y - 4 }, end: { x: PW - M, y: y - 4 }, thickness: 0.8, color: line });
  y -= 34;

  // ── title + body ──
  if (o.title) { drawCentre(safe(o.title), 22, bold, y); y -= 38; }
  const size = 13.5, lh = size * 1.75, minY = 150;
  const lines = [];
  for (const raw of String(o.body || '').replace(/\r/g, '').split('\n')) {
    const head = /^#\s+(.*)$/.exec(raw);
    if (head) { lines.push({ head: true, text: safe(head[1]) }); continue; }
    if (!raw.trim()) { lines.push({ gap: true }); continue; }
    for (const l of wrapLogical(safe(raw), W, (s) => lineWidth(s, size, regular))) lines.push({ text: l });
  }
  let truncated = false;
  for (const l of lines) {
    if (l.gap) { y -= lh * 0.55; continue; }
    if (y < minY) { truncated = true; break; } // a certificate is one page; the preview warns about this
    if (l.head) { drawCentre(l.text, 16, bold, y); y -= lh * 1.1; continue; }
    drawRtl(l.text, size, regular, PW - M, y); y -= lh;
  }

  // ── signature + stamp (bottom left, like on a printed letter) ──
  const sig = await embedImage(pdf, o.signature), stamp = await embedImage(pdf, o.stamp);
  let sx = M; const sy = 70;
  if (sig) { const { w, h } = fit(sig, 150, 60); page.drawImage(sig, { x: sx, y: sy + 8, width: w, height: h }); sx += w + 16; }
  if (stamp) { const { w, h } = fit(stamp, 90, 90); page.drawImage(stamp, { x: sx, y: sy - 4, width: w, height: h }); }

  // ── footer ──
  page.drawLine({ start: { x: M, y: 58 }, end: { x: PW - M, y: 58 }, thickness: 0.6, color: line });
  if (o.footer) {
    const fl = wrapLogical(safe(o.footer), W, (s) => lineWidth(s, 9, regular)).slice(0, 3);
    fl.forEach((t, i) => drawCentre(t, 9, regular, 44 - i * 12, grey));
  }
  return { bytes: await pdf.save(), truncated };
}
