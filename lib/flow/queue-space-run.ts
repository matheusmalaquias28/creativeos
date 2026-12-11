import { createAdminClient } from "@/lib/supabase/admin";
import { extractFlowJobParams, flowJobParamsToRow } from "@/lib/flow/extract-flow-jobs";
import { enrichFlowGraphWithProfile } from "@/lib/flow/enrich-graph";
import { loadFlowCreativeProfile } from "@/lib/flow/load-creative-profile";
import { getClientFlowGraph, syncAndPersistDemandReferences } from "@/services/flow";
import { extractNodeJob } from "@/lib/flow/node-job";
import { withGeneratedListItems } from "@/lib/flow/materialize-generated-lists";
import type { FlowGraph } from "@/lib/flow/types";
import { planStorm, savedDirection } from "@/lib/ai/storm/plan";

export type QueueSpaceRunResult =
  | { ok: true; jobsCreated: number }
  | { ok: false; status: number; error: string };

/**
 * Enfileira as artes FEED de uma demanda a partir do grafo SALVO do Space —
 * o mesmo caminho do botão "Executar" (stories só pelo node). O worker não é
 * disparado aqui: quem chama roda `runWorker(demandId)`.
 */
export async function queueSpaceRun(demandId: string, automatic = false): Promise<QueueSpaceRunResult> {
  const supabase = createAdminClient();

  const { data: demand, error: demandError } = await supabase
    .from("creative_demands")
    .select("id, client_id, briefing, flow_graph")
    .eq("id", demandId)
    .single();

  if (demandError || !demand) return { ok: false, status: 404, error: "Demanda não encontrada" };

  const savedGraph = demand.client_id
    ? await getClientFlowGraph(demand.client_id)
    : ((demand.flow_graph as FlowGraph | null) ?? null);

  if (!savedGraph || !savedGraph.nodes?.length) {
    return { ok: false, status: 400, error: "Nenhum fluxo salvo — salve o fluxo antes de executar" };
  }

  // Sincroniza referências cadastradas na página da demanda antes de gerar —
  // sem isso, gerar via API logo após cadastrar uma referência rodaria contra
  // o grafo desatualizado.
  const graph = await withGeneratedListItems(
    await syncAndPersistDemandReferences(demand, savedGraph),
    demand.id
  );
  const profile = await loadFlowCreativeProfile(demand.client_id ?? null);
  const enrichedGraph = enrichFlowGraphWithProfile(graph, profile);
  const briefing = (demand.briefing as { titulo?: string; tipo?: string }) ?? {};
  // Filtra por demandId — o fluxo é compartilhado por cliente.
  const jobParams = extractFlowJobParams(enrichedGraph, briefing, { demandId });

  if (jobParams.length === 0) {
    return { ok: false, status: 400, error: "Nenhuma arte encontrada no fluxo desta demanda" };
  }

  // Reaproveita o job já existente de cada art_index (mesmo id): art_version
  // referencia job_id e a UI só lê as versões do job atual.
  const { data: existingRows } = await supabase
    .from("art_generation_job")
    .select("id, art_index, created_at")
    .eq("demand_id", demandId)
    .order("created_at", { ascending: false });

  const existingByIndex = new Map<number, string>();
  for (const row of existingRows ?? []) {
    if (!existingByIndex.has(row.art_index)) existingByIndex.set(row.art_index, row.id);
  }

  if (automatic) await planStorm(jobParams, demand.client_id, demandId);

  const toInsert = jobParams.filter((p) => !existingByIndex.has(p.art_index));
  const toUpdate = jobParams.filter((p) => existingByIndex.has(p.art_index));

  const [{ error: insertError }, ...updateResults] = await Promise.all([
    toInsert.length > 0
      ? supabase.from("art_generation_job").insert(
          toInsert.map((p) => ({
            demand_id: demandId,
            client_id: demand.client_id,
            art_index: p.art_index,
            status: "queued" as const,
            ephemeral: true,
            params: flowJobParamsToRow(p),
          }))
        )
      : { error: null },
    ...toUpdate.map((p) =>
      supabase
        .from("art_generation_job")
        .update({
          status: "queued" as const,
          error: null,
          ephemeral: true,
          params: flowJobParamsToRow(p),
        })
        .eq("id", existingByIndex.get(p.art_index)!)
    ),
  ]);

  const updateError = updateResults.find((r) => r.error)?.error;
  if (insertError || updateError) {
    return { ok: false, status: 500, error: (insertError ?? updateError)!.message };
  }

  return { ok: true, jobsCreated: jobParams.length };
}

/**
 * Enfileira UMA arte (por artIndex) a partir do grafo salvo — o mesmo caminho
 * do "Gerar" do node (run-node). Reaproveita o job existente do art_index.
 */
export async function queueSpaceArt(
  demandId: string,
  artIndex: number,
  newConcept = false
): Promise<{ ok: true; jobId: string } | { ok: false; status: number; error: string }> {
  const result = await extractNodeJob(demandId, artIndex);
  if (!result.ok) return result;
  const { demand, job } = result;
  const supabase = createAdminClient();

  const { data: existingJob } = await supabase
    .from("art_generation_job")
    .select("id, params")
    .eq("demand_id", demandId)
    .eq("art_index", artIndex)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const previous = savedDirection(existingJob?.params);
  if (previous && process.env.STORM_ENABLED !== "false") {
    if (newConcept) await planStorm([job], demand.client_id, demandId, previous);
    else job.storm = { ...previous, outputHash: null };
  }

  if (existingJob) {
    const { error } = await supabase
      .from("art_generation_job")
      .update({ status: "queued", error: null, ephemeral: true, params: flowJobParamsToRow(job) })
      .eq("id", existingJob.id);
    if (error) return { ok: false, status: 500, error: error.message };
    return { ok: true, jobId: existingJob.id };
  }

  const { data: inserted, error } = await supabase
    .from("art_generation_job")
    .insert({
      demand_id: demandId,
      client_id: demand.client_id,
      art_index: job.art_index,
      status: "queued",
      ephemeral: true,
      params: flowJobParamsToRow(job),
    })
    .select("id")
    .single();
  if (error || !inserted) return { ok: false, status: 500, error: error?.message ?? "Falha ao criar job" };
  return { ok: true, jobId: inserted.id };
}
