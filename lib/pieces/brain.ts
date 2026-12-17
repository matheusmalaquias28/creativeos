/**
 * Aviso ao Scale Brain (banco central da Scale) a cada mudança de situação de
 * uma peça: pedida (quando a demanda chega) e entregue (quando vai ao Drive).
 * Contrato: evento criativo.atualizado do POST /ingest do Brain. Desligado se
 * faltar BRAIN_INGEST_URL ou BRAIN_INGEST_CHAVE (chave da fonte "storm" no
 * Brain). Nunca derruba o fluxo: falha só vira aviso no log, e o mesmo id de
 * evento pode ser reenviado sem duplicar.
 */

export type PieceStatus = "pedido" | "em_producao" | "entregue" | "cancelado";

export type BrainEvent = {
  fonte: "storm";
  tipo: "criativo.atualizado";
  id_evento: string;
  cliente_id: null;
  ocorrido_em: string;
  dados: Record<string, unknown>;
};

/** Monta o evento; null quando falta o id do cliente no War */
export function pieceEvent(params: {
  pieceCode: string;
  status: PieceStatus;
  at: string;
  warClientId: string | null;
  clientCode: string | null;
  demandWarId: string | null;
  title: string | null;
  requestedAt: string | null;
  formats?: string[];
  cards?: number;
}): BrainEvent | null {
  const { pieceCode, status, at } = params;
  if (!params.warClientId) return null;
  const dados: Record<string, unknown> = {
    codigo: pieceCode,
    tipo: "arte",
    cliente_war_id: params.warClientId,
    demanda_war_id: params.demandWarId,
    titulo: params.title,
    status,
    pedido_em: params.requestedAt,
  };
  if (params.clientCode) dados.cliente_codigo = params.clientCode;
  if (status === "entregue") dados.entregue_em = at;
  if (params.formats?.length) dados.formatos = params.formats;
  if (params.cards) dados.cards = params.cards;
  return {
    fonte: "storm",
    tipo: "criativo.atualizado",
    // pedido acontece uma vez; cada entrega (reenvio após ajuste) é um evento novo
    id_evento: status === "entregue" ? `storm-${pieceCode}-entregue-${at}` : `storm-${pieceCode}-${status}`,
    cliente_id: null,
    ocorrido_em: at,
    dados,
  };
}

/** Envia os eventos ao Brain. Sem configuração não faz nada. Nunca lança. */
export async function sendToBrain(
  events: (BrainEvent | null)[],
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const eventos = events.filter((e): e is BrainEvent => !!e);
  const url = process.env.BRAIN_INGEST_URL?.trim();
  const chave = process.env.BRAIN_INGEST_CHAVE?.trim();
  if (!eventos.length || !url || !chave) return;
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { authorization: `Bearer ${chave}`, "content-type": "application/json" },
      body: JSON.stringify({ eventos }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.warn(`[scale-brain] ${res.status} ${(await res.text()).slice(0, 300)}`);
  } catch (error) {
    console.warn("[scale-brain] envio falhou:", error instanceof Error ? error.message : error);
  }
}
