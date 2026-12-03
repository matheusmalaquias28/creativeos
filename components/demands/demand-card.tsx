"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, Calendar, Sparkles, User } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { DemandStatusSelector } from "@/components/demands/demand-status-selector";
import { DemandDueDatePicker } from "@/components/demands/demand-due-date-picker";
import {
  DemandClientLinker,
  type DemandClientOption,
} from "@/components/demands/demand-client-linker";
import {
  CARD_NEON_THEMES,
  getDemandColorState,
} from "@/lib/demands/demand-color";
import { cn } from "@/lib/utils";
import { displayExternalClientName } from "@/lib/demands/normalize-client-name";
import { getDemandCardTitle, getDemandCardTipo } from "@/lib/demands/demand-card-copy";
import { isMateriaisEditadosMissing } from "@/lib/export/drive-folder";
import type { CreativeDemandListItem } from "@/types/demand";

function formatDate(value: string | null): string {
  if (!value) return "Sem data";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function DueDateLabel({
  demandId,
  dueDate,
  onChange,
  accentClass,
  mutedClass,
}: {
  demandId: string;
  dueDate: string | null;
  onChange: (dueDate: string | null) => void;
  accentClass: string;
  mutedClass: string;
}) {
  const isOverdue = Boolean(dueDate) && new Date(dueDate as string) < new Date();
  return (
    <DemandDueDatePicker
      demandId={demandId}
      dueDate={dueDate}
      onChange={onChange}
      className={cn(
        "inline-flex items-center gap-1.5 hover:underline",
        !dueDate || isOverdue ? accentClass : mutedClass,
        isOverdue && "font-medium"
      )}
    >
      <Calendar className="size-3.5" />
      {!dueDate ? "Definir prazo" : `${isOverdue ? "Atrasado · " : ""}${formatDate(dueDate)}`}
    </DemandDueDatePicker>
  );
}

export function DemandCard({
  demand,
  clients = [],
  onArchived,
  onArchiveRevert,
  onStatusUpdated,
  onClientLinked,
}: {
  demand: CreativeDemandListItem;
  clients?: DemandClientOption[];
  onArchived?: () => void;
  onArchiveRevert?: () => void;
  onStatusUpdated?: (status: string) => void;
  onClientLinked?: (demandId: string, clientId: string, clientName: string) => void;
}) {
  const [clientNotFound, setClientNotFound] = useState(demand.client_not_found);
  const [dueDate, setDueDate] = useState(demand.due_date);
  const [clientName, setClientName] = useState(demand.client_name ?? null);
  const [clientId, setClientId] = useState(demand.client_id);

  const externalName = displayExternalClientName(demand.client_name_external);
  const displayClient =
    clientName || externalName || "Pendente de cadastro";
  const title = getDemandCardTitle(demand);
  const tipo = getDemandCardTipo(demand);
  const colorState = getDemandColorState({
    ...demand,
    due_date: dueDate,
    client_not_found: clientNotFound,
  });
  const theme = CARD_NEON_THEMES[colorState];
  const missingMateriaisEditados = isMateriaisEditadosMissing(demand.briefing);

  function handleClientLinked(linkedClientId: string, linkedClientName: string) {
    setClientNotFound(false);
    setClientId(linkedClientId);
    setClientName(linkedClientName);
    onClientLinked?.(demand.id, linkedClientId, linkedClientName);
  }

  return (
    <article
      className={cn(
        "group relative overflow-hidden rounded-2xl border p-5 pl-6 transition-premium hover:-translate-y-0.5 animate-in-soft",
        theme.card
      )}
    >
      <span aria-hidden className={cn("absolute inset-y-5 left-0 w-[3px] rounded-r-full", theme.bar)} />

      <div className="relative flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <p className={cn("truncate text-xs", theme.muted)}>
              {displayClient}
            </p>
            <h3 className="line-clamp-2 text-sm font-bold tracking-tight text-foreground">
              {title}
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {demand.is_new && (
              <Badge variant="highlight" className="gap-1">
                <Sparkles className="size-3" />
                Nova
              </Badge>
            )}
            {demand.art_auto_generation_status === "awaiting_review" && (
              <Badge
                variant="violet"
                title="O bot gerou as artes e já revisou — aguardando sua aprovação"
                className="gap-1"
              >
                <Sparkles className="size-3" />
                IA aguardando aprovação
              </Badge>
            )}
            {clientNotFound && (
              <Badge variant="amber" className="gap-1">
                <AlertTriangle className="size-3" />
                Sem cliente
              </Badge>
            )}
            {tipo && (
              <Badge variant="secondary">
                {tipo}
              </Badge>
            )}
            {missingMateriaisEditados && (
              <Badge
                variant="amber"
                title="Demanda sem link de Materiais Editados"
                className="gap-1"
              >
                <AlertTriangle className="size-3" />
                Sem Materiais Editados
              </Badge>
            )}
          </div>
        </div>

        {clientNotFound && (
          <DemandClientLinker
            demandId={demand.id}
            currentClientId={clientId}
            currentClientName={clientName}
            externalClientName={demand.client_name_external}
            clientNotFound={clientNotFound}
            clients={clients}
            compact
            onLinked={handleClientLinked}
          />
        )}

        <div className="flex flex-wrap items-center gap-3">
          <DemandStatusSelector
            demandId={demand.id}
            currentStatus={demand.status}
            allowedStatuses={demand.status_permitidos}
            onArchived={onArchived}
            onArchiveRevert={onArchiveRevert}
            onStatusUpdated={onStatusUpdated}
          />
          <span className={cn("text-xs tabular-nums", theme.muted)}>
            {demand.artes_count ?? demand.artes.length} arte(s)
          </span>
        </div>

        <div className="flex flex-wrap gap-3 text-xs">
          {demand.gestor && (
            <span className={cn("inline-flex items-center gap-1.5", theme.muted)}>
              <User className="size-3.5" />
              {demand.gestor}
            </span>
          )}
          <DueDateLabel
            demandId={demand.id}
            dueDate={dueDate}
            onChange={setDueDate}
            accentClass={theme.accent}
            mutedClass={theme.muted}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/demands/${demand.id}`}
            className={cn(
              "inline-flex h-8 items-center justify-center rounded-lg border px-3 text-sm font-medium transition-premium",
              theme.button
            )}
          >
            Ver demanda
          </Link>
        </div>
      </div>
    </article>
  );
}
