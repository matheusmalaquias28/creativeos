import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyCreativeAgentAckToken } from "@/lib/demands/creative-agent-webhook";

/**
 * Confirmação do agente (OpenBot) de que pegou a demanda para processar.
 *
 * O agente recebe `ackUrl` no webhook e dá POST nela ANTES de gerar qualquer
 * arte. Só segue se receber `{ proceed: true }`. Qualquer outra resposta
 * (entrega antiga, já confirmada, demanda arquivada) = não processar — é o que
 * impede geração duplicada quando o relay entrega reenvios acumulados de uma
 * vez ao ligar o PC.
 *
 * Aceita os parâmetros na query (formato da ackUrl) ou no corpo JSON.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REASONS: Record<string, string> = {
  superseded: "Existe uma entrega mais nova desta demanda; ignore esta.",
  already_acknowledged: "Esta entrega já foi confirmada; não processe de novo.",
  not_pending: "A demanda não está mais aguardando o agente.",
  not_found: "Demanda não encontrada ou arquivada.",
};

export async function POST(request: Request) {
  const url = new URL(request.url);
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    // sem corpo JSON — usa só a query
  }
  const pick = (key: string) => {
    const v = url.searchParams.get(key) ?? body[key];
    return typeof v === "string" ? v.trim() : "";
  };
  const demandId = pick("demandId");
  const deliveryId = pick("deliveryId");
  const token = pick("token");

  if (!UUID.test(demandId) || !UUID.test(deliveryId) || !token) {
    return NextResponse.json({ proceed: false, error: "Parâmetros inválidos" }, { status: 400 });
  }
  if (!verifyCreativeAgentAckToken(demandId, deliveryId, token)) {
    return NextResponse.json({ proceed: false, error: "Não autorizado" }, { status: 401 });
  }

  const { data, error } = await createAdminClient().rpc("ack_creative_demand_agent_task", {
    p_demand_id: demandId,
    p_delivery_id: deliveryId,
  });
  if (error) {
    console.error("[creative-agent-ack] falhou", error.message);
    return NextResponse.json({ proceed: false, error: "Erro ao confirmar" }, { status: 500 });
  }

  if (data === "ok") {
    return NextResponse.json({ proceed: true, demandId, deliveryId });
  }
  const reason = typeof data === "string" ? data : "unknown";
  return NextResponse.json(
    { proceed: false, reason, message: REASONS[reason] ?? "Não processe esta entrega." },
    { status: 409 }
  );
}
