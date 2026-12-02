-- Divisão do trabalho: o CÓDIGO define data/status e gera as artes; o AGENTE
-- (OpenBot) só revisa e, se precisar, refaz pela API.
--
-- Fases de art_auto_generation_status para uma demanda com data:
--   ready → processing (claim) → generating (servidor gerando pelo Space)
--   → review_ready (artes prontas, aguardando envio ao agente)
--   → awaiting_agent (pacote de revisão enviado; confirmado via ack)
--   → awaiting_review (agente concluiu; aguardando aprovação humana)
--   → failed (nada gerado, ou o agente pediu atenção humana)
--
-- art_auto_generation_task diz o que o agente está fazendo com a entrega:
-- 'review' (revisar artes) ou 'check_materials' (onboarding, inalterado).

alter table public.creative_demands
  add column if not exists art_auto_generation_task text,
  add column if not exists art_auto_generation_redos jsonb not null default '{}'::jsonb,
  add column if not exists art_auto_generation_summary text,
  -- Quando o último pacote foi enviado ao agente (prazo do reenvio conta daqui).
  add column if not exists art_auto_generation_dispatched_at timestamptz;

-- Briefing/artes/cliente alterados voltam a demanda para a fila (regenera).
-- Mesma função de 20261115110000, agora incluindo as fases novas.
create or replace function public.set_creative_demand_agent_status()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.art_auto_generation_status := 'pending';
    new.art_auto_generation_started_at := null;
    new.art_auto_generation_finished_at := null;
    new.art_auto_generation_error := null;
  elsif old.art_auto_generation_status in (
      'manual', 'pending', 'ready', 'processing', 'generating', 'review_ready',
      'awaiting_agent', 'awaiting_review', 'failed', 'blocked'
    ) and (new.client_id is distinct from old.client_id
      or new.briefing is distinct from old.briefing
      or new.artes is distinct from old.artes) then
    new.art_auto_generation_status := 'pending';
    new.art_auto_generation_started_at := null;
    new.art_auto_generation_finished_at := null;
    new.art_auto_generation_error := null;
  end if;
  return new;
end;
$$;

-- Reenvio de entregas sem confirmação: uma revisão volta para `review_ready`
-- (reenvia o MESMO pacote de artes, sem regerar); a checagem de material
-- volta para a fila como antes.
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
  set art_auto_generation_status = case
        when d.art_auto_generation_task = 'review' then 'review_ready'
        when d.due_date is null then 'pending'
        else 'ready'
      end,
      art_auto_generation_started_at = case
        when d.art_auto_generation_task = 'review' then d.art_auto_generation_started_at
        else null
      end,
      art_auto_generation_error = null
  where not d.is_archived
    and d.art_auto_generation_status in ('processing', 'awaiting_agent')
    and d.art_auto_generation_acked_at is null
    and d.art_auto_generation_delivery_id is not null
    and coalesce(d.art_auto_generation_dispatched_at, d.art_auto_generation_started_at, '-infinity'::timestamptz)
        <= p_now - p_lease
    and d.status in (
      'Aguardando Defini' || chr(231) || chr(227) || 'o de Data',
      'Falta material do cliente', 'Em Fila', 'Fazendo', 'Ajuste'
    );

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
