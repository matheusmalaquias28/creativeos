import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { authorizeAgentRequest } from "@/lib/demands/creative-agent-auth";

/**
 * O agente terminou a revisão: POST { summary, needsAttention }.
 * - needsAttention false → `awaiting_review` (artes prontas para aprovação humana).
 * - needsAttention true  → `failed` com o resumo como alerta na página da
 *   demanda (algo que o agente não conseguiu resolver em 2 refações).
 * O status operacional da demanda (WAR) não muda.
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

  const { data, error } = await createAdminClient()
    .from("creative_demands")
    .update({
      art_auto_generation_status: needsAttention ? "failed" : "awaiting_review",
      art_auto_generation_summary: summary,
      art_auto_generation_error: needsAttention ? summary : null,
      art_auto_generation_finished_at: new Date().toISOString(),
    })
    .eq("id", demand.id)
    .eq("art_auto_generation_delivery_id", deliveryId)
    .eq("art_auto_generation_status", "awaiting_agent")
    .select("id")
    .maybeSingle();

  if (error) return NextResponse.json({ proceed: false, error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ proceed: false, reason: "not_in_review" }, { status: 409 });
  return NextResponse.json({ proceed: true, status: needsAttention ? "failed" : "awaiting_review" });
}
