-- Tests for migration 0008 (download delivery + edited text). Run by qa/test-sql.sh.
create schema if not exists t8;
create or replace function t8.ok(name text, cond boolean) returns void language plpgsql as $$
begin
  if cond is true then raise notice 'PASS %', name; else raise exception 'FAIL %', name; end if;
end $$;
insert into public.certificate_requests (source, delivery_kind, text_override, edited, status) values ('web', 'download', 'טקסט ערוך', true, 'pending');
select t8.ok('a download request with an edited text is accepted', (select count(*) = 1 from public.certificate_requests where delivery_kind = 'download' and edited and text_override = 'טקסט ערוך'));
select t8.ok('requests are not edited by default', (select count(*) = 0 from public.certificate_requests where delivery_kind <> 'download' and edited));
do $$ begin
  begin insert into public.certificate_requests (source, delivery_kind, status) values ('web', 'fax', 'pending'); raise exception 'FAIL an unknown delivery kind was accepted'; exception when check_violation then raise notice 'PASS an unknown delivery kind is rejected'; end;
end $$;
delete from public.certificate_requests where text_override = 'טקסט ערוך';
