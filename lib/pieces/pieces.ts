import type { createAdminClient } from "@/lib/supabase/admin";
import { isCarouselDemand } from "@/lib/carousel-studio/demand";
import { externalClientIdFromPayload } from "@/lib/demands/parse-make-payload";
import { clientCodeFromPayload } from "./naming";
import { pieceEvent, sendToBrain, type PieceStatus } from "./brain";

type Admin = ReturnType<typeof createAdminClient>;

export type PieceDemand = {
  id: string;
  external_id?: string | null;
  tipo?: string | null;
  briefing?: unknown;
  artes?: unknown;
  raw_payload?: unknown;
  external_created_at?: string | null;
  created_at?: string | null;
};

export function demandIsCarousel(demand: PieceDemand): boolean {
  return isCarouselDemand({
    tipo: demand.tipo,
    briefing: (demand.briefing ?? null) as { tipo?: string | null; titulo?: string | null } | null,
    raw_payload: demand.raw_payload,
  });
}

/** Peças de uma demanda que acabou de chegar: carrossel = 1; senão uma por arte do briefing */
export function pieceIndexesOf(demand: PieceDemand): number[] {
  if (demandIsCarousel(demand)) return [1];
  const count = Array.isArray(demand.artes) ? demand.artes.length : 0;
  return Array.from({ length: Math.max(1, count) }, (_, i) => i + 1);
}

function tableMissing(error: { code?: string; message?: string }) {
  return error.code === "42P01" || error.code === "PGRST205" || /creative_demand_pieces/.test(error.message ?? "");
}

/**
 * Garante o código de cada peça pedida (o banco cria S00001, S00002...).
 * Devolve os códigos por peça e quais nasceram agora. Sem a tabela nova
 * (migration não aplicada), devolve vazio e a entrega segue com o nome antigo.
 */
export async function ensureDemandPieces(
  admin: Admin,
  demandId: string,
  pieceIndexes: number[]
): Promise<{ codes: Map<number, string>; born: number[] }> {
  const codes = new Map<number, string>();
  const wanted = [...new Set(pieceIndexes)].filter((n) => n >= 1);
  if (!wanted.length) return { codes, born: [] };

  const { data: existing, error } = await admin
    .from("creative_demand_pieces")
    .select("piece_index, codigo")
    .eq("demand_id", demandId);
  if (error) {
    if (tableMissing(error)) {
      console.warn("[pieces] aplique a migration creative_demand_pieces para gerar o código das peças");
      return { codes, born: [] };
    }
    throw new Error(error.message);
  }
  for (const row of existing ?? []) codes.set(row.piece_index, row.codigo);

  const missing = wanted.filter((n) => !codes.has(n));
  if (!missing.length) return { codes, born: [] };

  // ignoreDuplicates: dois envios ao mesmo tempo não trocam o código já criado
  const { error: insertError } = await admin
    .from("creative_demand_pieces")
    .upsert(
      missing.map((piece_index) => ({ demand_id: demandId, piece_index })),
      { onConflict: "demand_id,piece_index", ignoreDuplicates: true }
    );
  if (insertError) throw new Error(insertError.message);

  const { data: after, error: afterError } = await admin
    .from("creative_demand_pieces")
    .select("piece_index, codigo, created_at")
    .eq("demand_id", demandId)
    .in("piece_index", missing);
  if (afterError) throw new Error(afterError.message);
  for (const row of after ?? []) codes.set(row.piece_index, row.codigo);
  return { codes, born: (after ?? []).map((row) => row.piece_index) };
}

/** Avisa o Brain sobre as peças de uma demanda. Nunca lança. */
export async function notifyBrainPieces(
  demand: PieceDemand,
  pieces: { pieceCode: string; formats?: string[]; cards?: number }[],
  status: PieceStatus,
  at = new Date().toISOString()
): Promise<void> {
  try {
    const briefing = (demand.briefing ?? {}) as { titulo?: string | null };
    const title = typeof briefing.titulo === "string" && briefing.titulo.trim() ? briefing.titulo.trim() : null;
    await sendToBrain(
      pieces.map((piece) =>
        pieceEvent({
          ...piece,
          status,
          at,
          warClientId: externalClientIdFromPayload(demand.raw_payload),
          clientCode: clientCodeFromPayload(demand.raw_payload),
          demandWarId: demand.external_id ?? null,
          title,
          requestedAt: demand.external_created_at ?? demand.created_at ?? null,
        })
      )
    );
  } catch (error) {
    console.warn("[scale-brain] aviso das peças falhou:", error instanceof Error ? error.message : error);
  }
}
