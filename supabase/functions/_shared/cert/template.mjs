// Certificate wording = a text template with {{variables}}. Pure functions; used by the PDF worker and the live preview.
import { schoolYear, formatHebrewDate, hebrewDateFromIso } from './calendar.mjs';
import { normStudentId } from './eligibility.mjs';

export const TEMPLATE_VARS = [
  'שם', 'שם_פרטי', 'שם_משפחה', 'תז', 'תווית_מסמך', 'מסמך', 'שיעור', 'תאריך',
  'שנה_עברית', 'שנה_לועזית', 'שנה_קודמת', 'שנתיים_אחורה', 'שנת_תחילת',
  'שם_האב', 'תאריך_לידה_עברי', 'כתובת', 'קופת_חולים', 'מקום_לימודים_קודם',
  'שם_המוסד', 'טקסט_מלגה', 'שם_אישור',
];

/** "ת.ז." / "דרכון" — by what the request was made with (idLabel), falling back to the stored kind. */
export function idLabelText(kind) { return kind === 'passport' ? 'דרכון' : 'ת.ז.'; }

/** The id number as it must print: ת"ז padded to 9 digits, passport as stored. */
export function idNumberText(number, kind) { return normStudentId(number, kind === 'passport' ? 'passport' : 'id'); }

export function addressText(s) {
  const line1 = [s.street, s.houseNumber].filter(Boolean).join(' ');
  return [line1, s.neighborhood, s.city].filter(Boolean).join(', ');
}

/**
 * Builds the variable map. `idLabel` ('id'|'passport') is what the caller chose on the phone / in the form;
 * it decides the label, and the number is formatted accordingly.
 * Returns { vars, missing } — `missing` lists variables that came out empty (so a screen can warn before printing).
 */
export function buildVars(student, settings = {}, now = new Date(), opts = {}) {
  const kind = opts.idLabel || student.idKind || 'id';
  const sy = schoolYear(now, settings.schoolYearOverride);
  const num = idNumberText(student.idNumber, kind);
  const label = idLabelText(kind);
  const vars = {
    'שם': [student.lastName, student.firstName].filter(Boolean).join(' '),
    'שם_פרטי': student.firstName || '',
    'שם_משפחה': student.lastName || '',
    'תז': num,
    'תווית_מסמך': label,
    'מסמך': num ? `${label} ${num}` : '',
    'שיעור': student.shiur || '',
    'תאריך': formatHebrewDate(now),
    'שנה_עברית': sy.label,
    'שנה_לועזית': String(sy.gregEnd),
    // Gregorian years, as printed on the arnona certificates: last year and two years back (relative to the school year's end year)
    'שנה_קודמת': String(sy.gregEnd - 1),
    'שנתיים_אחורה': String(sy.gregEnd - 2),
    'שנת_תחילת': String(sy.gregStart),
    'שם_האב': opts.fatherName || '',
    'תאריך_לידה_עברי': student.birthDateHeb || hebrewDateFromIso(student.birthDate),
    'כתובת': addressText(student),
    'קופת_חולים': student.healthFund || '',
    'מקום_לימודים_קודם': student.previousSchool || '',
    'שם_המוסד': settings.orgName || '',
    // the scholarship sentence is printed only for types that allow it AND for students who have one
    // the scholarship sentence only for types that carry it: "…ולא מקבל מאתנו מלגת לימודים" (no scholarship) / an optional sentence for those who have one
    'טקסט_מלגה': opts.usesScholarshipText ? (student.hasScholarship ? (settings.scholarshipText || '') : (settings.noScholarshipText || '')) : '',
    'שם_אישור': opts.certName || '',
  };
  // optional-by-nature variables are not "missing data"
  const optional = new Set(['טקסט_מלגה', 'שם_אישור']);
  return { vars, missing: Object.keys(vars).filter((k) => vars[k] === '' && !optional.has(k)) };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Variable names used by a template (for the editor's validation). */
export function usedVars(tpl) {
  const out = new Set();
  String(tpl || '').replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, k) => { out.add(k); return ''; });
  return [...out];
}

/**
 * Fills {{name}} placeholders. Values are HTML-escaped when `html` is true (default) so a name can never inject markup.
 * Unknown names are left visible as-is (never silently dropped) and returned in `unknown`.
 */
export function renderTemplate(tpl, vars, { html = true } = {}) {
  const unknown = [];
  const text = String(tpl || '').replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (whole, k) => {
    if (!Object.prototype.hasOwnProperty.call(vars, k)) { unknown.push(k); return whole; }
    return html ? esc(vars[k]) : String(vars[k]);
  });
  return { text, unknown };
}

/** Collapses the blank gaps left by empty variables and trims the ends. */
export function tidyText(t) { return String(t || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(); }
