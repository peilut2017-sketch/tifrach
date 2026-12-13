-- Tests for migration 0005 (drafts + e-mail settings). Run after 0004's test by qa/test-sql.sh.
create schema if not exists t5;
create or replace function t5.ok(name text, cond boolean) returns void language plpgsql as $$
begin
  if cond is true then raise notice 'PASS %', name; else raise exception 'FAIL %', name; end if;
end $$;
select t5.ok('settings has the new e-mail/scholarship columns with defaults',
  (select email_subject <> '' and email_body_student like '%{{שם_פרטי}}%' and email_body_other <> '' and email_signature <> '' and no_scholarship_text <> '' and body_align = 'center' and letterhead_top = 170 and letterhead_bottom = 110 from public.cert_settings));
select t5.ok('the bank/arnona/general wordings carry the scholarship sentence', (select count(*) = 3 from public.certificate_types where uses_scholarship_text and code in ('bank','arnona_alef','student_general') and template_html like '%{{טקסט_מלגה}}%') and (select uses_scholarship_text from public.certificate_types where code = 'arnona'));
select t5.ok('every seeded type has a draft wording', (select count(*) = 0 from public.certificate_types where template_html is null));
select t5.ok('drafts only use known variables', (
  select count(*) = 0 from (
    select distinct m[1] v from public.certificate_types, regexp_matches(template_html, '\{\{\s*([^{}]+?)\s*\}\}', 'g') m
  ) x where v not in ('שם','שם_פרטי','שם_משפחה','תז','תווית_מסמך','מסמך','שיעור','תאריך','שנה_עברית','שנה_לועזית','שנה_קודמת','שנתיים_אחורה','שנת_תחילת','שם_האב','תאריך_לידה_עברי','כתובת','קופת_חולים','מקום_לימודים_קודם','שם_המוסד','טקסט_מלגה','שם_אישור')));
