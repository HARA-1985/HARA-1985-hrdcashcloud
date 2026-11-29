-- マネーフォワードの推移表（PL・BS）の取り込みと、損益の予算
-- mf_reports：サーバー（service_role）だけが書き込み、会社のメンバーは読める
create table if not exists public.mf_reports (
  company_id   uuid not null references public.companies(id) on delete cascade,
  report_type  text not null check (report_type in ('transition_pl', 'transition_bs')),
  period_start date not null,
  period_end   date not null,
  fiscal_year  integer,
  payload      jsonb not null,
  fetched_at   timestamptz not null default now(),
  primary key (company_id, report_type, period_start)
);
alter table public.mf_reports enable row level security;
drop policy if exists "mf_reports read" on public.mf_reports;
create policy "mf_reports read" on public.mf_reports for select to authenticated using (private.can_read(company_id));
revoke insert, update, delete on public.mf_reports from authenticated, anon;
grant select on public.mf_reports to authenticated;

-- 損益の予算（売上高・売上原価・人件費・その他経費 × 月）
create table if not exists public.budget_pl_lines (
  budget_id  uuid not null references public.budgets(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  item       text not null check (item in ('sales', 'cogs', 'personnel', 'other')),
  month      date not null check (extract(day from month) = 1),
  amount     bigint not null default 0 check (amount >= 0),
  primary key (budget_id, item, month)
);
create index if not exists budget_pl_lines_company on public.budget_pl_lines(company_id);
alter table public.budget_pl_lines enable row level security;
drop policy if exists "budget_pl_lines read" on public.budget_pl_lines;
create policy "budget_pl_lines read" on public.budget_pl_lines for select to authenticated using (private.can_read(company_id));
revoke insert, update, delete on public.budget_pl_lines from authenticated, anon;
grant select on public.budget_pl_lines to authenticated;

create or replace function public.budget_replace_pl(p_budget uuid, p_lines jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare b public.budgets; n integer;
begin
  select * into b from public.budgets where id = p_budget;
  if b.id is null or not private.can_write(b.company_id) then raise exception '権限がありません' using errcode = '42501'; end if;
  if b.status = 'approved' then raise exception '承認済みの予算は変更できません。先に承認を取り消してください'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) > 1000 then raise exception '明細の形式が正しくありません'; end if;
  delete from public.budget_pl_lines where budget_id = p_budget;
  insert into public.budget_pl_lines (budget_id, company_id, item, month, amount)
  select p_budget, b.company_id, x ->> 'item', date_trunc('month', (x ->> 'month')::date)::date,
         sum(greatest(0, round((x ->> 'amount')::numeric)))::bigint
    from jsonb_array_elements(p_lines) x
   where x ->> 'item' in ('sales', 'cogs', 'personnel', 'other') and (x ->> 'amount')::numeric > 0
   group by 1, 2, 3, 4;
  get diagnostics n = row_count;
  update public.budgets set updated_at = now() where id = p_budget;
  insert into public.audit_logs(company_id, actor, action, table_name, record_id, detail)
  values (b.company_id, auth.uid(), 'update', 'budgets', p_budget, jsonb_build_object('pl_lines', n));
  return n;
end $$;
revoke all on function public.budget_replace_pl(uuid, jsonb) from public, anon;
grant execute on function public.budget_replace_pl(uuid, jsonb) to authenticated;
