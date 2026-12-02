-- Confirmação do agente repetível para a MESMA entrega por 15 minutos.
--
-- Se a resposta da primeira confirmação se perde (timeout/cold start do lado
-- do agente), o servidor já marcou acked_at e a segunda tentativa recebia
-- `already_acknowledged` — o agente parava e a demanda ficava travada,
-- confirmada mas nunca processada. Agora o agente pode repetir o POST da mesma
-- ackUrl nessa janela e recebe `ok` de novo. Duplicidade entre ENTREGAS
-- diferentes (reenvios) continua barrada: cada reenvio tem outro delivery_id e
-- a entrega antiga recebe `superseded`.
create or replace function public.ack_creative_demand_agent_task(
  p_demand_id uuid,
  p_delivery_id uuid,
  p_now timestamptz default now()
)
returns text
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_row record;
begin
  select d.id, d.is_archived, d.art_auto_generation_status as status,
         d.art_auto_generation_delivery_id as delivery_id,
         d.art_auto_generation_acked_at as acked_at
    into v_row
  from public.creative_demands d
  where d.id = p_demand_id
  for update;

  if not found or v_row.is_archived then return 'not_found'; end if;
  if v_row.delivery_id is distinct from p_delivery_id then return 'superseded'; end if;

  if v_row.acked_at is not null then
    if v_row.status = 'awaiting_agent' and v_row.acked_at > p_now - interval '15 minutes' then
      return 'ok';
    end if;
    return 'already_acknowledged';
  end if;

  if v_row.status not in ('processing', 'awaiting_agent', 'pending', 'ready') then
    return 'not_pending';
  end if;

  update public.creative_demands d
  set art_auto_generation_status = 'awaiting_agent',
      art_auto_generation_acked_at = p_now,
      art_auto_generation_started_at = coalesce(d.art_auto_generation_started_at, p_now),
      art_auto_generation_error = null
  where d.id = p_demand_id;

  return 'ok';
end;
$$;

revoke all on function public.ack_creative_demand_agent_task(uuid, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.ack_creative_demand_agent_task(uuid, uuid, timestamptz)
  to service_role;
