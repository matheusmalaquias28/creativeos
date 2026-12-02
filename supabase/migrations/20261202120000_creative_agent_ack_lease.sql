-- Confirmação de recebimento (ack) + reenvio da fila do agente (OpenBot).
--
-- Antes: o webhook ia para o relay do OpenBot, que responde 200 mesmo com o PC
-- do agente desligado. A demanda ficava em `awaiting_agent` para sempre e
-- nunca era reenviada.
--
-- Agora: cada envio grava um delivery_id. O agente confirma pela ackUrl do
-- payload (POST /api/creative-agent/ack) antes de gerar qualquer arte. Sem
-- confirmação em 30 minutos, a demanda volta para a fila e é reenviada no
-- próximo tick do cron — quando o PC voltar, uma das entregas é confirmada. Só
-- a primeira confirmação do delivery_id vigente é aceita (sem geração dupla).
--
-- O status continua `awaiting_agent` depois da confirmação (o agente já move
-- para `awaiting_review` ao terminar); quem diz "confirmado" é acked_at.

alter table public.creative_demands
  add column if not exists art_auto_generation_delivery_id uuid,
  add column if not exists art_auto_generation_acked_at timestamptz,
  add column if not exists art_auto_generation_attempts integer not null default 0;

-- Envios anteriores a esta migration não tinham como confirmar: considera
-- confirmados para não reenviar (e regerar) demandas já trabalhadas.
update public.creative_demands
set art_auto_generation_acked_at = coalesce(art_auto_generation_started_at, now())
where art_auto_generation_status in ('processing', 'awaiting_agent')
  and art_auto_generation_acked_at is null;

-- Volta para a fila as entregas sem confirmação após o prazo. Estado de fila:
-- `ready` quando já tem prazo (caminho normal), `pending` quando ainda não tem
-- (checagem de material de onboarding) — é o que claim_creative_demand_agent_task
-- aceita. Só demandas ainda em status de produção (as demais já andaram).
create or replace function public.requeue_unacked_creative_agent_tasks(
  p_now timestamptz default now(),
  p_lease interval default interval '30 minutes'
)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_count integer;
begin
  update public.creative_demands d
  set art_auto_generation_status = case when d.due_date is null then 'pending' else 'ready' end,
      art_auto_generation_started_at = null,
      art_auto_generation_error = null
  where not d.is_archived
    and d.art_auto_generation_status in ('processing', 'awaiting_agent')
    and d.art_auto_generation_acked_at is null
    and d.art_auto_generation_delivery_id is not null
    and coalesce(d.art_auto_generation_started_at, '-infinity'::timestamptz) <= p_now - p_lease
    and d.status in (
      'Aguardando Defini' || chr(231) || chr(227) || 'o de Data',
      'Falta material do cliente', 'Em Fila', 'Fazendo', 'Ajuste'
    );

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Primeira confirmação do delivery vigente vence. Aceita também se a demanda já
-- voltou para a fila (pending/ready) mas ainda não foi reenviada: o PC voltou e
-- recebeu a última entrega — não precisa esperar outro envio.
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
  if v_row.acked_at is not null then return 'already_acknowledged'; end if;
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

revoke all on function public.requeue_unacked_creative_agent_tasks(timestamptz, interval)
  from public, anon, authenticated;
grant execute on function public.requeue_unacked_creative_agent_tasks(timestamptz, interval)
  to service_role;
revoke all on function public.ack_creative_demand_agent_task(uuid, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.ack_creative_demand_agent_task(uuid, uuid, timestamptz)
  to service_role;
