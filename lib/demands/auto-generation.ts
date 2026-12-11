import { randomUUID } from "crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { runWorker } from "@/lib/ai/imagegen/worker";
import { queueSpaceRun } from "@/lib/flow/queue-space-run";
import { savedDirection } from "@/lib/ai/storm/plan";
import { closeMatch } from "@/lib/ai/storm/similarity";
import { getOrCreateClientFlowGraph } from "@/services/flow";
import { parseArtes, parseBriefing } from "@/services/demands";
import {
  MAX_AGENT_REDOS_PER_ART,
  notifyCreativeDemandReview,
  type DemandSnapshot,
  type ReviewArt,
} from "@/lib/demands/creative-agent-webhook";

/**
 * Geração automática das artes pelo SERVIDOR, depois que o código definiu a
 * data. Usa o mesmo Space da demanda (grafo + "Executar"), então tudo que
 * entrou na geração fica visível no canvas. O agente (OpenBot) só entra depois,
 * para revisar — ver dispatchReviewReady.
 */

/** Job em `processing` há mais que isso foi derrubado (função encerrada). */
const STALE_PROCESSING_MS = 15 * 60_000;

const DEMAND_SNAPSHOT_COLUMNS =
  "id, external_id, client_name_external, briefing, artes, status, due_date, updated_at, is_archived";

/**
 * Claim → gerando: garante o grafo do Space, enfileira as artes feed e roda o
 * worker. Retorna o worker como promise (quem chama decide se usa after()).
 */
export async function startAutoGeneration(
  demandId: string
): Promise<{ ok: true; run: () => Promise<void> } | { ok: false; error: string }> {
  const supabase = createAdminClient();
  const { data: row } = await supabase
    .from("creative_demands")
    .select("id, client_id, artes, briefing")
    .eq("id", demandId)
    .maybeSingle();
  if (!row) return { ok: false, error: "Demanda não encontrada" };

  const demand = {
    id: row.id,
    client_id: row.client_id,
    artes: parseArtes(row.artes),
    briefing: parseBriefing(row.briefing),
  };
  const numArtes = demand.briefing?.quantidadeArtes ?? (demand.artes.length > 0 ? demand.artes.length : 1);

  // Cria/funde o Space da demanda se ninguém abriu ainda — mesmo caminho da página.
  await getOrCreateClientFlowGraph(demand, numArtes);

  const queued = await queueSpaceRun(demandId, true);
  if (!queued.ok) {
    await supabase
      .from("creative_demands")
      .update({
        art_auto_generation_status: "failed",
        art_auto_generation_finished_at: new Date().toISOString(),
        art_auto_generation_error: `Não foi possível gerar pelo Space: ${queued.error}`,
      })
      .eq("id", demandId);
    return { ok: false, error: queued.error };
  }

  await supabase
    .from("creative_demands")
    .update({
      art_auto_generation_status: "generating",
      art_auto_generation_task: "review",
      art_auto_generation_redos: {},
      art_auto_generation_summary: null,
      art_auto_generation_delivery_id: null,
      art_auto_generation_acked_at: null,
      art_auto_generation_dispatched_at: null,
      art_auto_generation_error: null,
    })
    .eq("id", demandId)
    .eq("art_auto_generation_status", "processing");

  return {
    ok: true,
    run: async () => {
      try {
        await runWorker(demandId);
      } finally {
        await settleAutoGeneration(demandId);
      }
    },
  };
}

/**
 * Gerando → pronta para revisão (ou falha), quando todos os jobs da demanda
 * terminaram. Idempotente: o cron também chama, cobrindo o caso de a função
 * que rodava o worker ter sido encerrada no meio.
 */
export async function settleAutoGeneration(demandId: string): Promise<void> {
  const supabase = createAdminClient();
  const { data: demand } = await supabase
    .from("creative_demands")
    .select("art_auto_generation_status")
    .eq("id", demandId)
    .maybeSingle();
  if (demand?.art_auto_generation_status !== "generating") return;

  const { data: jobs } = await supabase
    .from("art_generation_job")
    .select("id, status, error, updated_at")
    .eq("demand_id", demandId);

  const now = Date.now();
  for (const job of jobs ?? []) {
    if (job.status === "queued") return; // ainda na fila
    if (job.status === "processing") {
      if (now - new Date(job.updated_at).getTime() < STALE_PROCESSING_MS) return;
      await supabase
        .from("art_generation_job")
        .update({ status: "failed", error: "Geração interrompida (tempo esgotado)" })
        .eq("id", job.id)
        .eq("status", "processing");
    }
  }

  const arts = await loadReviewArts(demandId, {});
  if (arts.length > 0) {
    await supabase
      .from("creative_demands")
      .update({ art_auto_generation_status: "review_ready" })
      .eq("id", demandId)
      .eq("art_auto_generation_status", "generating");
    return;
  }

  const errors = [...new Set((jobs ?? []).map((j) => j.error).filter(Boolean))].join(" | ");
  await supabase
    .from("creative_demands")
    .update({
      art_auto_generation_status: "failed",
      art_auto_generation_finished_at: new Date().toISOString(),
      art_auto_generation_error: `Nenhuma arte foi gerada.${errors ? ` ${errors}` : ""}`,
    })
    .eq("id", demandId)
    .eq("art_auto_generation_status", "generating");
}

