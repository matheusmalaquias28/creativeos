import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  resolveDemandClient,
  backfillClientExternalId,
} from "@/lib/demands/match-client";
import { parseMakeDemandPayload } from "@/lib/demands/parse-make-payload";
import {
  collectDemandDriveUrls,
  isMateriaisEditadosMissing,
  resolveDemandDriveFolder,
} from "@/lib/export/drive-folder";
import { DEMAND_INITIAL_STATUS, isDoneStatus } from "@/types/demand";
import { isCarouselDemand } from "@/lib/carousel-studio/demand";
import { autoRouteCarouselDemand } from "@/lib/carousel-studio/auto-trigger";
import { ensureDemandPieces, notifyBrainPieces, pieceIndexesOf } from "@/lib/pieces/pieces";
import { isVideoDemandPayload } from "@/lib/video-demands/parse-payload";
import { ingestVideoDemand } from "@/lib/video-demands/ingest";
import {
  applyWarStatusEvent,
  resolveIncomingWarStatus,
  isWarDemandRemovalEvent,
  parseWarDemandEvent,
  parseWarEventDueDate,
} from "@/lib/demands/war-status-event";
import {
  linkOrphanWarComments,
  parseWarComment,
  saveWarComment,
} from "@/lib/demands/war-comment";
import type { Database } from "@/types/database";

type CreativeDemandInsert =
  Database["public"]["Tables"]["creative_demands"]["Insert"];

// Ingestão de referências pode subir várias imagens — folga no tempo de execução.
export const maxDuration = 300;

/**
 * Aceita o secret tanto do Make (`MAKE_WEBHOOK_SECRET`) quanto do WAR direto
 * (`DEMANDAS_WEBHOOK_SECRET`, o mesmo par usado no callback de status), para
 * suportar a transição Make → comunicação direta sem downtime. Reconhece os
 * headers `x-webhook-secret`, `x-api-key` e `Authorization: Bearer <secret>`.
 * Se nenhum secret estiver configurado no ambiente, libera (dev).
 */
function verifyWebhookSecret(request: Request): boolean {
  const secrets = [
    process.env.MAKE_WEBHOOK_SECRET,
    process.env.DEMANDAS_WEBHOOK_SECRET,
  ].filter((s): s is string => Boolean(s));
  if (secrets.length === 0) return true;

  const provided = [
    request.headers.get("x-webhook-secret"),
    request.headers.get("x-api-key"),
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, ""),
  ].filter((v): v is string => Boolean(v));

  return provided.some((value) => secrets.includes(value));
}

/**
 * O CreativeOS adota o vocabulário de status do WAR, então preservamos o status
 * recebido como veio (inclusive status "custom"). Só caímos no status inicial
 * padrão quando o WAR não envia nada.
 */
function normalizeStatus(status: string | null | undefined): string {
  const trimmed = status?.trim();
  return trimmed || DEMAND_INITIAL_STATUS;
}

function parseDueDate(value: string | null): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/** Deriva um nome de arquivo legível a partir da URL da imagem. */
function fileNameFromUrl(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const last = decodeURIComponent(pathname.split("/").filter(Boolean).pop() ?? "");
    return last || "referencia";
  } catch {
    return "referencia";
  }
}

/**
 * Persiste as imagens de referência recebidas no webhook (URLs já hospedadas no
 * Storage) na tabela `demand_reference_image`, de onde alimentam tanto o painel
 * "Referências desta demanda" quanto a geração do Magnific Space
 * (`fetchDemandReferenceUrls`). Dedupe por `storage_url` para não duplicar a cada
 * re-sync do Make sobre a mesma demanda (upsert por external_id).
 */
async function ingestReferenceImages(
  supabase: ReturnType<typeof createAdminClient>,
  demandId: string,
  images: { url: string; arteIndex: number | null }[]
): Promise<void> {
  if (images.length === 0) return;

  const { data: existing } = await supabase
    .from("demand_reference_image")
    .select("storage_url, position")
    .eq("demand_id", demandId);

  const seen = new Set((existing ?? []).map((r) => r.storage_url));
  const positionBase =
    (existing ?? []).reduce((max, r) => Math.max(max, r.position ?? 0), -1) + 1;

  const inserts = images
    .filter(({ url }) => !seen.has(url))
    .map(({ url, arteIndex }, idx) => ({
      demand_id: demandId,
      // Referência que veio dentro de uma arte só entra no node dessa arte.
      arte_index: arteIndex,
      storage_path: url,
      storage_url: url,
      file_name: fileNameFromUrl(url),
      role: "use como referência visual",
      position: positionBase + idx,
    }));

  if (inserts.length === 0) return;

  const { error } = await supabase.from("demand_reference_image").insert(inserts);
  if (error) {
    console.error("[webhook/make/demands] ingest de referências falhou:", error.message);
  }
}

