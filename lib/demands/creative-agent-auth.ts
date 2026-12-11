import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyCreativeAgentAckToken } from "@/lib/demands/creative-agent-webhook";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AgentDemand = {
  id: string;
  client_id: string | null;
  flow_graph: unknown;
  /** Status operacional da demanda (vocabulário do WAR ou status interno do Storm). */
  status: string | null;
  war_status: string | null;
  art_auto_generation_status: string;
  art_auto_generation_task: string | null;
  art_auto_generation_redos: Record<string, number>;
};

export type AgentRequest = {
  demand: AgentDemand;
  deliveryId: string;
  body: Record<string, unknown>;
};

/**
 * Autentica uma chamada do agente às rotas de revisão (refazer/status/concluir).
 * demandId/deliveryId/token vêm na query (formato das URLs do pacote) ou no
 * corpo JSON. Só vale a entrega VIGENTE, já confirmada na ackUrl, de uma
 * revisão em andamento — qualquer outra coisa recebe 409 e o agente para.
 */
export async function authorizeAgentRequest(
  request: Request
): Promise<{ ok: true; value: AgentRequest } | { ok: false; response: NextResponse }> {
  const url = new URL(request.url);
  let body: Record<string, unknown> = {};
  if (request.method !== "GET") {
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      // sem corpo JSON — usa só a query
    }
  }
  const pick = (key: string) => {
    const v = url.searchParams.get(key) ?? body[key];
    return typeof v === "string" ? v.trim() : "";
  };
  const demandId = pick("demandId");
  const deliveryId = pick("deliveryId");
  const token = pick("token");

  const fail = (status: number, payload: Record<string, unknown>) => ({
    ok: false as const,
    response: NextResponse.json({ proceed: false, ...payload }, { status }),
  });

  if (!UUID.test(demandId) || !UUID.test(deliveryId) || !token) {
    return fail(400, { error: "Parâmetros inválidos" });
  }
  if (!verifyCreativeAgentAckToken(demandId, deliveryId, token)) {
    return fail(401, { error: "Não autorizado" });
  }

  const { data } = await createAdminClient()
    .from("creative_demands")
    .select(
      "id, client_id, flow_graph, status, war_status, is_archived, art_auto_generation_status, art_auto_generation_task, art_auto_generation_delivery_id, art_auto_generation_acked_at, art_auto_generation_redos"
    )
    .eq("id", demandId)
    .maybeSingle();

  if (!data || data.is_archived) return fail(409, { reason: "not_found", message: "Demanda não encontrada ou arquivada." });
  if (data.art_auto_generation_delivery_id !== deliveryId) {
    return fail(409, { reason: "superseded", message: "Existe uma entrega mais nova desta demanda; pare esta." });
  }
  if (!data.art_auto_generation_acked_at) {
    return fail(409, { reason: "not_acknowledged", message: "Confirme na ackUrl antes de usar esta rota." });
  }
  if (data.art_auto_generation_task !== "review" || data.art_auto_generation_status !== "awaiting_agent") {
    return fail(409, { reason: "not_in_review", message: "A demanda não está mais em revisão pelo agente." });
  }

  return {
    ok: true,
    value: {
      demand: {
        id: data.id,
        client_id: data.client_id,
        flow_graph: data.flow_graph,
        status: data.status,
        war_status: data.war_status,
        art_auto_generation_status: data.art_auto_generation_status,
        art_auto_generation_task: data.art_auto_generation_task,
        art_auto_generation_redos: (data.art_auto_generation_redos ?? {}) as Record<string, number>,
      },
      deliveryId,
      body,
    },
  };
}
