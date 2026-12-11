import { createHmac, timingSafeEqual } from "crypto";
import { appBaseUrl } from "@/lib/app-base-url";

export type DemandSnapshot = {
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

/** Uma arte pronta para o agente revisar. */
export type ReviewArt = {
  artIndex: number;
  imageUrl: string;
  versionNumber: number;
  /** Texto do prompt do node (o que foi pedido ao modelo, inclusive a copy). */
  promptText: string | null;
  creativeDirection?: {
    concept: string;
    execution: string;
    principles: string;
    compareWith: string[];
    similarityWarning: boolean;
  };
  headline: string | null;
  subheadline: string | null;
  cta: string | null;
  redosLeft: number;
};

/** Refações que o agente pode pedir por arte, por pacote de revisão. */
export const MAX_AGENT_REDOS_PER_ART = 2;

function demandName(briefing: unknown, fallback: string): string {
  if (!briefing || typeof briefing !== "object" || Array.isArray(briefing)) return fallback;
  const title = (briefing as Record<string, unknown>).titulo;
  return typeof title === "string" && title.trim() ? title.trim() : fallback;
}

function agentSecret(): string | null {
  return process.env.OPENBOT_CREATIVE_DEMAND_WEBHOOK_SECRET?.trim() || null;
}

/**
 * Token das URLs do agente (ack, refazer, status, concluir): amarra a chamada
 * a esta demanda + esta entrega. Entrega nova = token novo.
 */
export function creativeAgentAckToken(demandId: string, deliveryId: string): string | null {
  const secret = agentSecret();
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

/** URL de uma rota do agente já com demandId/deliveryId/token (ou null sem config). */
export function agentEndpointUrl(path: string, demandId: string, deliveryId: string): string | null {
  const baseUrl = appBaseUrl();
  const token = creativeAgentAckToken(demandId, deliveryId);
  if (!baseUrl || !token) return null;
  try {
    const u = new URL(path, baseUrl);
    u.searchParams.set("demandId", demandId);
    u.searchParams.set("deliveryId", deliveryId);
    u.searchParams.set("token", token);
    return u.toString();
  } catch {
    return null;
  }
}

function appUrl(path: string): string | null {
  const baseUrl = appBaseUrl();
  if (!baseUrl) return null;
  try {
    return new URL(path, baseUrl).toString();
  } catch {
    console.warn("[creative-agent-webhook] CREATIVEOS_APP_URL inválida; evento sem link");
    return null;
  }
}

/** POST assinado (HMAC) para o webhook do OpenBot. true = relay aceitou. */
async function sendAgentEvent(type: string, data: Record<string, unknown>, deliveryId: string): Promise<boolean> {
  const url = process.env.OPENBOT_CREATIVE_DEMAND_WEBHOOK_URL?.trim();
  const secret = agentSecret();
  if (!url || !secret) {
    console.warn("[creative-agent-webhook] OpenBot webhook não configurado");
    return false;
  }
  // Sem ackUrl o agente não tem como confirmar nem agir: não adianta mandar.
  // false = a demanda volta para a fila e sai de novo quando a URL existir.
  if (!data.ackUrl) {
    console.error("[creative-agent-webhook] sem URL do app (CREATIVEOS_APP_URL) — evento não enviado");
    return false;
  }

  const timestamp = Math.floor(Date.now() / 1000).toString();
  const body = JSON.stringify({ type, occurredAt: new Date().toISOString(), data });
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

function baseDemandData(demand: DemandSnapshot, deliveryId: string) {
  return {
    demandId: demand.id,
    externalId: demand.external_id,
    clientName: demand.client_name_external || "Cliente",
    demandName: demandName(demand.briefing, demand.external_id),
    briefing: demand.briefing,
    demandUrl: appUrl(`/demands/${demand.id}`),
    deliveryId,
    ackUrl: agentEndpointUrl("/api/creative-agent/ack", demand.id, deliveryId),
    status: demand.status,
    dueDate: demand.due_date,
    expectedUpdatedAt: demand.updated_at,
  };
}

/**
 * Demanda entregue ao agente para ele agir: `check_materials` (onboarding —
 * conferir a pasta Materiais no Drive) ou `scheduled` (fluxo antigo, em que o
 * próprio agente gera as artes; só com CREATIVE_AUTO_GENERATION desligada). O
 * agente dá POST na `ackUrl` antes de agir e só segue com `{ proceed: true }`.
 */
export async function notifyCreativeDemandAgent(
  demand: DemandSnapshot,
  action: "scheduled" | "check_materials",
  deliveryId: string
): Promise<boolean> {
  return sendAgentEvent(
    "creative_demand_ready",
    { ...baseDemandData(demand, deliveryId), artes: demand.artes, action },
    deliveryId
  );
}

/**
 * Pacote de revisão: as artes já foram geradas pelo servidor (Space). O agente
 * confirma na `ackUrl`, olha cada `imageUrl` e, para cada arte com problema,
 * chama `redoUrl` com { artIndex, adjustment } (no máximo
 * MAX_AGENT_REDOS_PER_ART por arte). No fim chama `completeUrl` com
 * { summary, needsAttention }.
 */
export async function notifyCreativeDemandReview(
  demand: DemandSnapshot,
  arts: ReviewArt[],
  deliveryId: string
): Promise<boolean> {
  return sendAgentEvent(
    "creative_demand_review",
    {
      ...baseDemandData(demand, deliveryId),
      action: "review",
      ...(arts.some(a => a.creativeDirection) && {
        reviewInstructions: [
          "Compare com as referências e artes anteriores em compareWith e com as demais peças do lote.",
          "similarityWarning indica proximidade visual. Confirme se é cópia ou unidade legítima de campanha.",
          "Julgue legibilidade no celular, copy literal, contraste, logo, anatomia, naturalidade e adequação à mensagem.",
          "Se houver cópia, clichê jurídico, repetição ou cena artificial, envie strategy=concept e descreva o problema em adjustment.",
          "Em correção localizada use strategy=technical e inclua no adjustment todas as correções ainda necessárias.",
          "Não peça refação por mera preferência. Respeite redosLeft. Não solicite material ou edição de prompt ao operador.",
        ].join(" "),
      }),
      spaceUrl: appUrl(`/demands/${demand.id}/flow`),
      arts,
      maxRedosPerArt: MAX_AGENT_REDOS_PER_ART,
      redoUrl: agentEndpointUrl("/api/creative-agent/redo", demand.id, deliveryId),
      artStatusUrl: agentEndpointUrl("/api/creative-agent/art", demand.id, deliveryId),
      completeUrl: agentEndpointUrl("/api/creative-agent/complete", demand.id, deliveryId),
    },
    deliveryId
  );
}
