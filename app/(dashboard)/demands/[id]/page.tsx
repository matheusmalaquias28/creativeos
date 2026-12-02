import { notFound } from "next/navigation";
import { AlertTriangle, CheckCircle2, ExternalLink, FileText, ImageIcon } from "lucide-react";
import { DashboardPage } from "@/components/layout/dashboard-page";
import { SectionHeader } from "@/components/layout/section-header";
import { DemandDetailStatusBar } from "@/components/demands/demand-detail-status-bar";
import { DemandDueDateField } from "@/components/demands/demand-due-date-field";
import { DemandCommentsPanel } from "@/components/demands/demand-comments-panel";
import { getDemandComments } from "@/services/demand-comments";
import { isClosedStatus } from "@/types/demand";
import { DemandSpaceSection } from "@/components/demands/demand-space-section";
import { DemandDeliverDialog } from "@/components/demands/demand-deliver-dialog";
import { MarkDemandReadOnMount } from "@/components/demands/mark-demand-read-on-mount";
import {
  DemandClientAssets,
  DemandClientAssetsEmpty,
} from "@/components/demands/demand-client-assets";
import { DemandArteFeed } from "@/components/demands/demand-arte-feed";
import { DemandReferenceManager } from "@/components/demands/demand-reference-manager";
import { CreativeBriefPanel } from "@/components/demands/creative-brief-panel";
import { CreativeStudioButton } from "@/components/art-studio/creative-studio-button";
import { Surface } from "@/components/ui/surface";
import { layout, tones } from "@/lib/design/tokens";
import { cn } from "@/lib/utils";
import { getDemandById } from "@/services/demands";
import {
  getClientOptionsForCurrentUser,
  getClientVisualAssets,
} from "@/services/clients";
import { getDemandReferenceImages } from "@/services/art-gen";
import { getDemandExportFiles } from "@/services/demand-export";
import { getAuthUser } from "@/lib/auth/session";
import { displayExternalClientName } from "@/lib/demands/normalize-client-name";
import {
  collectDemandDriveUrls,
  isMateriaisEditadosMissing,
  resolveDemandDriveFolder,
} from "@/lib/export/drive-folder";
import { getGoogleDriveAuth } from "@/lib/google/drive";
import { isCarouselDemand } from "@/lib/carousel-studio/demand";
import { ensureStudioForDemand } from "@/services/carousel-studio";
import { listCarouselStyleOptions } from "@/services/carousel-styles";
import { DemandStudioSection } from "@/components/carousel-studio/demand-studio-section";
import { InstagramPostHistory } from "@/components/instagram/post-history";
import { DemandInstagramButton } from "@/components/instagram/demand-publish-button";

export const maxDuration = 300;

type PageProps = {
  params: Promise<{ id: string }>;
};

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function MetaItem({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value) return null;
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="truncate text-sm font-semibold text-foreground" title={value}>
        {value}
      </dd>
    </div>
  );
}

const linkChip =
  "inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-semibold text-foreground transition-premium hover:border-border-strong hover:bg-accent";

const warningChip = cn(
  "inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold",
  tones.amber.badge
);

function ExternalHref({
  href,
  label,
}: {
  href: string;
  label: string;
}) {
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={linkChip}>
      {label}
      <ExternalLink className="size-3 text-muted-foreground" />
    </a>
  );
}

function instagramHref(value: string): string {
  if (value.startsWith("http")) return value;
  const handle = value.replace(/^@/, "");
  return `https://instagram.com/${handle}`;
}

