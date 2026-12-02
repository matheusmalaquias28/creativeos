import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { authorizeAgentRequest } from "@/lib/demands/creative-agent-auth";
import { loadReviewArts } from "@/lib/demands/auto-generation";

/**
 * Status de uma arte para o agente (GET ?artIndex=N, além de demandId/
 * deliveryId/token): usado quando a refação passou de 4 min e o /redo
 * respondeu 202.
 */
export async function GET(request: Request) {
  const auth = await authorizeAgentRequest(request);
  if (!auth.ok) return auth.response;
  const { demand } = auth.value;

  const artIndex = Number(new URL(request.url).searchParams.get("artIndex"));
  if (!Number.isInteger(artIndex) || artIndex < 0) {
    return NextResponse.json({ proceed: false, error: "artIndex inválido" }, { status: 400 });
  }

  const { data: job } = await createAdminClient()
    .from("art_generation_job")
    .select("status, error")
    .eq("demand_id", demand.id)
    .eq("art_index", artIndex)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!job) return NextResponse.json({ proceed: false, error: "Arte não encontrada" }, { status: 404 });

  if (job.status === "queued" || job.status === "processing") {
    return NextResponse.json({ proceed: true, status: "processing", artIndex });
  }
  if (job.status !== "succeeded") {
    return NextResponse.json({ proceed: true, status: "failed", artIndex, error: job.error ?? "A geração falhou" });
  }

  const art = (await loadReviewArts(demand.id, demand.art_auto_generation_redos)).find((a) => a.artIndex === artIndex);
  return NextResponse.json({ proceed: true, status: "succeeded", art });
}
