-- 24-hour retention for Fred chats and chat-derived logs.
--
-- A Fred conversation is deleted completely 24 hours after its last message.
-- Deletion reuses delete_owned_fred_conversations so ledger detachment,
-- Telegram binding cleanup and tombstones keep their existing invariants.
-- The content-free request ledger (fred_request_ledger) is kept for
-- statistics; it never stores request text (check constraint).

create extension if not exists pg_cron;

create or replace function public.purge_expired_findog_data(
  p_max_age interval default interval '24 hours'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cutoff timestamptz;
  owner_row record;
  deleted_count integer;
  conversations_deleted integer := 0;
  webhook_events_deleted integer := 0;
  telegram_updates_deleted integer := 0;
  admin_history_deleted integer := 0;
  feedback_deleted integer := 0;
  legacy_conversations_deleted integer := 0;
begin
  if p_max_age is null or p_max_age < interval '1 hour' then
    raise exception 'retention age must be at least one hour'
      using errcode = '22023';
  end if;
  cutoff := now() - p_max_age;

  for owner_row in
    select conversation.client_id,
           array_agg(conversation.id order by conversation.id) as ids
    from public.fred_conversations as conversation
    where conversation.updated_at < cutoff
      and not exists (
        select 1
        from public.fred_messages as message
        where message.conversation_id = conversation.id
          and message.created_at >= cutoff
      )
      and exists (
        select 1 from auth.users as account where account.id = conversation.client_id
      )
    group by conversation.client_id
    order by conversation.client_id
  loop
    select count(*) into deleted_count
    from public.delete_owned_fred_conversations(owner_row.client_id, owner_row.ids);
    conversations_deleted := conversations_deleted + deleted_count;
  end loop;

  -- Webhook events of live conversations stay with their conversation
  -- (fred_messages cascades from them); only unattached ones expire here.
  delete from public.fred_webhook_events as event
  where event.received_at < cutoff
    and (
      event.conversation_id is null
      or not exists (
        select 1 from public.fred_conversations as conversation
        where conversation.id = event.conversation_id
      )
    );
  get diagnostics webhook_events_deleted = row_count;

  -- Terminal Telegram updates; telegram_deliveries (message text) cascade.
  delete from public.telegram_updates as telegram_update
  where telegram_update.updated_at < cutoff
    and telegram_update.status in ('completed', 'failed', 'cancelled');
  get diagnostics telegram_updates_deleted = row_count;

  delete from public.admin_request_history where created_at < cutoff;
  get diagnostics admin_history_deleted = row_count;

  delete from public.agent_feedback where created_at < cutoff;
  get diagnostics feedback_deleted = row_count;

  -- Legacy chat tables; messages, agent runs/steps, research evidence and
  -- document artifacts cascade from conversations.
  delete from public.conversations as conversation
  where greatest(conversation.created_at, coalesce(conversation.updated_at, conversation.created_at)) < cutoff
    and not exists (
      select 1 from public.messages as message
      where message.conversation_id = conversation.id
        and message.created_at >= cutoff
    );
  get diagnostics legacy_conversations_deleted = row_count;

  return jsonb_build_object(
    'cutoff', cutoff,
    'fred_conversations', conversations_deleted,
    'webhook_events', webhook_events_deleted,
    'telegram_updates', telegram_updates_deleted,
    'admin_request_history', admin_history_deleted,
    'agent_feedback', feedback_deleted,
    'legacy_conversations', legacy_conversations_deleted
  );
end;
$$;

revoke all on function public.purge_expired_findog_data(interval) from public;
revoke all on function public.purge_expired_findog_data(interval) from anon, authenticated;
grant execute on function public.purge_expired_findog_data(interval) to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'findog-24h-retention') then
    perform cron.unschedule('findog-24h-retention');
  end if;
  perform cron.schedule(
    'findog-24h-retention',
    '7 * * * *',
    -- Hourly run with a 23-hour age keeps every row under 24 hours.
    $job$select public.purge_expired_findog_data(interval '23 hours')$job$
  );
end;
$$;
