// Visual ordering of Hebrew text for PDF output (pdf-lib draws glyphs left→right and knows nothing about RTL).
// Logical text → wrap into lines by measured width → reorder each line with the Unicode bidi algorithm (bidi-js).
import bidiFactory from 'bidi-js';

const bidi = bidiFactory();
const MARKS = /[‎‏‪-‮⁦-⁩​﻿]/g;

/** Removes invisible direction marks / zero-width characters that fonts can't draw. */
export function cleanText(s) { return String(s == null ? '' : s).replace(MARKS, '').replace(/\r/g, ''); }

const HEB = /[\u0590-\u05ff\ufb1d-\ufb4f]/;

/**
 * One logical line → the chunks to hand to the PDF font, in LEFT→RIGHT draw order.
 * fontkit (used by pdf-lib for embedded fonts) already reverses a pure-Hebrew run by itself, so a
 * pre-reversed string would come out backwards. We therefore compute the visual order with the Unicode
 * bidi algorithm, then give every chunk to the font so that it ends up right:
 *   • a run of Hebrew letters is passed in LOGICAL order (the font reverses it);
 *   • everything else (digits, Latin, spaces, punctuation) is passed in visual order, and is never reversed by the font.
 * Paragraph direction is RTL. Mirrored characters (brackets) are swapped as the algorithm requires.
 */
export function visualRuns(line) {
  const text = cleanText(line);
  if (!text) return [];
  const chars = [...text];
  const levels = bidi.getEmbeddingLevels(text, 'rtl');
  const order = bidi.getReorderedIndices(text, levels); // visual position → logical index (UTF-16 indices)
  // bidi-js indexes by UTF-16 unit; the certificate text is BMP-only after font filtering, but stay safe:
  const units = text.split('');
  const vis = order.map((i) => ({ c: levels.levels[i] % 2 === 1 ? (bidi.getMirroredCharacter(units[i]) || units[i]) : units[i], heb: HEB.test(units[i]) }));
  void chars;
  const runs = [];
  let k = 0;
  while (k < vis.length) {
    let j = k; while (j < vis.length && vis[j].heb === vis[k].heb) j++;
    const seg = vis.slice(k, j).map((x) => x.c);
    runs.push((vis[k].heb ? seg.reverse() : seg).join(''));
    k = j;
  }
  return runs;
}

/** Width of a logical line as drawn (sum of its chunks). */
export function runsWidth(runs, font, size) { return runs.reduce((w, r) => w + font.widthOfTextAtSize(r, size), 0); }

/**
 * Greedy word wrap on the LOGICAL text. `width(str)` must measure a string as it will be drawn
 * (measure the visual string, since digits/Latin runs have the same width either way, this is only for safety).
 * Returns logical lines. A single word wider than the line is hard-split.
 */
export function wrapLogical(text, maxWidth, width) {
  const out = [];
  for (const para of cleanText(text).split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    const words = para.split(/\s+/).filter(Boolean);
    let cur = '';
    const flush = () => { if (cur) { out.push(cur); cur = ''; } };
    for (const w of words) {
      const trial = cur ? cur + ' ' + w : w;
      if (width(trial) <= maxWidth) { cur = trial; continue; }
      flush();
      if (width(w) <= maxWidth) { cur = w; continue; }
      let piece = '';
      for (const ch of w) { if (width(piece + ch) > maxWidth && piece) { out.push(piece); piece = ''; } piece += ch; }
      cur = piece;
    }
    flush();
  }
  return out;
}
