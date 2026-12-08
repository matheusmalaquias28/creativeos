"use client";

import { Handle, Position, useReactFlow } from "@xyflow/react";
import { UserRound } from "lucide-react";
import { useFlowCanvas } from "@/components/flow/flow-canvas-context";
import {
  FLOW_NODE_TONE,
  NodeImagePlaceholder,
  NodeShell,
  flowHandleClass,
} from "@/components/flow/nodes/node-shell";
import { NodeThumb } from "@/components/flow/nodes/node-image";
import type { ClienteFotosData, ReferenciaImagemData } from "@/lib/flow/types";
import type { Node } from "@xyflow/react";

/**
 * Fotos reais do cliente (cadastro). Ligado numa arte, a pessoa entra como
 * Sujeito — reproduzida com fidelidade. Nasce ligado só nas artes cujo
 * briefing pede a foto do cliente; o operador liga/desliga no canvas.
 */
export function ClienteFotosNode({
  id,
  data,
  selected,
}: {
  id: string;
  data: ClienteFotosData;
  selected?: boolean;
}) {
  const { setNodes, getNode } = useReactFlow();
  const { scheduleAutoSave } = useFlowCanvas();
  const photos = data.photoUrls ?? [];

  // Tira a foto do node e lembra a remoção — o cadastro não a devolve no enrich.
  function withoutUrl(n: Node, url: string, index: number): Node {
    const d = n.data as ClienteFotosData;
    return {
      ...n,
      data: {
        ...d,
        photoUrls: (d.photoUrls ?? []).filter((_, i) => i !== index),
        removedUrls: Array.from(new Set([...(d.removedUrls ?? []), url])),
      },
    };
  }

  function remove(url: string, index: number) {
    setNodes((ns) => ns.map((n) => (n.id === id ? withoutUrl(n, url, index) : n)));
    scheduleAutoSave();
  }

  // "Joga para fora": vira um node de imagem solto, já como Sujeito.
  function popOut(url: string, index: number) {
    const self = getNode(id);
    const pos = self
      ? { x: self.position.x + 240, y: self.position.y + index * 48 }
      : { x: 0, y: 0 };
    const newNode: Node = {
      id: `referenciaImagem-${Date.now()}`,
      type: "referenciaImagem",
      position: pos,
      data: { imageUrl: url, label: "Foto do cliente", category: "subject" } as ReferenciaImagemData,
    };
    setNodes((ns) => [...ns.map((n) => (n.id === id ? withoutUrl(n, url, index) : n)), newNode]);
    scheduleAutoSave();
  }

  return (
    <NodeShell
      tone={FLOW_NODE_TONE.clienteFotos}
      icon={UserRound}
      title="Fotos do cliente"
      selected={selected}
      className="w-60"
      meta={
        photos.length > 0 && (
          <span className="rounded-md bg-muted px-1.5 py-px text-[0.625rem] font-bold tabular-nums text-muted-foreground">
            {photos.length}
          </span>
        )
      }
    >
      {photos.length > 0 ? (
        <div className="grid grid-cols-2 gap-1.5">
          {photos.map((url, i) => (
            <NodeThumb
              key={`${url}-${i}`}
              url={url}
              alt={`Foto do cliente ${i + 1}`}
              onPopOut={() => popOut(url, i)}
              onRemove={() => remove(url, i)}
            />
          ))}
        </div>
      ) : (
        <NodeImagePlaceholder icon={UserRound} className="aspect-video">
          <span className="px-2 text-center text-[0.625rem] text-muted-foreground">
            Sem fotos no cadastro do cliente
          </span>
        </NodeImagePlaceholder>
      )}

      <p className="mt-1.5 text-[0.625rem] leading-snug text-muted-foreground">
        Ligado numa arte, a pessoa aparece fiel. Menção: @(foto-cliente-1)
      </p>

      <Handle type="source" position={Position.Right} className={flowHandleClass} />
    </NodeShell>
  );
}
