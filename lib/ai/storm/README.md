# Direção automática do Storm

A fila do WAR com `CREATIVE_AUTO_GENERATION=true` chama `planStorm` antes de
enfileirar o feed. O botão Executar, o preview manual, as listas em modo de
reprodução e os stories continuam usando o grafo sem planejamento. Não há
migração de banco, tela nova ou etapa de aprovação adicional.

## Operação

- `STORM_ENABLED=false` desliga o planejamento para novas execuções e refações.
  Jobs já enfileirados carregam a direção gravada no momento da montagem.
- A análise usa `OPENAI_API_KEY` e `STORM_VISION_MODEL` (padrão
  `gpt-4.1-mini`). Há custo de visão e texto por grupo de até quatro peças.
  O número de imagens geradas continua seguindo o Space.
- O planejador envia à OpenAI a copy, as instruções, miniaturas de inspirações e
  histórico do mesmo cliente. O histórico global consulta apenas os IDs de
  acervo usados recentemente. A seleção exclui marcas e sujeitos classificados
  assim no acervo. Não há consulta ao Drive.
- O orçamento da análise é de 25 segundos por demanda. Sem chave, com erro
  ou resposta incompleta, as peças sem plano recebem uma direção local e
  mantêm suas referências. O modo fica em `art_generation_job.params.storm.mode`.
- A direção e a seleção são por execução. `prompt_final` registra o pedido
  efetivo e o preview manual continua mostrando o pedido do grafo.
  `approved` identifica exemplos aprovados quando disponível. Uma peça sem
  aprovação explícita não é tratada como rejeitada.

## Pesquisa pública

Em uma refação conceitual ou quando uma arte sem inspiração tem menos de seis
opções de estilo ainda pouco usadas, o servidor faz uma busca por demanda
via Responses API com `web_search`. Usa a mesma chave e `STORM_SEARCH_MODEL`
(padrão `gpt-4.1-mini`). A pesquisa tem custo próprio. A consulta pública
usa apenas temas predefinidos, sem dados da demanda. O cache em memória
por tema dura seis horas por processo, ou cinco minutos sem resultados.

O planejador pode analisar até três prévias públicas de projetos do Behance
ou pins do Pinterest. Apenas as instruções derivadas entram na geração.
O campo `params.storm.sourcePage` guarda o link do projeto selecionado.
Sem resultados, acesso público ou resposta em dez segundos, segue a seleção
interna. Use `STORM_RESEARCH=false` para desativar a busca.

## Montagem local

Quando a direção propõe `layout` e os campos cabem no formato, o provedor
gera o fundo. O servidor aplica os contornos das fontes locais, o CTA e o
arquivo de logo. A versão sem logo mantém a tipografia. Se o briefing
exige texto livre, uma fonte específica ou uma peça integrada, continua a
geração integral. Se a renderização falhar após gerar o fundo, a recuperação
pode consumir uma geração integral adicional. `STORM_COMPOSE=false` desativa
a montagem. Ambas as opções são independentes.

## Revisão

O webhook mantém o formato existente e inclui `reviewInstructions` e
`arts[].creativeDirection`. O alerta de semelhança é uma heurística de
estrutura visual. O agente deve comparar as imagens antes de pedir refação.
No POST de refação, `strategy` é opcional. O valor `technical` mantém o plano.
O valor `concept` troca a ideia e evita reutilizar a amostra de acervo anterior.
Sem esse campo o servidor interpreta o texto de `adjustment`. O limite de
duas refações permanece.

## Avaliação sem alterar a rotina

Em uma cópia isolada dos dados, compare as mesmas demandas com a opção
ligada e desligada. Mantenha provedor, copy, resolução e quantidade iguais.
Separe casos com apenas logo, com referência do WAR e com foto obrigatória.
Compare a fração de aprovações sem refação, as refações por peça e o custo
por arte aprovada. Separe resultados de reserva dos resultados com visão.
Não rode dois crons apontando para a mesma fila.