export default async function DemandDetailPage({ params }: PageProps) {
  const { id } = await params;
  const user = await getAuthUser();

  const [demand, clients] = await Promise.all([
    getDemandById(id),
    getClientOptionsForCurrentUser(),
  ]);
  if (!demand) notFound();

  // Demandas de carrossel vão para o Carrossel Studio (criado sob demanda, sem custo).
  const carouselDemand = isCarouselDemand({ tipo: demand.tipo, briefing: demand.briefing });
  const [clientAssets, demandRefs, exportFiles, driveAuth, studio, carouselStyles, comments] = await Promise.all([
    demand.client_id && user
      ? getClientVisualAssets(demand.client_id, user.id)
      : Promise.resolve(null),
    getDemandReferenceImages(id),
    getDemandExportFiles(id),
    getGoogleDriveAuth(),
    carouselDemand ? ensureStudioForDemand(id) : Promise.resolve(null),
    carouselDemand ? listCarouselStyleOptions().catch(() => []) : Promise.resolve([]),
    getDemandComments({ demandId: id }),
  ]);

  const title =
    demand.briefing.titulo ||
    displayExternalClientName(demand.client_name_external) ||
    "Demanda";
  const instagram = demand.briefing.instagramCliente.trim();
  const driveFolder = resolveDemandDriveFolder(
    collectDemandDriveUrls({
      storedUrl: demand.drive_folder_url,
      briefing: demand.briefing,
      artes: demand.artes,
    })
  );
  const driveFolderUrl = demand.drive_folder_url || driveFolder.url;
  const driveFolderId = demand.drive_folder_id || driveFolder.id;
  const missingMateriaisEditados = isMateriaisEditadosMissing(demand.briefing);

  return (
    <DashboardPage
      title={title}
      backHref="/demands"
      backLabel="Demandas"
      headerAction={
        <CreativeStudioButton demandId={id} hasClient={Boolean(demand.client_id)} />
      }
    >
      <MarkDemandReadOnMount demandId={id} isNew={demand.is_new} />
      <div className={layout.sectionGap}>
        {/* Status, cliente, tempo + entrega */}
        <Surface className="overflow-visible">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <DemandDetailStatusBar
                demandId={demand.id}
                status={demand.status}
                allowedStatuses={demand.status_permitidos}
                startedAt={demand.started_at}
                elapsedSeconds={demand.elapsed_seconds}
                currentClientId={demand.client_id}
                currentClientName={demand.client_name}
                externalClientName={demand.client_name_external}
                clientNotFound={demand.client_not_found}
                clients={clients}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <DemandDeliverDialog
                demandId={demand.id}
                artes={demand.artes}
                demandTitle={demand.briefing.titulo}
                demandTipo={demand.tipo ?? demand.briefing.tipo}
                clientName={
                  demand.client_name ||
                  displayExternalClientName(demand.client_name_external) ||
                  demand.client_name_external
                }
                clientSlug={demand.client_slug}
                driveFolderUrl={driveFolderUrl}
                driveFolderId={driveFolderId}
                exportStatus={demand.export_status ?? null}
                exportError={demand.export_error ?? null}
                initialFiles={exportFiles}
                driveAuth={driveAuth}
              />
              <DemandInstagramButton demandId={demand.id} files={exportFiles} initialCaption={studio?.caption ?? ""} />
            </div>
          </div>

          {/* Detalhes do briefing */}
          <div className="border-t border-border px-4 py-4">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-4">
              <MetaItem label="Tipo" value={demand.tipo ?? demand.briefing.tipo} />
              <MetaItem
                label="Artes"
                value={
                  demand.briefing.quantidadeArtes != null
                    ? String(demand.briefing.quantidadeArtes)
                    : String(demand.artes.length)
                }
              />
              <MetaItem label="Squad" value={demand.squad} />
              <MetaItem label="Gestor" value={demand.gestor} />
              <MetaItem label="Webdesigner" value={demand.webdesigner} />
              <MetaItem label="Solicitante" value={demand.solicitante} />
              <MetaItem
                label="Criada"
                value={formatDate(demand.external_created_at ?? demand.created_at)}
              />
              <DemandDueDateField
                demandId={demand.id}
                dueDate={demand.due_date}
                closed={isClosedStatus(demand.status)}
              />
            </dl>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {instagram ? (
                <a
                  href={instagramHref(instagram)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={linkChip}
                >
                  Instagram
                  <ExternalLink className="size-3 text-muted-foreground" />
                </a>
              ) : null}
              {missingMateriaisEditados ? (
                <span
                  title="A demanda não trouxe o link de Materiais Editados — confira no WAR"
                  className={warningChip}
                >
                  <AlertTriangle className="size-3" />
                  Sem link de Materiais Editados
                </span>
              ) : (
                <ExternalHref
                  href={demand.briefing.materiaisEditados}
                  label="Materiais"
                />
              )}
              <ExternalHref
                href={driveFolderUrl || demand.briefing.driveMateriais}
                label="Drive"
              />
              {driveFolderUrl && !driveFolderId ? (
                <span className={warningChip}>
                  <AlertTriangle className="size-3" />
                  Link do Drive sem pasta válida
                </span>
              ) : null}
            </div>
          </div>
        </Surface>

        {(demand.art_auto_generation_status === "failed" ||
          demand.art_auto_generation_status === "blocked") && demand.art_auto_generation_error ? (
          <Surface padding="sm" className={cn("border", tones.amber.border)}>
            <div className="flex items-start gap-2 text-sm">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-tone-amber" />
              <div>
                <p className="font-semibold text-foreground">A geração automática precisa de revisão</p>
                <p className="mt-1 text-muted-foreground">{demand.art_auto_generation_error}</p>
                <p className="mt-1 text-muted-foreground">As artes que foram geradas continuam no estúdio; nenhuma foi enviada ao Drive.</p>
              </div>
            </div>
          </Surface>
        ) : null}

        {demand.art_auto_generation_status === "awaiting_review" && demand.art_auto_generation_summary ? (
          <Surface padding="sm" className={cn("border", tones.green.border)}>
            <div className="flex items-start gap-2 text-sm">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-tone-green" />
              <div>
                <p className="font-semibold text-foreground">Artes revisadas pelo agente — aguardando sua aprovação</p>
                <p className="mt-1 whitespace-pre-line text-muted-foreground">{demand.art_auto_generation_summary}</p>
              </div>
            </div>
          </Surface>
        ) : null}

        <DemandCommentsPanel comments={comments} />

        {studio ? (
          <DemandStudioSection initial={studio} hasClient={Boolean(demand.client_id)} styles={carouselStyles} />
        ) : (
          !demand.client_not_found && <DemandSpaceSection demand={demand} />
        )}

        <InstagramPostHistory demandId={demand.id} />

        <section className="space-y-4">
          <SectionHeader
            icon={FileText}
            tone="cyan"
            title={`Briefing das artes (${demand.artes.length})`}
            description="Headlines e CTAs no formato 4:5"
          />
          <DemandArteFeed
            demandId={id}
            artes={demand.artes}
            arteReferences={demandRefs.flatMap((ref) =>
              ref.arte_index === null
                ? []
                : [
                    {
                      id: ref.id,
                      storage_url: ref.storage_url,
                      file_name: ref.file_name,
                      arte_index: ref.arte_index,
                      category: ref.category ?? "style",
                    },
                  ]
            )}
          />
        </section>

        <Surface padding="md" className="space-y-6">
          <SectionHeader
            icon={ImageIcon}
            tone="violet"
            title="Logo e referências"
            description="Materiais do cliente e referências específicas desta demanda"
          />
          {clientAssets ? (
            <DemandClientAssets
              clientId={clientAssets.clientId}
              clientName={clientAssets.clientName}
              logoUrl={clientAssets.logoUrl}
              references={clientAssets.references}
            />
          ) : (
            <DemandClientAssetsEmpty />
          )}
          <DemandReferenceManager
            demandId={id}
            initialRefs={demandRefs.filter((ref) => ref.arte_index === null)}
            showClientRefs={false}
            clientRefs={
              clientAssets?.references.map((r) => ({
                public_url: r.public_url,
                file_name: r.file_name,
              })) ?? []
            }
          />
        </Surface>

        <CreativeBriefPanel
          demandId={id}
          hasClient={Boolean(demand.client_id)}
        />
      </div>
    </DashboardPage>
  );
}
