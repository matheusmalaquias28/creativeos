"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getDemandById } from "@/services/demands";
import { getOrCreateClientFlowGraph } from "@/services/flow";

export type StartSpaceState = { error?: string; success?: boolean };

/**
 * Inicia o Space de uma demanda mesmo sem material do cliente (sem logo/refs).
 * Cria o grafo da demanda — a partir daí a seção do Space mostra o canvas, e o
 * operador conecta/sobe o que tiver. A geração no Space não exige logo: só usa
 * o que estiver conectado no canvas.
 */
export async function startSpaceWithoutMaterialAction(
  demandId: string
): Promise<StartSpaceState> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada. Entre novamente." };

  const demand = await getDemandById(demandId);
  if (!demand) return { error: "Demanda não encontrada." };

  const numArtes =
    demand.briefing?.quantidadeArtes ??
    (demand.artes?.length > 0 ? demand.artes.length : 1);

  try {
    await getOrCreateClientFlowGraph(demand, numArtes);
  } catch (err) {
    return { error: (err as Error)?.message ?? "Não foi possível criar o Space." };
  }

  revalidatePath(`/demands/${demandId}`);
  return { success: true };
}
