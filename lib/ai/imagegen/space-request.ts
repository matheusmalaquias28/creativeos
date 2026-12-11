/**
 * Montagem da requisição de geração do "Space" (canvas node-based).
 *
 * O worker e o preview manual usam o mesmo compilador do grafo.
 * Na fila automática, o job também carrega a
 * direção do Storm e quais inspirações foram convertidas em texto.
 *
 * O prompt do node é o MASTER: vai primeiro e literal, inteiro. As imagens
 * anexadas vêm depois, numeradas na ordem em que vão (Imagem 1, 2…), cada uma
 * com o seu papel e subordinadas ao prompt. A ordem das imagens importa: o
 * modelo preserva melhor as primeiras, então o sujeito (pessoa/produto) vai na
 * frente, depois a logo, e por último as referências de estilo/ambiente.
 */

import { buildCtaDirective } from "@/lib/flow/cta-directive";
import { buildLogoDirective } from "@/lib/flow/logo-directive";
import { compileSpacePrompt, type CreativeProfile } from "./prompt-compiler";

import { directionText, inspirationRole, isInspiration, prepareBrief, type Direction } from "@/lib/ai/storm/direction";

export type SpaceJobParams = {
  storm?: Direction;
  headline?: string | null;
  subheadline?: string | null;
  cta?: string | null;
  informacoesExtras?: string | null;
  aspect_ratio?: string;
  image_size?: string;
  quality?: "low" | "medium" | "high";
  count?: number;
  fanout_reference_urls?: string[] | null;
  skip_logo?: boolean;
  logo_position?: string | null;
  logo_size?: string | null;
  logo_directive?: string | null;
  /** Posição do botão de CTA na base da arte (ver cta-directive.ts). */
  cta_position?: string | null;
  /** Texto inteiro do node `arte` — quando presente, é o corpo do prompt. */
  prompt_text?: string | null;
  briefing_titulo?: string | null;
  briefing_tipo?: string | null;
  flow_logo_url?: string | null;
  flow_references?: { url: string; role: string | null; category?: string | null }[] | null;
};

export type SpaceReference = {
  url: string;
  intent: string;
  kind: "logo" | "ref" | "item";
  /** Rótulo curto do papel da imagem (Sujeito, Logo, Estilo…). */
  label: string;
};

export type SpaceRequest = {
  /** Referências fixas, na ordem enviada. */
  references: SpaceReference[];
  /**
   * Uma entrada por geração do lote: `null` = variação do mesmo prompt (count);
   * referência = item da Lista em fan-out (vai como Imagem 1 daquela geração).
   */
  batch: (SpaceReference | null)[];
  /** Corpo do prompt (direção, copy, técnico) — sem o bloco de referências. */
  body: string;
  directed: boolean;
  logoUrl: string | null;
  aspectRatio: string;
  imageSize: string;
  quality: "low" | "medium" | "high";
};

/** Teto do lote de variações (`count`). O fan-out da Lista não tem teto. */
export const SPACE_MAX_COUNT = 6;

const FANOUT_INTENT =
  "é a imagem-base desta arte: reproduza o conteúdo, a composição e o visual dela com fidelidade";

const CATEGORY_LABEL: Record<string, string> = {
  subject: "Sujeito/produto",
  brand: "Marca",
  style: "Estilo",
  environment: "Ambiente",
};

/** Referências que só passam identidade visual — nunca um layout a copiar. */
const IDENTITY_LABELS = new Set([CATEGORY_LABEL.brand, CATEGORY_LABEL.style]);
const IDENTITY_REMINDER =
  "As imagens de Marca/Estilo definem só a identidade visual (cores e tipografia, principalmente): a arte final tem que ser NOVA, com composição e layout próprios — não uma versão parecida dessas imagens.";

/** Ordem de envio: sujeito → logo → marca → sem categoria → ambiente → estilo. */
const CATEGORY_RANK: Record<string, number> = {
  subject: 0,
  brand: 2,
  environment: 4,
  style: 5,
};
const LOGO_RANK = 1;
const UNCATEGORIZED_RANK = 3;

/** No Space, perfil do cliente nunca entra por fora do que está no node. */
const NO_PROFILE: CreativeProfile = {
  base_prompt: "",
  palette: [],
  logo_mode: "composite",
  style_reference_urls: [],
};

