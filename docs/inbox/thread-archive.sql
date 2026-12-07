-- PROPOSAL (not applied). Inkorg: archive and delete conversations.
-- Review in a docs pull request, then apply from the main project.
-- Archive is reversible (archived_at); "Ta bort" is a soft delete (deleted_at) so
-- messages, quotes and audit history are kept and nothing cascades.

alter table public.threads
  add column if not exists archived_at timestamptz,
  add column if not exists deleted_at timestamptz;

create index if not exists threads_company_active_idx
  on public.threads (company_id, last_message_at desc)
  where archived_at is null and deleted_at is null;

-- One company-scoped function for both actions; the caller must be a member of the thread's company.
create or replace function public.estim_set_thread_state(p_thread_id uuid, p_action text)
returns public.threads
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.threads;
begin
  if p_action not in ('archive', 'unarchive', 'delete') then
    raise exception 'invalid action' using errcode = '22023';
  end if;

  select * into v_row from public.threads
  where id = p_thread_id and company_id = public.my_company()
  for update;
  if not found then
    raise exception 'not found' using errcode = 'P0002';
  end if;

  update public.threads set
    archived_at = case p_action when 'archive' then now() when 'unarchive' then null else archived_at end,
    deleted_at  = case when p_action = 'delete' then now() else deleted_at end
  where id = p_thread_id
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.estim_set_thread_state(uuid, text) from public, anon;
grant execute on function public.estim_set_thread_state(uuid, text) to authenticated;

-- Rollback:
-- drop function if exists public.estim_set_thread_state(uuid, text);
-- drop index if exists public.threads_company_active_idx;
-- alter table public.threads drop column if exists deleted_at, drop column if exists archived_at;
