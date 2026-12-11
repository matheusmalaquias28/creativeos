import { NextResponse, after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { runWorker } from "@/lib/ai/imagegen/worker";
import { authorizeAgentRequest } from "@/lib/demands/creative-agent-auth";
import { agentEndpointUrl, MAX_AGENT_REDOS_PER_ART } from "@/lib/demands/creative-agent-webhook";
import { loadReviewArts } from "@/lib/demands/auto-generation";
import { applyReviewAdjustment } from "@/lib/flow/review-adjustment";
import { queueSpaceArt } from "@/lib/flow/queue-space-run";
import { wantsNewConcept } from "@/lib/ai/storm/direction";
import { getClientFlowGraph, upsertClientFlowGraph } from "@/services/flow";
import type { FlowGraph } from "@/lib/flow/types";

export const maxDuration = 300;

/** Espera a nova versão até aqui; depois devolve 202 e o agente consulta o status. */
const WAIT_MS = 240_000;

/**
 * O agente pede para refazer uma arte: POST { artIndex, adjustment }.
 * O ajuste vira a linha "Ajuste da revisão: ..." no prompt do node (visível no
 * Space) e a arte é regerada pelo mesmo caminho do "Gerar" do node. Responde
 * com a nova imagem (ou 202 + artStatusUrl se demorar mais de 4 min).
 */
export async function POST(request: Request) {
  const auth = await authorizeAgentRequest(request);
  if (!auth.ok) return auth.response;
  const { demand, deliveryId, body } = auth.value;

  const artIndex = typeof body.artIndex === "number" ? body.artIndex : Number(body.artIndex);
  const adjustment = typeof body.adjustment === "string" ? body.adjustment.trim() : "";
  if (!Number.isInteger(artIndex) || artIndex < 0) {
    return NextResponse.json({ proceed: false, error: "artIndex inválido" }, { status: 400 });
  }
  if (adjustment.length < 3 || adjustment.length > 1500) {
    return NextResponse.json(
      { proceed: false, error: "adjustment deve ter entre 3 e 1500 caracteres" },
      { status: 400 }
    );
  }

  const used = demand.art_auto_generation_redos[String(artIndex)] ?? 0;
  if (used >= MAX_AGENT_REDOS_PER_ART) {
    return NextResponse.json(
      {
        proceed: false,
        reason: "redo_limit",
        message: `Limite de ${MAX_AGENT_REDOS_PER_ART} refações desta arte atingido. Conclua com needsAttention: true.`,
      },
      { status: 409 }
    );
  }

  const supabase = createAdminClient();
  const graph = demand.client_id
    ? await getClientFlowGraph(demand.client_id)
    : ((demand.flow_graph as FlowGraph | null) ?? null);
  const adjusted = graph ? applyReviewAdjustment(graph, demand.id, artIndex, adjustment) : null;
  if (!adjusted) {
    return NextResponse.json({ proceed: false, error: "Arte não encontrada no Space da demanda" }, { status: 404 });
  }

  if (demand.client_id) {
    await upsertClientFlowGraph(demand.client_id, adjusted);
  } else {
    await supabase.from("creative_demands").update({ flow_graph: adjusted }).eq("id", demand.id);
  }

  const redos = { ...demand.art_auto_generation_redos, [String(artIndex)]: used + 1 };
  await supabase
    .from("creative_demands")
    .update({ art_auto_generation_redos: redos })
    .eq("id", demand.id)
    .eq("art_auto_generation_delivery_id", deliveryId);

  const queued = await queueSpaceArt(demand.id, artIndex, wantsNewConcept(adjustment, body.strategy));
  if (!queued.ok) {
    return NextResponse.json({ proceed: false, error: queued.error }, { status: queued.status });
  }

  // after(): se a resposta 202 sair antes, a geração continua rodando.
  const worker = runWorker({ demandId: demand.id, jobId: queued.jobId });
  after(() => worker.catch((err: unknown) => console.error("[creative-agent/redo] worker:", err instanceof Error ? err.message : err)));
  const finished = await Promise.race([
    worker.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), WAIT_MS)),
  ]).catch(() => true);

  const statusUrl = agentEndpointUrl("/api/creative-agent/art", demand.id, deliveryId);
  if (!finished) {
    return NextResponse.json(
      { proceed: true, status: "processing", artIndex, artStatusUrl: statusUrl ? `${statusUrl}&artIndex=${artIndex}` : null },
      { status: 202 }
    );
  }

  const { data: job } = await supabase
    .from("art_generation_job")
    .select("status, error")
    .eq("id", queued.jobId)
    .maybeSingle();
  if (job?.status !== "succeeded") {
    return NextResponse.json(
      { proceed: true, status: "failed", artIndex, error: job?.error ?? "A geração falhou", redosLeft: MAX_AGENT_REDOS_PER_ART - used - 1 },
      { status: 200 }
    );
  }

  const art = (await loadReviewArts(demand.id, redos)).find((a) => a.artIndex === artIndex);
  return NextResponse.json({ proceed: true, status: "succeeded", art });
}
