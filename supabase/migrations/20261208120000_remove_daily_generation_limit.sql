-- Sem limite diário de gerações: toda demanda pronta (com data, cliente e de 1
-- a 5 artes) é pega pela fila. O teto de 5 demandas por dia continua na regra
-- de datas (assign_creative_demand_due_dates), que não muda aqui.

create or replace function public.claim_creative_demand_agent_task(
  p_now timestamptz default now()
)
returns table (
  result_demand_id uuid,
  result_external_id text,
  result_action text,
  result_error text
)
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_item record;
begin
  perform pg_advisory_xact_lock(hashtext('creative-demand-agent-queue'));

  for v_item in
    select d.id, d.external_id,
           case when jsonb_typeof(d.artes) = 'array'
             then jsonb_array_length(d.artes) else 0 end as art_count
    from public.creative_demands d
    where not d.is_archived
      and d.client_id is not null
      and d.status in (
        'Aguardando Defini' || chr(231) || chr(227) || 'o de Data',
        'Falta material do cliente', 'Em Fila', 'Fazendo', 'Ajuste'
      )
      and d.art_auto_generation_status = 'ready'
    order by coalesce(d.external_created_at, d.created_at), d.id
    for update of d skip locked
  loop
    if v_item.art_count < 1 or v_item.art_count > 5 then
      update public.creative_demands d
      set art_auto_generation_status = 'blocked',
          art_auto_generation_finished_at = p_now,
          art_auto_generation_started_at = null,
          art_auto_generation_error = 'O fluxo do agente aceita de 1 a 5 artes por demanda.'
      where d.id = v_item.id;

      result_demand_id := v_item.id;
      result_external_id := v_item.external_id;
      result_action := 'blocked';
      result_error := 'O fluxo do agente aceita de 1 a 5 artes por demanda.';
      return next;
      return;
    end if;

    update public.creative_demands d
    set art_auto_generation_status = 'processing',
        art_auto_generation_started_at = p_now,
        art_auto_generation_finished_at = null,
        art_auto_generation_error = null
    where d.id = v_item.id
      and d.art_auto_generation_status in ('pending', 'ready')
    returning d.id, d.external_id
      into result_demand_id, result_external_id;

    if found then
      result_action := 'claimed';
      result_error := null;
      return next;
      return;
    end if;
  end loop;
end;
$$;

revoke all on function public.claim_creative_demand_agent_task(timestamptz)
  from public, anon, authenticated;
grant execute on function public.claim_creative_demand_agent_task(timestamptz)
  to service_role;
