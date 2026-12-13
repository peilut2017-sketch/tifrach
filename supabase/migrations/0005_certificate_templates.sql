-- ════════════════════════════════════════════════════════════════
-- 0005 — certificates, stage 3: e-mail wording + scholarship sentence (settings) and DRAFT certificate wording.
-- Idempotent. Everything below is editable in the admin screens; the drafts are only filled in where nothing exists yet
-- (a type whose template is already set is never touched), and are meant to be reviewed/approved by the office.
-- Template format: plain text with {{variables}}; "# text" = centred underlined heading; "_ text" = underlined line; a blank line = gap.
-- ════════════════════════════════════════════════════════════════

alter table public.cert_settings
  add column if not exists scholarship_text    text not null default '',   -- printed for a student who HAS a scholarship (empty = print nothing)
  add column if not exists no_scholarship_text text not null default 'ולא מקבל מאתנו מלגת לימודים.',
  add column if not exists letterhead_path     text,                       -- full-page letterhead image (private bucket "letterhead")
  add column if not exists letterhead_top      int  not null default 170 check (letterhead_top    between 0 and 500),  -- pt from the top edge to the first line
  add column if not exists letterhead_bottom   int  not null default 110 check (letterhead_bottom between 0 and 400),  -- pt kept free at the bottom (printed footer)
  add column if not exists body_align          text not null default 'center' check (body_align in ('center', 'right')),
  -- e-mail wording (variables: the certificate ones + {{הערה_אין_מייל}} for the office wording)
  add column if not exists email_subject       text not null default '{{שם_אישור}} - {{שם}}',
  add column if not exists email_body_student  text not null default E'שלום {{שם_פרטי}} {{שם_משפחה}},\n\nבהמשך לבקשתך אישור התלמיד מצורף למייל זה.',
  add column if not exists email_body_other    text not null default E'שלום,\n\nבהמשך לבקשת התלמיד {{שם}} ({{מסמך}}) אישור התלמיד מצורף למייל זה.\n{{הערה_אין_מייל}}',
  add column if not exists email_note_no_student_email text not null default 'ובנוסף לתלמיד אין כתובת מייל רשומה, ולכן יש להעביר אליו את האישור.',
  add column if not exists email_signature     text not null default E'בברכה,\nהמזכירות';

-- phone line: the keypad session remembers the caller's number (rate limiting) and how many steps the call took
alter table public.ivr_sessions add column if not exists phone text;
create index if not exists ivr_sessions_phone_idx on public.ivr_sessions (phone, updated_at);

-- ── wording: based on the office's printed certificates (only where no wording exists yet) ──
-- Line prefixes: "# " = centred, bold, underlined heading · "_ " = underlined line · blank line = gap.
-- {{שנה_לועזית}} = the year the school year ends (תשפ״ז → 2027), {{שנה_קודמת}} = 2026, {{שנתיים_אחורה}} = 2025, {{שנת_תחילת}} = the year it started (2026).
update public.certificate_types set template_html = E'{{תאריך}}\n\n# אישור\n\nהננו מאשרים בזאת כי התלמיד\n_ {{שם}} {{מסמך}}\nתלמיד בישיבתנו בשנה"ל {{שנה_עברית}} {{שנה_לועזית}}\n{{טקסט_מלגה}}\nהמסגרת עיונית תורנית, לפחות 45 ש"ש.\n\nבברכה,\nהמזכירות', uses_scholarship_text = true
  where code = 'bank' and template_html is null;

update public.certificate_types set template_html = E'{{תאריך}}\n\n# אישור\n\nהננו מאשרים בזאת כי התלמיד\n_ {{שם}} {{מסמך}}\nלומד בישיבתנו בשנת {{שנה_עברית}} {{שנה_לועזית}}\nוכן למד בישיבתנו בשנת {{שנה_קודמת}}\nובשנת {{שנתיים_אחורה}} ובחודשים 10,11,12 לשנת {{שנתיים_אחורה}}\n{{טקסט_מלגה}}\n\nבברכה,\nהמזכירות', uses_scholarship_text = true
  where code = 'arnona' and template_html is null;

update public.certificate_types set template_html = E'{{תאריך}}\n\n# אישור\n\nהננו מאשרים בזאת כי התלמיד\n_ {{שם}} {{מסמך}}\nתלמיד ישיבתנו בשנה"ל {{שנה_עברית}}\nובחודשים 10,11,12 לשנת {{שנת_תחילת}}\n{{טקסט_מלגה}}\n\nבברכה,\nהמזכירות', uses_scholarship_text = true
  where code = 'arnona_alef' and template_html is null;

update public.certificate_types set template_html = E'{{תאריך}}\n\n# אישור\n\nהננו מאשרים בזאת כי התלמיד\n_ {{שם}} {{מסמך}}\nלומד בישיבתנו בשנה"ל {{שנה_עברית}} {{שנה_לועזית}}.\nאישור לצורך קבלת הנחה בתחבורה הציבורית\n\nבברכה,\nהמזכירות'
  where code = 'ravkav' and template_html is null;

update public.certificate_types set template_html = E'{{תאריך}}\n\n# אישור\n\nהננו מאשרים בזאת כי התלמיד\n_ {{שם}} {{מסמך}}\nתלמיד ישיבתנו בשנה"ל {{שנה_עברית}} {{שנה_לועזית}}\nאישור זה הינו לצורך קבלת הנחה בתחבורה הציבורית\nכתה י"ב\n\nבברכה,\nהמזכירות'
  where code = 'ravkav_12' and template_html is null;

update public.certificate_types set template_html = E'{{תאריך}}\n\n# אישור\n\nהננו מאשרים בזאת כי התלמיד\n_ {{שם}} {{מסמך}}\nתלמיד בישיבתנו\n{{טקסט_מלגה}}\n\nבברכה,\nהמזכירות', uses_scholarship_text = true
  where code = 'student_general' and template_html is null;

update public.certificate_types set template_html = E'{{תאריך}}\n\n# אישור\n\nהננו מאשרים בזאת כי\n_ {{שם}} {{מסמך}}\nתלמיד ישיבה.\n\nבברכה,\nהמזכירות'
  where code = 'student_no_scholarship' and template_html is null;

-- no printed original exists for the temporary certificate: a short neutral draft
update public.certificate_types set template_html = E'{{תאריך}}\n\n# אישור זמני\n\nהננו מאשרים בזאת כי התלמיד\n_ {{שם}} {{מסמך}}\nתלמיד בישיבתנו בשנה"ל {{שנה_עברית}} {{שנה_לועזית}}\nאישור זה ניתן באופן זמני.\n\nבברכה,\nהמזכירות'
  where code = 'temporary' and template_html is null;

