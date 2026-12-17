"use server";

import { revalidatePath } from "next/cache";
import pLimit from "p-limit";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildExportFilename,
  demandExportTitle,
  type ExportFormat,
} from "@/lib/export/filename";
import {
  collectDemandDriveUrls,
  resolveDemandDriveFolder,
} from "@/lib/export/drive-folder";
import {
  findOrCreateFolder,
  getGoogleDriveAuth,
  uploadOrReplaceFile,
} from "@/lib/google/drive";
import { parseArtes } from "@/services/demands";
import sharp from "sharp";
import { clientCodeFromPayload, formatFromSize, pieceFilename, pieceSlot } from "@/lib/pieces/naming";
import { demandIsCarousel, ensureDemandPieces, notifyBrainPieces } from "@/lib/pieces/pieces";
import type { DemandExportFile, DemandExportReport } from "@/types/demand-export";
import type { DemandArte } from "@/types/demand";

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const BUCKET = "demand-exports";

export type DemandExportActionState = {
  error?: string;
  success?: boolean;
  file?: DemandExportFile;
  report?: DemandExportReport;
};

export type DemandExportUploadTarget = {
  signedUrl: string;
  token: string;
  storagePath: string;
  filename: string;
  publicUrl: string;
};

export type DemandExportUploadTargetState = {
  error?: string;
  target?: DemandExportUploadTarget;
};

function isExportFormat(value: unknown): value is ExportFormat {
  return value === "feed" || value === "story";
}

async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Não autenticado" as const, supabase };
  return { user, supabase };
}

/**
 * Resolve o nome de arquivo determinístico de um slot de entrega (título +
 * cliente + formato + índice) a partir da demanda. Compartilhado entre a criação
 * da URL assinada e o registro do metadado para que os dois cheguem exatamente ao
 * mesmo `storage_path` — o cliente nunca escolhe o caminho.
 */
async function resolveExportFilename(params: {
  demandId: string;
  artIndex: number;
  format: ExportFormat;
  fileName?: string;
  mimeType?: string;
}): Promise<{ filename: string; storagePath: string } | { error: string }> {
  const admin = createAdminClient();
  const { data: demand, error } = await admin
    .from("creative_demands")
    .select("id, tipo, briefing, client_name_external, clients(name, slug)")
    .eq("id", params.demandId)
    .maybeSingle();

  if (error) return { error: error.message };
  if (!demand) return { error: "Demanda não encontrada" };

  const briefing = (demand.briefing ?? {}) as { titulo?: string };
  const clients = demand.clients as
    | { name?: string; slug?: string }
    | { name?: string; slug?: string }[]
    | null;
  const client = Array.isArray(clients) ? clients[0] : clients;
  const filename = buildExportFilename({
    demandTitle: demandExportTitle({
      briefingTitle: briefing.titulo,
      tipo: demand.tipo,
    }),
    clientName: client?.name || demand.client_name_external,
    clientSlug: client?.slug,
    format: params.format,
    index: params.artIndex,
    fileName: params.fileName,
    mimeType: params.mimeType,
  });

  return { filename, storagePath: `${params.demandId}/${filename}` };
}

/**
 * Emite uma URL assinada para o navegador subir a arte DIRETO no Supabase Storage,
 * sem passar os bytes pela Server Action. Isso contorna o limite de corpo de
 * requisição do Vercel (~4.5MB), que silenciosamente descartava as artes maiores —
 * tipicamente os stories 9:16, que costumam pesar mais que o feed. Depois do upload
 * o cliente chama `recordDemandExportFileAction` para gravar o metadado.
 */
