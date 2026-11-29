-- トップ画面（役員向け）：損益予算に 営業外損益・法人税等・月末資金残高 を追加、月次コメント
alter table public.budget_pl_lines drop constraint if exists budget_pl_lines_item_check;
alter table public.budget_pl_lines add constraint budget_pl_lines_item_check
  check (item in ('sales', 'cogs', 'personnel', 'other', 'nonop', 'tax', 'cash'));
alter table public.budget_pl_lines drop constraint if exists budget_pl_lines_amount_check;
-- 営業外損益と月末資金残高はマイナスもあり得る
alter table public.budget_pl_lines add constraint budget_pl_lines_amount_check
  check (item in ('nonop', 'cash') or amount >= 0);

create or replace function public.budget_replace_pl(p_budget uuid, p_lines jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare b public.budgets; n integer;
begin
  select * into b from public.budgets where id = p_budget;
  if b.id is null or not private.can_write(b.company_id) then raise exception '権限がありません' using errcode = '42501'; end if;
  if b.status = 'approved' then raise exception '承認済みの予算は変更できません。先に承認を取り消してください'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) > 2000 then raise exception '明細の形式が正しくありません'; end if;
  delete from public.budget_pl_lines where budget_id = p_budget;
  insert into public.budget_pl_lines (budget_id, company_id, item, month, amount)
  select p_budget, b.company_id, x ->> 'item', date_trunc('month', (x ->> 'month')::date)::date,
         case when x ->> 'item' in ('nonop', 'cash') then sum(round((x ->> 'amount')::numeric))
              else sum(greatest(0, round((x ->> 'amount')::numeric))) end::bigint
    from jsonb_array_elements(p_lines) x
   where x ->> 'item' in ('sales', 'cogs', 'personnel', 'other', 'nonop', 'tax', 'cash')
     and (x ->> 'amount')::numeric <> 0
     and (x ->> 'item' in ('nonop', 'cash') or (x ->> 'amount')::numeric > 0)
   group by 1, 2, 3, 4;
  get diagnostics n = row_count;
  update public.budgets set updated_at = now() where id = p_budget;
  insert into public.audit_logs(company_id, actor, action, table_name, record_id, detail)
  values (b.company_id, auth.uid(), 'update', 'budgets', p_budget, jsonb_build_object('pl_lines', n));
  return n;
end $$;

-- 月次のコメント（AIの提案を元に編集できる）
create table if not exists public.monthly_comments (
  company_id  uuid not null references public.companies(id) on delete cascade,
  month       date not null check (extract(day from month) = 1),
  body        text not null check (char_length(body) <= 2000),
  ai          boolean not null default false,
  author_name text check (char_length(author_name) <= 100),
  updated_by  uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at  timestamptz not null default now(),
  primary key (company_id, month)
);
alter table public.monthly_comments enable row level security;
drop policy if exists "monthly_comments read" on public.monthly_comments;
create policy "monthly_comments read" on public.monthly_comments for select to authenticated using (private.can_read(company_id));
drop policy if exists "monthly_comments insert" on public.monthly_comments;
create policy "monthly_comments insert" on public.monthly_comments for insert to authenticated with check (private.can_write(company_id));
drop policy if exists "monthly_comments update" on public.monthly_comments;
create policy "monthly_comments update" on public.monthly_comments for update to authenticated
  using (private.can_write(company_id)) with check (private.can_write(company_id));
grant select, insert, update on public.monthly_comments to authenticated;

create or replace function private.touch_comment() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end $$;
drop trigger if exists touch_monthly_comments on public.monthly_comments;
create trigger touch_monthly_comments before insert or update on public.monthly_comments
  for each row execute function private.touch_comment();
