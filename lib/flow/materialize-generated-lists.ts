import { createAdminClient } from "@/lib/supabase/admin";
import {
  isGeneratorNodeType,
  syncGeneratedListItems,
  type GeneratedStacks,
} from "@/lib/flow/list-generated-items";
import type { FlowGraph } from "@/lib/flow/types";

/**
 * Preenche as Listas do grafo com a pilha REAL (art_version) de cada node
 * gerador ligado nelas. O grafo salvo pode estar com a Lista vazia/velha quando
 * a arte terminou sem o canvas aberto — sem isto o fan-out (ex.: feed → stories)
 * rodava sem os itens. Não persiste: o canvas reconcilia sozinho ao abrir.
 */
export async function withGeneratedListItems(
  graph: FlowGraph,
  fallbackDemandId: string
): Promise<FlowGraph> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const generators = new Map<string, { demandId: string; artIndex: number; format: "feed" | "story" }>();
  for (const e of graph.edges) {
    if (byId.get(e.target)?.type !== "listaImagens") continue;
    const src = byId.get(e.source);
    if (!src || !isGeneratorNodeType(src.type) || generators.has(src.id)) continue;
    const data = src.data as { demandId?: string; artIndex?: number; format?: string };
    if (typeof data.artIndex !== "number") continue;
    generators.set(src.id, {
      demandId: data.demandId || fallbackDemandId,
      artIndex: data.artIndex,
      format: data.format === "story" ? "story" : "feed",
    });
  }
  if (generators.size === 0) return graph;

  const supabase = createAdminClient();
  const demandIds = Array.from(new Set(Array.from(generators.values(), (g) => g.demandId)));
  const { data: jobs } = await supabase
    .from("art_generation_job")
    .select("id, demand_id, art_index, created_at")
    .in("demand_id", demandIds)
    .order("created_at", { ascending: false });
  if (!jobs?.length) return graph;

  // Job mais recente por demanda + art_index (mesma regra do canvas).
  const jobByKey = new Map<string, string>();
  for (const j of jobs) {
    const key = `${j.demand_id}:${j.art_index}`;
    if (!jobByKey.has(key)) jobByKey.set(key, j.id);
  }

  const { data: versions } = await supabase
    .from("art_version")
    .select("job_id, result_url, format, version_number")
    .in("job_id", Array.from(jobByKey.values()))
    .order("version_number", { ascending: true });

  const stacks: GeneratedStacks = new Map();
  for (const [nodeId, g] of generators) {
    const jobId = jobByKey.get(`${g.demandId}:${g.artIndex}`);
    if (!jobId) continue;
    const urls = (versions ?? [])
      .filter((v) => v.job_id === jobId && v.format === g.format && v.result_url)
      .map((v) => v.result_url as string);
    if (urls.length > 0) stacks.set(nodeId, urls);
  }

  const { nodes, changed } = syncGeneratedListItems(graph.nodes, graph.edges, stacks);
  return changed ? { ...graph, nodes } : graph;
}
