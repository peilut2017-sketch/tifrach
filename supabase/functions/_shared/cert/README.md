# מנוע האישורים (משותף לאתר ולטלפון)

מודולים טהורים (בלי I/O, בלי קבועים עסקיים) — כל כלל מגיע מ-`certificate_types` / `cert_settings`:

| קובץ | תפקיד |
|---|---|
| `eligibility.mjs` | `checkEligibility(student, certType, settings, now, ctx)` – סדר: סטטוס → שיעור → גיל → מלגה → התאמת טלפון → מכסה יומית → מכסת ספק. מחזיר `{ok:true}` או `{ok:false, reason, ivrPromptKey}`. גם `normStudentId`, `normShiur`, `normPhone`, `ageOn`, ומתאמי שורות DB. |
| `calendar.mjs` | לוח עברי דרך `@hebcal/core`: `formatHebrewDate`, `hebrewDateFromIso`, `schoolYear` (מתחלף ב-1 באלול, לפי שעון ישראל, עם `school_year_override`). |
| `template.mjs` | `buildVars` (כל משתני `{{…}}`), `renderTemplate` (עם escape ל-HTML ודיווח על משתנים לא מוכרים). |

* `reason` פנימי (נרשם ב-`certificate_requests.block_reason`); בטלפון מושמע **רק** `ivrPromptKey` — משפט כללי.
* דריסת מנהל (`ctx.override`, באתר בלבד) מחזירה `{ok:true, overridden:true, wouldBlock}` כדי שהקוראת תרשום ל-`cert_audit_log`.
* ב-Deno יש למפות את `@hebcal/core` ב-`deno.json` של הפונקציה: `{"imports": {"@hebcal/core": "npm:@hebcal/core@6"}}`.
* בדיקות: `cd qa && node test-cert-engine.mjs` (נכללות ב-`run-all.sh`).

## תבנית הנוסח
טקסט פשוט עם `{{משתנים}}`. שורה שמתחילה ב-`# ` = כותרת ממורכזת מודגשת עם קו תחתון; ב-`_ ` = שורה עם קו תחתון; שורה ריקה = רווח.
הנוסחים נגזרו מהאישורים המודפסים של המשרד (נייר מכתבים = תמונת עמוד מלא; הטקסט ממורכז; חתימה וחותמת מתחת ל"המזכירות").
שנים: `{{שנה_לועזית}}` = שנת סיום שנת הלימודים (2027), `{{שנה_קודמת}}` = 2026, `{{שנתיים_אחורה}}` = 2025, `{{שנת_תחילת}}` = שנת תחילתה (2026).