export function buildSpaceRequest(
  params: SpaceJobParams,
  defaults: { aspectRatio: string; imageSize: string }
): SpaceRequest {
  const logoUrl = params.skip_logo ? null : params.flow_logo_url?.trim() || null;
  const logoDirective = logoUrl
    ? params.logo_directive?.trim() ||
      buildLogoDirective(params.logo_position ?? undefined, params.logo_size ?? undefined)
    : null;

  const storm = params.storm;
  const ranked: { ref: SpaceReference; rank: number; order: number }[] = [];
  const seen = new Set<string>();
  if (logoUrl && logoDirective) {
    seen.add(logoUrl);
    ranked.push({
      ref: { url: logoUrl, intent: logoDirective, kind: "logo", label: "Logo" },
      rank: LOGO_RANK,
      order: 0,
    });
  }
  (params.flow_references ?? []).forEach((ref, i) => {
    if (!ref.url?.trim() || seen.has(ref.url)) return;
    if (storm?.interpreted.includes(ref.url) && isInspiration(ref)) return;
    seen.add(ref.url);
    const category = storm && isInspiration(ref) && ref.category === "subject" ? "" : ref.category ?? "";
    ranked.push({
      ref: {
        url: ref.url,
        intent: (storm ? inspirationRole(ref) : ref.role)?.trim() || "use esta imagem como referência visual",
        kind: "ref",
        label: CATEGORY_LABEL[category] ?? "Referência",
      },
      rank: CATEGORY_RANK[category] ?? UNCATEGORIZED_RANK,
      order: i + 1,
    });
  });
  const references = ranked
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .map((r) => r.ref);

  const fanout = (params.fanout_reference_urls ?? []).filter((u) => u?.trim());
  const batch: (SpaceReference | null)[] =
    fanout.length > 0
      ? fanout.map((url) => ({ url, intent: FANOUT_INTENT, kind: "item" as const, label: "Item da lista" }))
      : Array.from(
          { length: Math.min(SPACE_MAX_COUNT, Math.max(1, params.count ?? 1)) },
          () => null
        );

  const aspectRatio = params.aspect_ratio ?? defaults.aspectRatio;
  const imageSize = params.image_size ?? defaults.imageSize;

  let masterText = params.prompt_text?.trim();
  if (storm && masterText) masterText = prepareBrief(masterText);
  const body = masterText
    ? masterBody(masterText, Boolean(params.cta?.trim()), params.cta_position, aspectRatio, imageSize)
    : compileSpacePrompt(
    NO_PROFILE,
    { titulo: params.briefing_titulo ?? undefined, tipo: params.briefing_tipo ?? undefined },
    {
      headline: params.headline ?? undefined,
      subheadline: params.subheadline ?? undefined,
      cta: params.cta ?? undefined,
      informacoesExtras: params.informacoesExtras ?? undefined,
      aspect_ratio: aspectRatio,
      image_size: imageSize,
      cta_position: params.cta_position,
    },
    []
  );

  return {
    references,
    batch,
    directed: !!storm,
    body: storm ? [body, directionText(storm)].join("\n\n") : body,
    logoUrl,
    aspectRatio,
    imageSize,
    quality: params.quality ?? "medium",
  };
}

/**
 * Corpo do prompt quando o node tem texto: o texto do operador, literal e
 * inteiro, + a regra do CTA na posição escolhida no node (quando a arte tem
 * CTA) + o formato escolhido nos controles do node. Nada de campanha ou copy
 * reescrita por fora.
 */
function masterBody(
  text: string,
  hasCta: boolean,
  ctaPosition: string | null | undefined,
  aspectRatio: string,
  imageSize: string
): string {
  // CTA com rótulo livre ("CTA CENTRALIZADA NA COR VERDE: ...") não vira
  // `params.cta` no parse — por isso também olha o texto.
  const cta = hasCta || /\bCTA\b/i.test(text) ? `\n\n${buildCtaDirective(ctaPosition)}` : "";
  return `${text}${cta}\n\nFormato: proporção ${aspectRatio}, resolução ${imageSize}.`;
}

/** Referências de UMA geração do lote: item do fan-out primeiro, depois as fixas. */
export function spaceReferencesFor(
  request: SpaceRequest,
  item: SpaceReference | null
): SpaceReference[] {
  return item
    ? [item, ...request.references.filter((r) => r.url !== item.url)]
    : request.references;
}

/**
 * Prompt de UMA geração: o corpo (prompt do node, MASTER) primeiro; depois as
 * imagens anexadas, numeradas na ordem em que vão, cada uma com o seu papel.
 * Em conflito, o prompt vence — as imagens servem ao que o texto pede.
 */
export function spacePromptFor(request: SpaceRequest, item: SpaceReference | null): string {
  const refs = spaceReferencesFor(request, item);
  if (refs.length === 0) return request.body;
  const block = [
    "IMAGENS ANEXADAS — use cada uma no papel indicado, sempre a serviço do prompt acima (se algo conflitar, o prompt acima vence):",
    ...refs.map((r, i) => `- Imagem ${i + 1} (${r.label}): ${r.intent}`),
  ];
  if (refs.some((r) => IDENTITY_LABELS.has(r.label))) {
    block.push(request.directed ?
      "Marca orienta a identidade. Estilo orienta a hierarquia e o tratamento. Crie uma composição original." : IDENTITY_REMINDER);
  }
  return `${request.body}\n\n${block.join("\n")}`;
}
