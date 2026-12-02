import { createHmac, timingSafeEqual } from "crypto";

type DemandSnapshot = {
  id: string;
  external_id: string;
  client_name_external: string | null;
  briefing: unknown;
  artes: unknown;
  status: string | null;
  due_date: string | null;
  updated_at: string;
  is_archived: boolean;
};

function demandName(briefing: unknown, fallback: string): string {
  if (!briefing || typeof briefing !== "object" || Array.isArray(briefing)) return fallback;
  const title = (briefing as Record<string, unknown>).titulo;
  return typeof title === "string" && title.trim() ? title.trim() : fallback;
}

function ackSecret(): string | null {
  return process.env.OPENBOT_CREATIVE_DEMAND_WEBHOOK_SECRET?.trim() || null;
}

/** Token da ackUrl: amarra a confirmação a esta demanda + esta entrega. */
export function creativeAgentAckToken(demandId: string, deliveryId: string): string | null {
  const secret = ackSecret();
  if (!secret) return null;
  return createHmac("sha256", secret).update(`ack.${demandId}.${deliveryId}`).digest("hex");
}

export function verifyCreativeAgentAckToken(
  demandId: string,
  deliveryId: string,
  token: string
): boolean {
  const expected = creativeAgentAckToken(demandId, deliveryId);
  if (!expected || token.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

/**
 * Entrega uma demanda estável ao agente para operação visual no Storm.
 *
 * O payload traz `ackUrl`: o agente DEVE dar POST nela antes de gerar qualquer
 * arte e só seguir se a resposta for `{ proceed: true }`. Sem essa confirmação
 * em 30 min a demanda volta para a fila e é reenviada (o relay do OpenBot
 * aceita o webhook mesmo com o PC do agente desligado).
 */
export async function notifyCreativeDemandAgent(
  demand: DemandSnapshot,
  action: "scheduled" | "check_materials",
  deliveryId: string
): Promise<boolean> {
  const url = process.env.OPENBOT_CREATIVE_DEMAND_WEBHOOK_URL?.trim();
  const secret = process.env.OPENBOT_CREATIVE_DEMAND_WEBHOOK_SECRET?.trim();
  if (!url || !secret) {
    console.warn("[creative-agent-webhook] OpenBot webhook não configurado");
    return false;
  }

  const baseUrl = process.env.CREATIVEOS_APP_URL?.trim();
  let demandUrl: string | null = null;
  if (baseUrl) {
    try {
      demandUrl = new URL(`/demands/${demand.id}`, baseUrl).toString();
    } catch {
      console.warn("[creative-agent-webhook] CREATIVEOS_APP_URL inválida; evento sem link");
    }
  }

  let ackUrl: string | null = null;
  const ackToken = creativeAgentAckToken(demand.id, deliveryId);
  if (baseUrl && ackToken) {
    try {
      const u = new URL("/api/creative-agent/ack", baseUrl);
      u.searchParams.set("demandId", demand.id);
      u.searchParams.set("deliveryId", deliveryId);
      u.searchParams.set("token", ackToken);
      ackUrl = u.toString();
    } catch {
      // CREATIVEOS_APP_URL inválida — já avisado acima.
    }
  }

  const timestamp = Math.floor(Date.now() / 1000).toString();
  const body = JSON.stringify({
    type: "creative_demand_ready",
    occurredAt: new Date().toISOString(),
    data: {
      demandId: demand.id,
      externalId: demand.external_id,
      clientName: demand.client_name_external || "Cliente",
      demandName: demandName(demand.briefing, demand.external_id),
      briefing: demand.briefing,
      artes: demand.artes,
      demandUrl,
      deliveryId,
      ackUrl,
      action,
      status: demand.status,
      dueDate: demand.due_date,
      expectedUpdatedAt: demand.updated_at,
    },
  });
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${deliveryId}.${body}`)
    .digest("hex");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-openbot-timestamp": timestamp,
        "x-openbot-delivery-id": deliveryId,
        "x-openbot-signature": `sha256=${signature}`,
      },
      body,
      signal: controller.signal,
    });
    if (!response.ok) {
      console.error("[creative-agent-webhook] OpenBot respondeu", response.status);
      return false;
    }
    return true;
  } catch (error) {
    console.error(
      "[creative-agent-webhook] falha ao acionar o agente:",
      error instanceof Error ? error.message : error
    );
    return false;
  } finally {
    clearTimeout(timer);
  }
}
