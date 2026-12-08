import type { ListaImagensData } from "./types";

/**
 * Imagens GERADAS que alimentam uma Lista.
 *
 * Um node arte/saidaArte só conhece a própria pilha em runtime (art_version),
 * então a Lista guarda essas URLs em `items` (com a origem em `itemSources`) —
 * é isso que o servidor usa no fan-out. Antes isso só acontecia no evento de
 * "geração terminou" com o canvas aberto: se a arte terminasse com a página
 * fechada (geração automática, ou Gerar e sair), a Lista ficava vazia mesmo
 * conectada e era preciso religar. Aqui a Lista é RECONCILIADA com a pilha
 * atual de cada origem conectada, sempre que a pilha é conhecida — no canvas
 * (efeito) e no servidor (antes de extrair o job). Isomórfico.
 */

type NodeLike = { id: string; type?: string; data: unknown };
type EdgeLike = { source: string; target: string };

/** Pilha gerada por node (nodeId → URLs na ordem da pilha). */
export type GeneratedStacks = Map<string, string[]>;

export function isGeneratorNodeType(type: string | undefined): boolean {
  return type === "arte" || type === "saidaArte";
}

/** Troca na lista os itens vindos de `sourceId` por `urls`; o resto fica. */
export function replaceSourceItems(
  data: ListaImagensData,
  sourceId: string,
  urls: string[]
): ListaImagensData {
  const sources = data.itemSources ?? {};
  const kept = (data.items ?? []).filter((u) => sources[u] !== sourceId && !urls.includes(u));
  const itemSources: Record<string, string> = {};
  for (const u of kept) if (sources[u]) itemSources[u] = sources[u];
  for (const u of urls) itemSources[u] = sourceId;
  return { ...data, items: [...kept, ...urls], itemSources };
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((u, i) => u === b[i]);
}

/**
 * Garante que cada Lista tenha, de cada node gerador ligado nela, exatamente a
 * pilha atual dele (menos o que o operador tirou da lista à mão). Origem sem
 * pilha conhecida (ainda não gerou / não hidratou) não é mexida.
 * Devolve o MESMO array quando nada muda.
 */
export function syncGeneratedListItems<N extends NodeLike>(
  nodes: N[],
  edges: EdgeLike[],
  stacks: GeneratedStacks
): { nodes: N[]; changed: boolean } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const sourcesByList = new Map<string, string[]>();
  for (const e of edges) {
    if (byId.get(e.target)?.type !== "listaImagens") continue;
    if (!isGeneratorNodeType(byId.get(e.source)?.type)) continue;
    if (!stacks.get(e.source)?.length) continue;
    const list = sourcesByList.get(e.target) ?? [];
    if (!list.includes(e.source)) list.push(e.source);
    sourcesByList.set(e.target, list);
  }
  if (sourcesByList.size === 0) return { nodes, changed: false };

  let changed = false;
  const out = nodes.map((n) => {
    const sources = sourcesByList.get(n.id);
    if (!sources) return n;
    let data = n.data as ListaImagensData;
    const removed = new Set(data.removedItems ?? []);
    for (const src of sources) {
      const wanted = (stacks.get(src) ?? []).filter((u) => !removed.has(u));
      const current = (data.items ?? []).filter((u) => data.itemSources?.[u] === src);
      if (sameList(current, wanted)) continue;
      data = replaceSourceItems(data, src, wanted);
    }
    if (data === n.data) return n;
    changed = true;
    return { ...n, data };
  });
  return changed ? { nodes: out, changed } : { nodes, changed: false };
}
