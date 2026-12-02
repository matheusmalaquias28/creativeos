import { NextResponse, after } from "next/server";
import { runWorker } from "@/lib/ai/imagegen/worker";
import { queueSpaceRun } from "@/lib/flow/queue-space-run";

// Cobre o worker de geração (rodado via after() abaixo) — cada job tem seu próprio
// timeout de 2min (IMAGE_JOB_TIMEOUT_MS em lib/ai/imagegen/worker.ts), mas isso só
// funciona se a função em si não for encerrada antes disso.
export const maxDuration = 300;

type Params = { params: Promise<{ id: string }> };

export async function POST(_req: Request, { params }: Params) {
  const { id: demandId } = await params;

  const result = await queueSpaceRun(demandId);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  // Só as artes feed rodam no "Executar" geral. Stories é disparado manualmente
  // no próprio node (run-node) — ver extractFlowJobParams(includeStory).
  after(() =>
    runWorker(demandId).catch((err: unknown) => {
      console.error("[flow/run] worker error:", err instanceof Error ? err.message : err);
    })
  );

  return NextResponse.json({ ok: true, jobsCreated: result.jobsCreated });
}
