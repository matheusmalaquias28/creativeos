-- Status interno do Storm ("Revisar Artes da IA"): definido quando o agente de
-- IA termina de fazer e revisar as artes. Ele não vai para o WAR, então o WAR
-- continua com o status anterior. `war_status` guarda esse status para que
-- outros avisos ao WAR (ex.: mudança de data, que exige `status`) mandem o
-- status que o WAR conhece, e não o interno.

alter table public.creative_demands
  add column if not exists war_status text;

comment on column public.creative_demands.war_status is
  'Último status enviado ao WAR enquanto status é um status interno do Storm (ex.: Revisar Artes da IA). Null fora disso.';
