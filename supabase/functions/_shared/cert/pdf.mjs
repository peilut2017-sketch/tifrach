// Server-side certificate PDF: A4, embedded Hebrew font (Heebo, OFL), full RTL, letterhead images from Storage.
// Template body format (plain text, after {{variables}} are filled):
//   "# text" → centred bold underlined heading · "_ text" → underlined line · blank line → paragraph gap · other → paragraph
//   (centred by default, like the office's printed certificates; settings can switch to right-aligned)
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
 * @param {string} [o.title]      optional heading drawn above the body (the wording normally carries its own "# …" heading)
 * @param {string} [o.docTitle]   PDF metadata title (the certificate type name)
 * @param {Uint8Array} [o.background] full-page letterhead image (then no header/footer is drawn); o.topMargin / o.bottomMargin in pt
 * @param {'center'|'right'} [o.align]
 * @param {number} [o.dateTop]  pt from the top edge of the page for the DATE line, set separately from the body (empty = the date flows with the body)
 * @param {string} [o.dateText] the rendered date; the first of the opening lines that contains it is the date line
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
  pdf.setTitle(cleanText(o.docTitle || o.title || 'אישור'));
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
  // Two modes. (1) `background`: a full-page letterhead image (logo, frame, footer already printed on it) – the text is
  // placed between topMargin and bottomMargin and no header/footer is drawn. (2) no background: a simple built-in header/footer.
  const bg = await embedImage(pdf, o.background);
  const align = o.align === 'right' ? 'right' : 'center';
  let y, minY;
  if (bg) {
    page.drawImage(bg, { x: 0, y: 0, width: PW, height: PH });
    y = PH - (Number(o.topMargin) > 0 ? Number(o.topMargin) : 170);
    minY = Number(o.bottomMargin) > 0 ? Number(o.bottomMargin) : 110;
  } else {
    y = PH - 50;
    const logo = await embedImage(pdf, o.logo);
    if (logo) { const { w, h } = fit(logo, 170, 80); page.drawImage(logo, { x: (PW - w) / 2, y: y - h, width: w, height: h }); y -= h + 8; }
    if (o.orgName) { drawCentre(safe(o.orgName), logo ? 12 : 20, bold, y - (logo ? 12 : 20), logo ? grey : ink); y -= logo ? 22 : 34; }
    page.drawLine({ start: { x: M, y: y - 4 }, end: { x: PW - M, y: y - 4 }, thickness: 0.8, color: line });
    y -= 34;
    minY = 150;
  }

  // ── body ──
  // Line prefixes:  "# " centred bold heading, underlined   ·   "_ " underlined line   ·   blank line = paragraph gap
  if (o.title) { drawCentre(safe(o.title), 22, bold, y); y -= 38; }
  const size = Number(o.bodySize) > 0 ? Number(o.bodySize) : (bg ? 16 : 13.5), lh = size * 1.7;
  const lines = [];
  // A separate height for the date: the date line leaves the body flow and is drawn at its own height
  // (only one of the opening lines, so a date in the middle of the wording is never moved).
  const dateTop = Number(o.dateTop) > 0 ? Number(o.dateTop) : 0, dateKey = cleanText(o.dateText || '').trim();
  let dateLine = null;
  for (const raw of String(o.body || '').replace(/\r/g, '').split('\n')) {
    if (dateTop && dateKey && dateLine == null && lines.every((l) => l.gap) && raw.includes(dateKey) && !/^[#_]\s/.test(raw)) { dateLine = safe(raw.trim()); continue; }
    if (dateLine != null && !raw.trim() && !lines.length) continue;       // the blank gap that followed the date
    const head = /^#\s+(.*)$/.exec(raw);
    if (head) { lines.push({ head: true, text: safe(head[1]) }); continue; }
    if (!raw.trim()) { lines.push({ gap: true }); continue; }
    const und = /^_\s+(.*)$/.exec(raw);
    for (const l of wrapLogical(safe(und ? und[1] : raw), W, (s) => lineWidth(s, size, regular))) lines.push({ text: l, und: !!und });
  }
  let dateY = null;
  if (dateLine) {
    dateY = PH - dateTop;
    const w = lineWidth(dateLine, size, regular);
    drawRuns(dateLine, size, regular, align === 'center' ? (PW - w) / 2 : PW - M - w, dateY, ink);
  }
  const underline = (x, yy, w, th = 0.9) => page.drawLine({ start: { x, y: yy - 3 }, end: { x: x + w, y: yy - 3 }, thickness: th, color: ink });
  let truncated = false; const y0 = y;
  for (const l of lines) {
    if (l.gap) { y -= lh * 0.6; continue; }
    if (y < minY) { truncated = true; break; } // a certificate is one page; the preview warns about this
    if (l.head) {
      const hs = size * 1.5, w = lineWidth(l.text, hs, bold);
      drawCentre(l.text, hs, bold, y); underline((PW - w) / 2, y, w, 1.2); y -= lh * 1.25; continue;
    }
    const w = lineWidth(l.text, size, regular), x = align === 'center' ? (PW - w) / 2 : PW - M - w;
    drawRuns(l.text, size, regular, x, y, ink); if (l.und) underline(x, y, w);
    y -= lh;
  }

  // ── signature + stamp: centred under the closing line, like on the printed letter ──
  const sig = await embedImage(pdf, o.signature), stamp = await embedImage(pdf, o.stamp);
  const imgs = [sig && fit(sig, 190, 85), stamp && fit(stamp, 100, 85)].map((d, i) => d && { img: i ? stamp : sig, ...d }).filter(Boolean);
  if (imgs.length) {
    const tw = imgs.reduce((a, b) => a + b.w, 0) + 14 * (imgs.length - 1), th = Math.max(...imgs.map((i) => i.h));
    let x = (PW - tw) / 2; const yy = Math.max(y - th + 6, minY - 14);
    for (const i of imgs) { page.drawImage(i.img, { x, y: yy, width: i.w, height: i.h }); x += i.w + 14; }
  }

  // ── built-in footer (only without a full-page letterhead) ──
  if (!bg) {
    page.drawLine({ start: { x: M, y: 58 }, end: { x: PW - M, y: 58 }, thickness: 0.6, color: line });
    if (o.footer) {
      const fl = wrapLogical(safe(o.footer), W, (s) => lineWidth(s, 9, regular)).slice(0, 3);
      fl.forEach((t, i) => drawCentre(t, 9, regular, 44 - i * 12, grey));
    }
  }
  return { bytes: await pdf.save(), truncated, dateY, bodyY: y0 };
}
