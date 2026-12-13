-- ════════════════════════════════════════════════════════════════
-- 0005 — certificates, stage 3: e-mail wording + scholarship sentence (settings) and DRAFT certificate wording.
-- Idempotent. Everything below is editable in the admin screens; the drafts are only filled in where nothing exists yet
-- (a type whose template is already set is never touched), and are meant to be reviewed/approved by the office.
-- Template format: plain text with {{variables}}; "# text" = centred heading; a blank line = paragraph gap.
-- ════════════════════════════════════════════════════════════════

alter table public.cert_settings
  add column if not exists scholarship_text    text not null default 'התלמיד מקבל מלגת לימודים מהישיבה.',
  add column if not exists email_subject       text not null default '{{שם_אישור}} – {{שם_המוסד}}',
  add column if not exists email_body_student  text not null default E'שלום {{שם_פרטי}} {{שם_משפחה}},\n\nבהמשך לבקשתך, {{שם_אישור}} מצורף למייל זה.',
  add column if not exists email_body_other    text not null default E'שלום,\n\nמצורף {{שם_אישור}} עבור התלמיד {{שם}}.',
  add column if not exists email_signature     text not null default E'בברכה,\nהמשרד';

-- ── draft wording (only where no wording exists) ──
update public.certificate_types set template_html = E'{{תאריך}}\n\n# לכבוד הבנק הנכבד\n\nהנדון: אישור לימודים – {{שם}}\n\nהרינו לאשר בזאת כי התלמיד {{שם}}, {{מסמך}}, לומד בישיבתנו בשיעור {{שיעור}} בשנת הלימודים {{שנה_עברית}}.\n\n{{טקסט_מלגה}}\n\nהאישור ניתן לבקשת התלמיד, לשימושו מול הבנק.\n\nבברכה,\nהנהלת {{שם_המוסד}}'
  where code = 'bank' and template_html is null;

update public.certificate_types set template_html = E'{{תאריך}}\n\n# לכבוד מחלקת הארנונה\n\nהנדון: אישור לימודים – {{שם}}\n\nהרינו לאשר בזאת כי התלמיד {{שם}}, {{מסמך}}, לומד בישיבתנו בשיעור {{שיעור}} בשנת הלימודים {{שנה_עברית}} ({{שנת_תחילת}}–{{שנה_לועזית}}).\n\nהאישור ניתן לבקשת התלמיד, לשימושו מול הרשות המקומית.\n\nבברכה,\nהנהלת {{שם_המוסד}}'
  where code in ('arnona', 'arnona_alef') and template_html is null;

update public.certificate_types set template_html = E'{{תאריך}}\n\n# לכבוד חברת התחבורה הציבורית\n\nהנדון: אישור לימודים לצורך כרטיס רב-קו – {{שם}}\n\nהרינו לאשר בזאת כי התלמיד {{שם}}, {{מסמך}}, לומד בישיבתנו בשיעור {{שיעור}} בשנת הלימודים {{שנה_עברית}}.\n\nהאישור ניתן לבקשת התלמיד, לצורך הנפקת כרטיס רב-קו.\n\nבברכה,\nהנהלת {{שם_המוסד}}'
  where code in ('ravkav', 'ravkav_12') and template_html is null;

update public.certificate_types set template_html = E'{{תאריך}}\n\n# לכל המעוניין\n\nהנדון: אישור תלמיד – {{שם}}\n\nהרינו לאשר בזאת כי התלמיד {{שם}}, {{מסמך}}, לומד בישיבתנו בשיעור {{שיעור}} בשנת הלימודים {{שנה_עברית}}.\n\n{{טקסט_מלגה}}\n\nהאישור ניתן לבקשת התלמיד.\n\nבברכה,\nהנהלת {{שם_המוסד}}'
  where code in ('student_general', 'student_no_scholarship') and template_html is null;

update public.certificate_types set template_html = E'{{תאריך}}\n\n# לכל המעוניין\n\nהנדון: אישור זמני – {{שם}}\n\nהרינו לאשר בזאת כי התלמיד {{שם}}, {{מסמך}}, לומד בישיבתנו בשיעור {{שיעור}} בשנת הלימודים {{שנה_עברית}}.\n\nאישור זה ניתן באופן זמני, עד להנפקת האישור המלא.\n\nבברכה,\nהנהלת {{שם_המוסד}}'
  where code = 'temporary' and template_html is null;