export async function createDemandExportUploadTargetAction(params: {
  demandId: string;
  artIndex: number;
  format: string;
  fileName: string;
  mimeType: string;
}): Promise<DemandExportUploadTargetState> {
  const auth = await requireUser();
  if ("error" in auth && !("user" in auth)) return { error: auth.error };

  if (!isExportFormat(params.format)) return { error: "Slot inválido" };
  if (!Number.isInteger(params.artIndex) || params.artIndex < 1) {
    return { error: "Slot inválido" };
  }
  if (!ALLOWED_TYPES.includes(params.mimeType)) {
    return { error: `Formato não suportado: ${params.fileName}` };
  }

  const resolved = await resolveExportFilename({
    demandId: params.demandId,
    artIndex: params.artIndex,
    format: params.format,
    fileName: params.fileName,
    mimeType: params.mimeType,
  });
  if ("error" in resolved) return { error: resolved.error };

  const admin = createAdminClient();
  const { data, error } = await admin.storage
    .from(BUCKET)
    .createSignedUploadUrl(resolved.storagePath, { upsert: true });

  if (error || !data) {
    return { error: error?.message ?? "Não foi possível preparar o upload" };
  }

  const { data: publicUrl } = admin.storage
    .from(BUCKET)
    .getPublicUrl(resolved.storagePath);

  return {
    target: {
      signedUrl: data.signedUrl,
      token: data.token,
      storagePath: resolved.storagePath,
      filename: resolved.filename,
      publicUrl: publicUrl.publicUrl,
    },
  };
}

/**
 * Registra o metadado de uma arte já enviada ao Storage (via URL assinada). O
 * corpo é pequeno (só metadado), então não esbarra no limite de corpo do Vercel.
 * Recalcula o `storage_path` no servidor em vez de confiar no que o cliente manda.
 */
