import { getPromptArteEditorText } from "@/lib/flow/prompt-arte-text";
import type { ArteData, FlowGraph } from "@/lib/flow/types";

/** Rótulo da linha que o agente escreve no prompt do node ao pedir refação. */
export const REVIEW_ADJUSTMENT_LABEL = "Ajuste da revisão";

/**
 * Escreve o ajuste pedido pelo agente como UMA linha visível no texto do node
 * arte (substitui o ajuste anterior do agente, se houver). É esse texto que
 * vai para o modelo — nada de instrução escondida fora do canvas.
 * Retorna null se o node da arte não existe no grafo.
 */
export function applyReviewAdjustment(
  graph: FlowGraph,
  demandId: string,
  artIndex: number,
  adjustment: string
): FlowGraph | null {
  const clean = adjustment.replace(/\s+/g, " ").trim();
  const prefix = `${REVIEW_ADJUSTMENT_LABEL}:`;
  let found = false;

  const nodes = graph.nodes.map((node) => {
    if (node.type !== "arte") return node;
    const data = node.data as ArteData;
    if (data.demandId !== demandId || data.artIndex !== artIndex || data.format === "story") return node;
    found = true;
    const kept = getPromptArteEditorText(data)
      .split("\n")
      .filter((line) => !line.trim().toLowerCase().startsWith(prefix.toLowerCase()));
    const base = kept.join("\n").trimEnd();
    const promptText = `${base ? `${base}\n` : ""}${prefix} ${clean}`;
    return { ...node, data: { ...data, promptText } };
  });

  return found ? { ...graph, nodes } : null;
}