/** Versão feed atual de cada arte gerada da demanda (o que o agente revisa). */
export async function loadReviewArts(
  demandId: string,
  redos: Record<string, number>
): Promise<ReviewArt[]> {
  const supabase = createAdminClient();
  const { data: jobs } = await supabase
    .from("art_generation_job")
    .select("id, art_index, params")
    .eq("demand_id", demandId)
    // Só artes cuja última geração deu certo — uma que falhou agora não pode
    // ser revisada pela versão antiga que ficou na pilha.
    .eq("status", "succeeded")
    .order("art_index", { ascending: true });
  if (!jobs?.length) return [];

  const { data: versions } = await supabase
    .from("art_version")
    .select("job_id, result_url, version_number")
    .in("job_id", jobs.map((j) => j.id))
    .eq("format", "feed")
    .eq("is_current", true);
  const byJob = new Map((versions ?? []).map((v) => [v.job_id, v]));

  const arts: ReviewArt[] = [];
  for (const job of jobs) {
    const version = byJob.get(job.id);
    if (!version) continue;
    const p = (job.params ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof p[k] === "string" && (p[k] as string).trim() ? (p[k] as string) : null);
    const direction = savedDirection(p);
    const comparisons = direction?.comparisons ?? [];
    const hash = direction?.outputHash;
    const similar = hash ? comparisons.filter(c => c.hash && closeMatch(hash, c.hash)) : [];
    arts.push({
      ...(direction && {
        creativeDirection: {
          concept: direction.concept,
          execution: direction.execution,
          principles: direction.principles,
          compareWith: comparisons.filter(c => c.source === "inspiration" || similar.includes(c)).map(c => c.url),
          similarityWarning: similar.length > 0,
        },
      }),
      artIndex: job.art_index,
      imageUrl: version.result_url,
      versionNumber: version.version_number,
      promptText: str("prompt_text"),
      headline: str("headline"),
      subheadline: str("subheadline"),
      cta: str("cta"),
      redosLeft: Math.max(0, MAX_AGENT_REDOS_PER_ART - (redos[String(job.art_index)] ?? 0)),
    });
  }
  return arts;
}

/** Pronta para revisão → enviada ao agente (até `limit` por tick). */
export async function dispatchReviewReady(limit = 3): Promise<number> {
  const supabase = createAdminClient();
  const { data: ready } = await supabase
    .from("creative_demands")
    .select("id")
    .eq("art_auto_generation_status", "review_ready")
    .eq("is_archived", false)
    .order("updated_at", { ascending: true })
    .limit(limit);

  let dispatched = 0;
  for (const { id } of ready ?? []) {
    const deliveryId = randomUUID();
    const { data: current } = await supabase
      .from("creative_demands")
      .select("art_auto_generation_attempts, art_auto_generation_redos")
      .eq("id", id)
      .maybeSingle();

    const { data: demand } = await supabase
      .from("creative_demands")
      .update({
        art_auto_generation_status: "awaiting_agent",
        art_auto_generation_delivery_id: deliveryId,
        art_auto_generation_acked_at: null,
        art_auto_generation_dispatched_at: new Date().toISOString(),
        art_auto_generation_attempts: (current?.art_auto_generation_attempts ?? 0) + 1,
      })
      .eq("id", id)
      .eq("art_auto_generation_status", "review_ready")
      .select(DEMAND_SNAPSHOT_COLUMNS)
      .maybeSingle();
    if (!demand) continue;

    const redos = (current?.art_auto_generation_redos ?? {}) as Record<string, number>;
    const arts = await loadReviewArts(id, redos);
    const sent = arts.length > 0 && (await notifyCreativeDemandReview(demand as DemandSnapshot, arts, deliveryId));
    if (sent) {
      dispatched += 1;
    } else {
      await supabase
        .from("creative_demands")
        .update({ art_auto_generation_status: "review_ready", art_auto_generation_dispatched_at: null })
        .eq("id", id)
        .eq("art_auto_generation_delivery_id", deliveryId);
    }
  }
  return dispatched;
}

/** Demandas em `generating` — o cron as reavalia (cobre worker derrubado). */
export async function settleStaleGenerations(): Promise<void> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("creative_demands")
    .select("id")
    .eq("art_auto_generation_status", "generating")
    .eq("is_archived", false);
  for (const { id } of data ?? []) await settleAutoGeneration(id);
}