export async function recordDemandExportFileAction(params: {
  demandId: string;
  artIndex: number;
  format: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
}): Promise<DemandExportActionState> {
  const auth = await requireUser();
  if ("error" in auth && !("user" in auth)) return { error: auth.error };

  if (!isExportFormat(params.format)) return { error: "Slot inválido" };
  if (!Number.isInteger(params.artIndex) || params.artIndex < 1) {
    return { error: "Slot inválido" };
  }
  if (params.fileSize > MAX_FILE_SIZE) {
    return { error: `${params.fileName} passa de 10MB` };
  }

  const resolved = await resolveExportFilename({
    demandId: params.demandId,
    artIndex: params.artIndex,
    format: params.format,
    fileName: params.fileName,
    mimeType: params.mimeType,
  });
  if ("error" in resolved) return { error: resolved.error };

  const admin = createAdminClient();
  const { data: existing } = await admin
    .from("demand_export_files")
    .select("id, storage_path")
    .eq("demand_id", params.demandId)
    .eq("art_index", params.artIndex)
    .eq("format", params.format)
    .maybeSingle();

  if (existing?.storage_path && existing.storage_path !== resolved.storagePath) {
    await admin.storage.from(BUCKET).remove([existing.storage_path]);
  }

  const { data: publicUrl } = admin.storage
    .from(BUCKET)
    .getPublicUrl(resolved.storagePath);

  const row = {
    demand_id: params.demandId,
    art_index: params.artIndex,
    format: params.format,
    filename: resolved.filename,
    storage_path: resolved.storagePath,
    public_url: publicUrl.publicUrl,
    mime_type: params.mimeType,
    file_size: params.fileSize,
    drive_file_id: null,
    updated_at: new Date().toISOString(),
  };

  const { data: saved, error: saveError } = await admin
    .from("demand_export_files")
    .upsert(row, { onConflict: "demand_id,art_index,format" })
    .select("*")
    .single();

  if (saveError) return { error: saveError.message };

  await admin
    .from("creative_demands")
    .update({
      export_status: "pending",
      export_error: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.demandId);

  revalidatePath(`/demands/${params.demandId}`);
  return { success: true, file: saved as DemandExportFile };
}

export async function deleteDemandExportFileAction(
  demandId: string,
  fileId: string
): Promise<DemandExportActionState> {
  const auth = await requireUser();
  if ("error" in auth && !("user" in auth)) return { error: auth.error };

  const admin = createAdminClient();
  const { data: existing } = await admin
    .from("demand_export_files")
    .select("id, storage_path")
    .eq("id", fileId)
    .eq("demand_id", demandId)
    .maybeSingle();

  if (!existing) return { error: "Arquivo não encontrado" };

  await admin.storage.from(BUCKET).remove([existing.storage_path]);
  const { error } = await admin.from("demand_export_files").delete().eq("id", fileId);
  if (error) return { error: error.message };

  revalidatePath(`/demands/${demandId}`);
  return { success: true };
}

export async function deliverDemandExportAction(
  demandId: string,
  overrideFolderUrl?: string,
  /** Entrega só os arquivos deste formato (ex.: só os stories, vindos do Space). */
  opts?: { format?: ExportFormat }
): Promise<DemandExportActionState> {
  const auth = await requireUser();
  if ("error" in auth && !("user" in auth)) return { error: auth.error };

  const admin = createAdminClient();
  const { data: demand, error: demandError } = await admin
    .from("creative_demands")
    .select(
      "id, external_id, tipo, briefing, artes, raw_payload, external_created_at, created_at, drive_folder_id, drive_folder_url, client_name_external, clients(name, slug)"
    )
    .eq("id", demandId)
    .maybeSingle();

  if (demandError) return { error: demandError.message };
  if (!demand) return { error: "Demanda não encontrada" };

  let filesQuery = admin
    .from("demand_export_files")
    .select("*")
    .eq("demand_id", demandId)
    .order("art_index", { ascending: true });
  if (opts?.format) filesQuery = filesQuery.eq("format", opts.format);
  const { data: files, error: filesError } = await filesQuery;

  if (filesError) return { error: filesError.message };
  if (!files?.length) {
    return { error: "Envie ao menos uma arte antes de entregar." };
  }

  const artes = parseArtes(demand.artes);
  const briefing = (demand.briefing ?? {}) as {
    driveMateriais?: string;
    materiaisEditados?: string;
  };
  const folder = resolveDemandDriveFolder(
    collectDemandDriveUrls({
      storedUrl: overrideFolderUrl || demand.drive_folder_url,
      briefing,
      artes,
    })
  );
  const folderId = demand.drive_folder_id || folder.id;

  await admin
    .from("creative_demands")
    .update({
      export_status: "running",
      export_error: null,
      drive_folder_url: folder.url ?? demand.drive_folder_url,
      drive_folder_id: folderId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", demandId);

  const driveAuth = await getGoogleDriveAuth();
  if (!driveAuth.canUpload) {
    await admin
      .from("creative_demands")
      .update({
        export_status: "done",
        exported_at: new Date().toISOString(),
        export_error: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", demandId);

    revalidatePath(`/demands/${demandId}`);
    return {
      success: true,
      report: {
        uploaded: files.length,
        sent: 0,
        failed: [],
        driveSkipped:
          "Arquivos salvos no CreativeOS. Conecte sua conta Google no botão Entregar demanda para enviar ao Drive.",
      },
    };
  }

  if (!folderId) {
    const message =
      "Pasta do Drive não encontrada nesta demanda. Confira o link de Drive no briefing.";
    await admin
      .from("creative_demands")
      .update({
        export_status: "error",
        export_error: message,
        updated_at: new Date().toISOString(),
      })
      .eq("id", demandId);
    return { error: message };
  }

  let storiesFolderId = folderId;
  try {
    storiesFolderId = await findOrCreateFolder(folderId, "Stories");
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Falha ao criar a pasta Stories no Drive";
    await admin
      .from("creative_demands")
      .update({
        export_status: "error",
        export_error: message,
        updated_at: new Date().toISOString(),
      })
      .eq("id", demandId);
    return { error: message };
  }

  const limit = pLimit(3);
  const failed: DemandExportReport["failed"] = [];
  // Arquivos que já têm drive_file_id já foram entregues (e já tiveram a
  // cópia no Storage apagada abaixo) — reenviar de novo baixaria um arquivo
  // que não existe mais. Só o que ainda não foi entregue precisa do ciclo
  // download → upload no Drive → apagar do Storage.
  const alreadyDelivered = files.filter((file) => file.drive_file_id);
  const pending = files.filter((file) => !file.drive_file_id);
  let sent = alreadyDelivered.length;

  // Padrão de nomes da Scale: no Drive cada arquivo vai como
  // C0412_S00873_4x5.png (carrossel: ..._c02.png). Sem os códigos, nome antigo.
  const isCarousel = demandIsCarousel(demand);
  const clientCode = clientCodeFromPayload(demand.raw_payload);
  let pieceCodes = new Map<number, string>();
  try {
    pieceCodes = (
      await ensureDemandPieces(
        admin,
        demandId,
        pending.map((file) => pieceSlot(isCarousel, file.art_index).pieceIndex)
      )
    ).codes;
  } catch (error) {
    console.warn("[demand-export] código das peças:", error instanceof Error ? error.message : error);
  }
  const deliveredPieces = new Map<string, { formats: Set<string>; cards: number }>();

  await Promise.all(
    pending.map((file) =>
      limit(async () => {
        try {
          const { data, error } = await admin.storage.from(BUCKET).download(file.storage_path);
          if (error || !data) {
            throw new Error(error?.message ?? "Não foi possível ler o arquivo");
          }
          const bytes = Buffer.from(await data.arrayBuffer());
          const parentId = file.format === "story" ? storiesFolderId : folderId;
          const { pieceIndex, card } = pieceSlot(isCarousel, file.art_index);
          const pieceCode = pieceCodes.get(pieceIndex) ?? null;
          const size = await sharp(bytes)
            .metadata()
            .catch(() => ({ width: undefined, height: undefined }));
          const format = formatFromSize(size.width, size.height, file.format);
          const driveName = pieceFilename({ clientCode, pieceCode, format, card, fallback: file.filename });
          const driveFileId = await uploadOrReplaceFile({
            folderId: parentId,
            name: driveName,
            bytes,
            mimeType: file.mime_type || "image/png",
          });
          await admin
            .from("demand_export_files")
            .update({
              drive_file_id: driveFileId,
              updated_at: new Date().toISOString(),
            })
            .eq("id", file.id);
          // A arte já está no Drive do cliente — não precisa mais ocupar o
          // Storage do Supabase também (era isso que estourava o limite).
          await admin.storage.from(BUCKET).remove([file.storage_path]);
          sent += 1;
          if (pieceCode) {
            const piece = deliveredPieces.get(pieceCode) ?? { formats: new Set<string>(), cards: 0 };
            piece.formats.add(format);
            if (card) piece.cards = Math.max(piece.cards, card);
            deliveredPieces.set(pieceCode, piece);
          }
        } catch (error) {
          failed.push({
            filename: file.filename,
            error: error instanceof Error ? error.message : "Falha no envio",
          });
        }
      })
    )
  );

  // Entrega parcial (só um formato): se ainda há arquivo de outro formato
  // esperando, a demanda segue pendente — não marca "entregue".
  let othersPending = false;
  if (opts?.format) {
    const { count } = await admin
      .from("demand_export_files")
      .select("id", { count: "exact", head: true })
      .eq("demand_id", demandId)
      .neq("format", opts.format)
      .is("drive_file_id", null);
    othersPending = (count ?? 0) > 0;
  }

  if (deliveredPieces.size) {
    await notifyBrainPieces(
      demand,
      [...deliveredPieces].map(([pieceCode, piece]) => ({
        pieceCode,
        formats: [...piece.formats],
        cards: piece.cards || undefined,
      })),
      "entregue"
    );
  }

  const status = failed.length > 0 ? "error" : othersPending ? "pending" : "done";
  const errorMessage =
    failed.length === 0
      ? null
      : `${failed.length} arquivo(s) falharam no Drive`;

  await admin
    .from("creative_demands")
    .update({
      export_status: status,
      export_error: errorMessage,
      exported_at: sent > 0 ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", demandId);

  revalidatePath(`/demands/${demandId}`);
  return {
    success: failed.length === 0,
    error: errorMessage ?? undefined,
    report: {
      uploaded: files.length,
      sent,
      failed,
    },
  };
}

export type DriveTargetDemand = {
  id: string;
  title: string;
  tipo: string | null;
  clientName: string;
  artes: DemandArte[];
};

export type ListDriveTargetDemandsState = {
  error?: string;
  demands?: DriveTargetDemand[];
};

/**
 * Lista demandas recentes pra escolher o destino de uma arte gerada no Space
 * (botão "Drive" no node). Busca as mais recentes e deixa o filtro por texto
 * pro cliente (poucas centenas de linhas no máximo — não precisa de busca no
 * servidor).
 */
export async function listRecentDemandsForDriveAction(
  /** Garante esta demanda na lista (a atual do Space), mesmo fora das recentes. */
  includeDemandId?: string
): Promise<ListDriveTargetDemandsState> {
  const auth = await requireUser();
  if ("error" in auth && !("user" in auth)) return { error: auth.error };

  const admin = createAdminClient();
  const columns = "id, tipo, briefing, artes, client_name_external, clients(name)";
  const { data, error } = await admin
    .from("creative_demands")
    .select(columns)
    .order("created_at", { ascending: false })
    .limit(150);

  if (error) return { error: error.message };

  const rows = data ?? [];
  if (includeDemandId && !rows.some((row) => row.id === includeDemandId)) {
    const { data: extra } = await admin
      .from("creative_demands")
      .select(columns)
      .eq("id", includeDemandId)
      .maybeSingle();
    if (extra) rows.unshift(extra);
  }

  const demands: DriveTargetDemand[] = rows.map((row) => {
    const briefing = (row.briefing ?? {}) as { titulo?: string };
    const clients = row.clients as { name?: string } | { name?: string }[] | null;
    const client = Array.isArray(clients) ? clients[0] : clients;
    return {
      id: row.id as string,
      title: demandExportTitle({ briefingTitle: briefing.titulo, tipo: row.tipo as string | null }),
      tipo: row.tipo as string | null,
      clientName: client?.name || (row.client_name_external as string) || "Cliente",
      artes: parseArtes(row.artes),
    };
  });

  return { demands };
}

/**
 * Manda uma arte já gerada no Space (URL do Storage de art-generations) pro
 * slot de entrega (feed/story de um art_index) de QUALQUER demanda escolhida
 * pelo operador — não necessariamente a demanda do fluxo onde ela foi gerada.
 * Baixa os bytes da origem e sobe direto no slot, igual a um upload manual no
 * modal "Entregar demanda"; dali em diante segue o fluxo normal de revisão e
 * envio ao Drive.
 */
export async function sendArtToDemandSlotAction(params: {
  targetDemandId: string;
  artIndex: number;
  format: string;
  sourceUrl: string;
}): Promise<DemandExportActionState> {
  const auth = await requireUser();
  if ("error" in auth && !("user" in auth)) return { error: auth.error };

  if (!isExportFormat(params.format)) return { error: "Slot inválido" };
  if (!Number.isInteger(params.artIndex) || params.artIndex < 1) {
    return { error: "Slot inválido" };
  }

  let bytes: Buffer;
  let mimeType: string;
  try {
    const res = await fetch(params.sourceUrl);
    if (!res.ok) throw new Error("Não foi possível ler a arte gerada");
    mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
    bytes = Buffer.from(await res.arrayBuffer());
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Falha ao baixar a arte" };
  }
  if (bytes.byteLength > MAX_FILE_SIZE) {
    return { error: "Arte passa de 10MB" };
  }
  if (!ALLOWED_TYPES.includes(mimeType)) mimeType = "image/png";

  const resolved = await resolveExportFilename({
    demandId: params.targetDemandId,
    artIndex: params.artIndex,
    format: params.format,
    mimeType,
  });
  if ("error" in resolved) return { error: resolved.error };

  const admin = createAdminClient();

  const { data: existing } = await admin
    .from("demand_export_files")
    .select("id, storage_path")
    .eq("demand_id", params.targetDemandId)
    .eq("art_index", params.artIndex)
    .eq("format", params.format)
    .maybeSingle();

  if (existing?.storage_path && existing.storage_path !== resolved.storagePath) {
    await admin.storage.from(BUCKET).remove([existing.storage_path]);
  }

  const { error: uploadError } = await admin.storage
    .from(BUCKET)
    .upload(resolved.storagePath, bytes, { contentType: mimeType, upsert: true });
  if (uploadError) return { error: uploadError.message };

  const { data: publicUrl } = admin.storage.from(BUCKET).getPublicUrl(resolved.storagePath);

  const row = {
    demand_id: params.targetDemandId,
    art_index: params.artIndex,
    format: params.format,
    filename: resolved.filename,
    storage_path: resolved.storagePath,
    public_url: publicUrl.publicUrl,
    mime_type: mimeType,
    file_size: bytes.byteLength,
    drive_file_id: null,
    updated_at: new Date().toISOString(),
  };

  const { data: saved, error: saveError } = await admin
    .from("demand_export_files")
    .upsert(row, { onConflict: "demand_id,art_index,format" })
    .select("*")
    .single();

  if (saveError) return { error: saveError.message };

  await admin
    .from("creative_demands")
    .update({
      export_status: "pending",
      export_error: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.targetDemandId);

  revalidatePath(`/demands/${params.targetDemandId}`);
  return { success: true, file: saved as DemandExportFile };
}

export type ListDriveSlot = {
  url: string;
  /** Slot (1-based) resolvido pela origem da imagem; null = não deu para saber. */
  artIndex: number | null;
};

/**
 * Para cada imagem de uma Lista do Space, descobre de qual arte da demanda ela
 * é. Story gerada em fan-out → `art_version.source_url` aponta a arte do feed
 * que a originou → o job dela diz o art_index. Arte do feed → o próprio job.
 * Imagem enviada à mão ou gerada antes do registro da origem → null.
 */
export async function resolveListDriveSlotsAction(params: {
  demandId: string;
  urls: string[];
}): Promise<{ error?: string; slots?: ListDriveSlot[] }> {
  const auth = await requireUser();
  if ("error" in auth && !("user" in auth)) return { error: auth.error };
  if (params.urls.length === 0) return { slots: [] };

  const admin = createAdminClient();
  const { data: versions, error } = await admin
    .from("art_version")
    .select("result_url, source_url, job_id")
    .in("result_url", params.urls);
  if (error) return { error: error.message };

  const sources = (versions ?? []).map((v) => v.source_url).filter((u): u is string => !!u);
  const { data: sourceVersions } = sources.length
    ? await admin.from("art_version").select("result_url, job_id").in("result_url", sources)
    : { data: [] as { result_url: string; job_id: string }[] };

  const jobIds = [
    ...new Set([...(versions ?? []), ...(sourceVersions ?? [])].map((v) => v.job_id)),
  ];
  const { data: jobs } = jobIds.length
    ? await admin
        .from("art_generation_job")
        .select("id, demand_id, art_index, params")
        .in("id", jobIds)
    : { data: [] as { id: string; demand_id: string; art_index: number; params: unknown }[] };
  const jobById = new Map((jobs ?? []).map((j) => [j.id, j]));
  const versionByUrl = new Map((versions ?? []).map((v) => [v.result_url, v]));
  const sourceJobByUrl = new Map((sourceVersions ?? []).map((v) => [v.result_url, v.job_id]));

  const slotOfJob = (jobId: string | undefined) => {
    const job = jobId ? jobById.get(jobId) : undefined;
    return job && job.demand_id === params.demandId ? job.art_index + 1 : null;
  };

  const slots = params.urls.map((url): ListDriveSlot => {
    const version = versionByUrl.get(url);
    if (!version) return { url, artIndex: null };
    if (version.source_url) return { url, artIndex: slotOfJob(sourceJobByUrl.get(version.source_url)) };
    // Sem origem: só vale o próprio job se ele for uma arte do feed (o job de
    // stories tem art_index próprio, que não é o de nenhuma arte).
    const job = jobById.get(version.job_id);
    const isStoryJob = (job?.params as { skip_logo?: boolean } | null)?.skip_logo === true;
    return { url, artIndex: isStoryJob ? null : slotOfJob(version.job_id) };
  });

  return { slots };
}

/**
 * Manda as imagens de uma Lista do Space para os slots da demanda (Arte N, no
 * formato escolhido) e entrega SÓ esse formato ao Drive — stories caem na
 * pasta "Stories" da demanda.
 */
export async function sendListToDriveAction(params: {
  demandId: string;
  format: string;
  items: { url: string; artIndex: number }[];
}): Promise<DemandExportActionState> {
  const auth = await requireUser();
  if ("error" in auth && !("user" in auth)) return { error: auth.error };
  if (!isExportFormat(params.format)) return { error: "Formato inválido" };
  if (params.items.length === 0) return { error: "Nenhuma imagem para enviar" };

  const slots = new Set<number>();
  for (const item of params.items) {
    if (slots.has(item.artIndex)) {
      return { error: `Duas imagens no mesmo slot (Arte ${item.artIndex})` };
    }
    slots.add(item.artIndex);
  }

  for (const item of params.items) {
    const result = await sendArtToDemandSlotAction({
      targetDemandId: params.demandId,
      artIndex: item.artIndex,
      format: params.format,
      sourceUrl: item.url,
    });
    if (result.error) return { error: `Arte ${item.artIndex}: ${result.error}` };
  }

  return deliverDemandExportAction(params.demandId, undefined, { format: params.format });
}
