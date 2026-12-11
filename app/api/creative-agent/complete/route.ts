import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { authorizeAgentRequest } from "@/lib/demands/creative-agent-auth";
import { warVisibleStatus } from "@/lib/demands/war-status-callback";
import { DEMAND_AI_REVIEW_STATUS, shouldMoveToAiReview } from "@/types/demand";

/**
 * O agente terminou de fazer e revisar as artes: POST { summary, needsAttention }.
 * - needsAttention false → `awaiting_review` (artes prontas para aprovação humana).
 * - needsAttention true  → `failed` com o resumo como alerta na página da
 *   demanda (algo que o agente não conseguiu resolver em 2 refações).
 *
 * Nos dois casos a demanda vai para o status interno "Revisar Artes da IA",
 * que só existe no Storm: o WAR não é avisado e continua com o status que
 * tinha (guardado em `war_status`). Demanda já concluída ou já em aprovação
 * (Gestor, Cliente, Copy, Aprovado) mantém o status.
 */
export async function POST(request: Request) {
  const auth = await authorizeAgentRequest(request);
  if (!auth.ok) return auth.response;
  const { demand, deliveryId, body } = auth.value;

  const summary = typeof body.summary === "string" ? body.summary.trim().slice(0, 4000) : "";
  const needsAttention = body.needsAttention === true || body.needsAttention === "true";
  if (!summary) {
    return NextResponse.json({ proceed: false, error: "summary é obrigatório" }, { status: 400 });
  }

  const moveToAiReview = shouldMoveToAiReview(demand.status);
  const now = new Date().toISOString();

  const { data, error } = await createAdminClient()
    .from("creative_demands")
    .update({
      art_auto_generation_status: needsAttention ? "failed" : "awaiting_review",
      art_auto_generation_summary: summary,
      art_auto_generation_error: needsAttention ? summary : null,
      art_auto_generation_finished_at: now,
      ...(moveToAiReview
        ? {
            status: DEMAND_AI_REVIEW_STATUS,
            war_status: warVisibleStatus(demand.status, demand.war_status),
            updated_at: now,
          }
        : {}),
    })
    .eq("id", demand.id)
    .eq("art_auto_generation_delivery_id", deliveryId)
    .eq("art_auto_generation_status", "awaiting_agent")
    .select("id, status")
    .maybeSingle();

  if (error) return NextResponse.json({ proceed: false, error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ proceed: false, reason: "not_in_review" }, { status: 409 });
  return NextResponse.json({
    proceed: true,
    status: needsAttention ? "failed" : "awaiting_review",
    demandStatus: data.status,
  });
}