export async function POST(request: Request) {
  if (!verifyWebhookSecret(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Eventos do WAR que não são criação (comentário `demanda.nota`, status
  // `demanda.status`, …) chegam neste mesmo endpoint só com id/cliente/nota:
  // no máximo atualizam o status e param aqui — nunca viram upsert de demanda
  // (apagaria título, artes/copy e callback). Vale para arte e vídeo.
  const warEvent = parseWarDemandEvent(body);
  if (warEvent) {
    const admin = createAdminClient();

    // Comentário (`demanda.nota`): guarda na demanda. Falha aqui não derruba o
    // evento — o status/data (se vierem) ainda são aplicados.
    let comment: { saved: boolean; linked: boolean } | null = null;
    const parsedComment = parseWarComment(body);
    if (parsedComment) {
      try {
        const saved = await saveWarComment(admin, parsedComment);
        comment = { saved: true, linked: Boolean(saved.demandId || saved.videoDemandId) };
      } catch (err) {
        console.error("[webhook/make/demands] comentário", err);
        comment = { saved: false, linked: false };
      }
    }

    const dueDate = parseWarEventDueDate(body);
    const eventStatus = isWarDemandRemovalEvent(warEvent.event)
      ? "Cancelada"
      : warEvent.status;
    if (!eventStatus && dueDate === undefined) {
      return NextResponse.json({
        ok: true,
        kind: comment ? "comment" : "event",
        event: warEvent.event,
        externalId: warEvent.externalId,
        comment,
        message: "Evento sem status: conteúdo da demanda preservado",
      });
    }
    try {
      const applied = await applyWarStatusEvent(admin, {
        externalId: warEvent.externalId,
        status: eventStatus,
        dueDate,
      });
      if (!applied) {
        return NextResponse.json(
          { ok: false, kind: "status", error: "Demanda não encontrada", externalId: warEvent.externalId, comment },
          { status: 404 }
        );
      }
      return NextResponse.json({
        ok: true,
        kind: "status",
        event: warEvent.event,
        demandId: applied.id,
        status: eventStatus,
        ...(dueDate !== undefined ? { dueDate } : {}),
        comment,
      });
    } catch (err) {
      console.error("[webhook/make/demands] status", err);
      return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
    }
  }

  // Demandas de vídeo (tipo: "video") são separadas das de arte: vão para
  // `video_demands` e não entram no pipeline de artes/Magnific. Rede de
  // segurança caso o WAR continue apontando para este endpoint em vez de
  // /api/webhooks/make/videos.
  if (isVideoDemandPayload(body)) {
    const result = await ingestVideoDemand(createAdminClient(), body);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({
      ok: true,
      kind: "video",
      demandId: result.demandId,
      externalId: result.externalId,
      clientNotFound: result.clientNotFound,
      message: "Demanda de vídeo roteada para a aba Vídeos",
    });
  }

  const parsed = parseMakeDemandPayload(body);
  if (!parsed) {
    return NextResponse.json(
      { error: "Payload inválido: id e clientName são obrigatórios" },
      { status: 400 }
    );
  }

  // Vincula preferindo o ID fixo do WAR (não muda entre demandas); nome é fallback.
  const matchedClient = await resolveDemandClient({
    externalClientId: parsed.externalClientId,
    clientName: parsed.clientName,
  });
  const clientNotFound = !matchedClient;

  const supabase = createAdminClient();

  // Quando o vínculo veio pelo nome (fuzzy), grava o ID do WAR no cliente para
  // que as próximas demandas casem direto pelo ID.
  if (matchedClient && !matchedClient.matchedByExternalId && parsed.externalClientId) {
    await backfillClientExternalId(supabase, matchedClient.id, parsed.externalClientId);
  }
  const driveFolder = resolveDemandDriveFolder(
    collectDemandDriveUrls({
      briefing: parsed.briefing,
      artes: parsed.artes,
    })
  );

  if (isMateriaisEditadosMissing(parsed.briefing)) {
    console.warn(
      `[webhook/make/demands] demanda ${parsed.externalId} (${parsed.clientName}) sem link de Materiais Editados`
    );
  }

  const dueDate = parseDueDate(parsed.dueDate);

  // Reenvio de uma demanda que está num status interno do Storm ("Revisar
  // Artes da IA"): se o status do WAR não mudou, o interno fica.
  const incomingStatus = normalizeStatus(parsed.status);
  const { data: existing } = await supabase
    .from("creative_demands")
    .select("status, war_status")
    .eq("external_id", parsed.externalId)
    .maybeSingle();
  const resolved = existing
    ? resolveIncomingWarStatus({
        currentStatus: existing.status,
        currentWarStatus: existing.war_status,
        incoming: incomingStatus,
      })
    : { keep: false as const };
  const status = resolved.keep ? (existing?.status ?? incomingStatus) : incomingStatus;
  const warStatus = resolved.keep ? resolved.warStatus : null;
  const row: CreativeDemandInsert = {
    external_id: parsed.externalId,
    client_id: matchedClient?.id ?? null,
    client_name_external: parsed.clientName,
    client_not_found: clientNotFound,
    tipo: parsed.tipo || null,
    squad: parsed.squad || null,
    gestor: parsed.gestor || null,
    webdesigner: parsed.webdesigner || null,
    solicitante: parsed.solicitante || null,
    briefing: parsed.briefing,
    artes: parsed.artes,
    status,
    war_status: warStatus,
    // Já chega concluída: sai do kanban (mesmo efeito de concluir por aqui).
    ...(isDoneStatus(status) ? { is_archived: true } : {}),
    // Data vazia no reenvio do WAR não apaga a data definida no CreativeOS:
    // só gravamos quando ele manda uma data de fato (no insert, ausente = null).
    ...(dueDate ? { due_date: dueDate } : {}),
    external_created_at: parseDueDate(parsed.externalCreatedAt),
    raw_payload: body as CreativeDemandInsert["raw_payload"],
    drive_folder_url: driveFolder.url,
    drive_folder_id: driveFolder.id,
  };

  const { data, error } = await supabase
    .from("creative_demands")
    .upsert(row, { onConflict: "external_id" })
    .select("id, client_id, client_not_found, external_id")
    .single();

  if (error) {
    console.error("[webhook/make/demands]", error.message);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Persiste as imagens de referência da demanda assim que ela chega.
  await ingestReferenceImages(supabase, data.id, parsed.referenceImages);
  await linkOrphanWarComments(supabase, { kind: "arte", id: data.id, externalId: data.external_id });

  // Código de cada peça (padrão de nomes da Scale) e aviso ao Scale Brain das
  // peças que nasceram agora. Falha aqui nunca derruba o recebimento da demanda.
  try {
    const pieceDemand = {
      id: data.id,
      external_id: data.external_id,
      tipo: row.tipo,
      briefing: row.briefing,
      artes: row.artes,
      raw_payload: body,
      external_created_at: row.external_created_at ?? null,
      created_at: new Date().toISOString(),
    };
    const { codes, born } = await ensureDemandPieces(supabase, data.id, pieceIndexesOf(pieceDemand));
    if (born.length) {
      await notifyBrainPieces(
        pieceDemand,
        born.map((index) => ({ pieceCode: codes.get(index)! })),
        "pedido"
      );
    }
  } catch (error) {
    console.warn("[webhook/make/demands] código das peças:", error instanceof Error ? error.message : error);
  }

  // Nota: o Space agora é criado sob demanda ao abrir a página (sem custo) e a
  // geração de imagens é manual (botão Executar no canvas) — o webhook não
  // dispara mais geração automática.
  //
  // Exceção: demandas de CARROSSEL vão direto para o Carrossel Studio, que
  // gera sozinho na primeira chegada (se a demanda já tem cliente vinculado).
  if (isCarouselDemand({ tipo: parsed.tipo, briefing: parsed.briefing, raw_payload: body })) {
    await autoRouteCarouselDemand(data.id);
  }

  return NextResponse.json({
    ok: true,
    demandId: data.id,
    externalId: data.external_id,
    clientId: data.client_id,
    clientNotFound: data.client_not_found,
    message: data.client_not_found
      ? "Demanda salva com flag: Cliente não encontrado no CreativeOS"
      : "Demanda vinculada ao cliente",
  });
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    endpoint: "/api/webhooks/make/demands",
    method: "POST",
  });
}
