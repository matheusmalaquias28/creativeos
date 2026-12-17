-- Código da peça (padrão de nomes da Scale, T04 do Scale Brain): S + 5 dígitos
-- ou mais, um por peça, criado quando a demanda chega e nunca reaproveitado.
-- Peça = uma arte do briefing (feed e story da mesma arte são a mesma peça) ou
-- o carrossel inteiro (as páginas viram os cards _c01, _c02...). Vai no nome do
-- arquivo entregue no Drive (C0412_S00873_4x5.png) e no aviso ao Scale Brain.

create sequence if not exists public.peca_seq;

create or replace function public.next_peca_codigo()
returns text
language sql
volatile
set search_path = ''
as $$
  select 'S' || lpad(n::text, greatest(5, length(n::text)), '0')
  from (select nextval('public.peca_seq') as n) s
$$;
revoke execute on function public.next_peca_codigo() from public;
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke execute on function public.next_peca_codigo() from %I', r);
    end if;
  end loop;
end $$;

create table if not exists public.creative_demand_pieces (
  demand_id   uuid not null references public.creative_demands (id) on delete cascade,
  piece_index integer not null check (piece_index >= 1),
  codigo      text not null unique default public.next_peca_codigo()
              check (codigo ~ '^S[0-9]{5,}$'),
  created_at  timestamptz not null default now(),
  primary key (demand_id, piece_index)
);
comment on table public.creative_demand_pieces is
  'Código de cada peça da demanda. piece_index = número da arte no briefing (1..N); carrossel tem uma peça só (1).';

alter table public.creative_demand_pieces enable row level security;

drop policy if exists "Authenticated users can view demand pieces" on public.creative_demand_pieces;
create policy "Authenticated users can view demand pieces"
  on public.creative_demand_pieces for select
  to authenticated
  using (true);
