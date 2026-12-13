// Hebrew calendar helpers for the certificates module (server side; used by the PDF worker and the preview).
// All the calendar maths is done by @hebcal/core – nothing is implemented by hand here.
// Deno: map "@hebcal/core" to "npm:@hebcal/core@6" in the function's deno.json. Node: npm i @hebcal/core.
import { HDate, months, gematriyaStrToNum } from '@hebcal/core';

export const ISRAEL_TZ = 'Asia/Jerusalem';

/** The civil (Gregorian) date in Israel for an instant, as {y,m,d}. The server runs in UTC, so this matters
 *  around midnight (e.g. 21:30Z on 24 Aug is already 25 Aug in Israel). */
export function israelCivilDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: ISRAEL_TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now);
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  return { y: g('year'), m: g('month'), d: g('day') };
}

/** HDate for a civil date. HDate reads *local* getters, so build the Date from components (no TZ drift). */
export function hdateOf({ y, m, d }) {
  return new HDate(new Date(y, m - 1, d));
}

/** "כ״ג כסלו תשפ״ז" – day, month, year in gematriya, without niqqud. Leap years: "אדר א׳" / "אדר ב׳". */
export function formatHebrewDate(now = new Date()) {
  return hdateOf(israelCivilDate(now)).renderGematriya(true);
}

/** Same, for a stored YYYY-MM-DD (e.g. a birth date). Returns '' when the string is not a real date. */
export function hebrewDateFromIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return '';
  const y = +m[1], mo = +m[2], d = +m[3];
  const probe = new Date(y, mo - 1, d);
  if (probe.getFullYear() !== y || probe.getMonth() !== mo - 1 || probe.getDate() !== d) return '';
  return hdateOf({ y, m: mo, d }).renderGematriya(true);
}

/** A Hebrew year number (e.g. 5787) → "תשפ״ז" (no thousands). */
export function hebrewYearLabel(hebYear) {
  // renders "א׳ תשרי תשפ״ז" – the last token is the year
  const s = new HDate(1, months.TISHREI, hebYear).renderGematriya(true);
  return s.split(/\s+/).pop();
}

/** Parses "תשפ״ז" / 'תשפ"ז' / "תשפז" / "ה׳תשפ״ז" / "5787" / 5787 → 5787, or null. */
export function parseHebrewYear(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (/^\d{4}$/.test(s)) { const n = +s; return n >= 5000 && n < 6000 ? n : null; }
  const n = gematriyaStrToNum(s);
  if (!Number.isFinite(n) || n <= 0) return null;
  const full = n < 1000 ? n + 5000 : n;
  if (!(full >= 5000 && full < 6000)) return null;
  // gematriyaStrToNum accepts any Hebrew letters; accept only a *canonical* year label (round-trip check)
  const strip = (x) => x.replace(/^ה['׳]?/, '').replace(/["'׳״\s]/g, '');
  return strip(hebrewYearLabel(full)) === strip(s) ? full : null;
}

/**
 * The school year containing `now`. It rolls over on 1 Elul (not on Rosh Hashana):
 * Tishrei … Av of year Y → Y; Elul of year Y → Y+1.  `override` (settings.school_year_override) wins when valid.
 * Gregorian: school year Y starts in Elul (Aug/Sep) of Y-3761 and ends in Av (Jul/Aug) of Y-3760.
 */
export function schoolYear(now = new Date(), override = null) {
  const parsed = parseHebrewYear(override);
  let hebYear;
  if (parsed) hebYear = parsed;
  else {
    const hd = hdateOf(israelCivilDate(now));
    hebYear = hd.getFullYear() + (hd.getMonth() === months.ELUL ? 1 : 0);
  }
  return {
    hebYear,
    label: hebrewYearLabel(hebYear),
    prevLabel: hebrewYearLabel(hebYear - 1),
    twoBackLabel: hebrewYearLabel(hebYear - 2),
    gregStart: hebYear - 3761,
    gregEnd: hebYear - 3760,
    overridden: !!parsed,
  };
}

function israelOffsetMinutes(at) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: ISRAEL_TZ, timeZoneName: 'longOffset', hour: '2-digit' }).formatToParts(at);
  const v = (p.find((x) => x.type === 'timeZoneName') || {}).value || 'GMT+02:00';
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(v);
  return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0)) : 120;
}
/** The instant at which the current Israel civil day started (for "today" quotas). */
export function israelDayStart(now = new Date()) {
  const { y, m, d } = israelCivilDate(now);
  const guess = Date.UTC(y, m - 1, d) - israelOffsetMinutes(now) * 60000;
  return new Date(Date.UTC(y, m - 1, d) - israelOffsetMinutes(new Date(guess)) * 60000);
}
/** Start of the NEXT Israel day plus a few minutes (when a quota-blocked request should be retried). */
export function nextIsraelDayStart(now = new Date(), plusMinutes = 5) {
  const t = israelDayStart(new Date(israelDayStart(now).getTime() + 36 * 3600000));
  return new Date(t.getTime() + plusMinutes * 60000);
}
