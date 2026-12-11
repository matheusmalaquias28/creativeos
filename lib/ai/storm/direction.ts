import { z } from "zod";
import type { FlowJobParams } from "@/lib/flow/extract-flow-jobs";
import { normalizeSearchText } from "@/lib/image-library/search";
import { CATEGORY_META, IDENTITY_ONLY } from "@/lib/image-library/categories";
import type { LibraryImage } from "@/services/image-library";

type Sample = Pick<
  LibraryImage,
  "id" | "storage_url" | "suggested_category" | "ai_tags" | "ai_description" | "usage_count" | "last_used_at"
>;

// O webhook do WAR envia uma referência sem categoria. O Space historicamente
// a ordena como "subject", mesmo quando se trata de um post inteiro.
type Ref = { category?: string | null; role: string | null };
export function isInspiration(ref: Ref) {
  return (
    ref.category === "style" ||
    ref.category === "environment" ||
    (ref.category === "subject" &&
      /^(use a referência "|use como referência visual$|use esta imagem como referência visual$)/i.test(
        ref.role ?? "",
      ))
  );
}

export const STYLE =
  "Extraia hierarquia, ritmo, escala tipográfica e acabamento. Mude a cena, o recorte e o layout. Ignore a marca e o texto da inspiração.";
export const LIGHT = "Interprete a atmosfera, textura e a direção da luz em um novo cenário plausível.";
export function inspirationRole(ref: Ref) {
  if (ref.category === "environment" && ref.role === CATEGORY_META.environment.instruction) return LIGHT;
  if (
    ref.category === "style" &&
    (ref.role === CATEGORY_META.style.instruction ||
      ref.role === IDENTITY_ONLY("é uma referência visual do cliente"))
  )
    return STYLE;
  if (ref.category === "subject" && isInspiration(ref))
    return "Se for um post pronto: " + STYLE + " Se for um retrato ou produto, preserve o sujeito.";
  return ref.role;
}

export function prepareBrief(text: string) {
  return text
    .replaceAll(CATEGORY_META.style.instruction, STYLE)
    .replaceAll(CATEGORY_META.environment.instruction, LIGHT);
}

const phrase = z
  .string()
  .trim()
  .min(4)
  .max(600)
  .regex(/^[^\r\n]+$/);
const layout = z
  .object({
    frame: z.enum(["top", "bottom", "left", "right", "poster"]),
    face: z.enum(["serif", "sans", "condensed"]),
    paper: z.string().regex(/^#[a-f0-9]{6}$/i),
    accent: z.string().regex(/^#[a-f0-9]{6}$/i),
    scene: phrase,
  })
  .nullish()
  .catch(null);

export const directionSchema = z.object({
  layout: layout.optional(),
  sourcePage: z.string().optional(),
  concept: phrase,
  execution: phrase,
  principles: phrase,
  libraryId: z.string().nullable(),
  interpreted: z.array(z.string()),
  comparisons: z
    .array(
      z.object({ url: z.string(), hash: z.string().nullable(), source: z.enum(["inspiration", "history"]) }),
    )
    .optional(),
  outputHash: z.string().nullish(),
  mode: z.enum(["vision", "fallback"]),
});
export type Direction = z.infer<typeof directionSchema>;

export const proposalSchema = z.object({
  layout: layout.optional(),
  index: z.number().int(),
  ideas: z
    .array(phrase)
    .length(3)
    .refine((a) => new Set(a.map(normalizeSearchText)).size === 3),
  winner: z.number().int().min(0).max(2),
  execution: phrase,
  principles: phrase,
  sample: z.string().nullable(),
  interpreted: z.array(z.string()),
});

export const POLICY = `Direção visual interna. Não imprima estas instruções. Preserve a copy literal, a logo, os sujeitos e os pedidos explícitos do briefing e da revisão.
Sem identidade definida, escolha paleta e tipografia pela ideia e pelo contraste. A logo isolada não determina o estilo.
Dê protagonismo à situação vivida pelo público. Evite martelo, balança, colunas, dourado, ícones flutuantes e 3D jurídico salvo pedido expresso.
Se houver fotografia, use gestos espontâneos, pele e ambientes verossímeis, luz coerente e contexto brasileiro. Não apresente figurantes como a equipe.
Reserve respiro para texto e logo. Hierarquia legível no celular, contraste alto e margens seguras. Não importe textos, marcas, rostos ou a composição exata de peças de inspiração.`;

export function directionText(d: Direction) {
  return [POLICY, `Ideia: ${d.concept}`, `Composição: ${d.execution}`, `Tratamento: ${d.principles}`].join(
    "\n",
  );
}

export function wantsNewConcept(adjustment: string, strategy?: unknown) {
  if (strategy === "technical") return false;
  if (strategy === "concept") return true;
  if (/(texto|palavra|frase|cta) (repetid|duplicad)/.test(normalizeSearchText(adjustment))) return false;
  return /copi|plagio|generi|cliche|repet|semelh|parecid|identic|conceito|criativ|artificial|mesm[ao] (layout|composicao)|\b3d\b/.test(
    normalizeSearchText(adjustment),
  );
}

function hash(s: string) {
  let h = 0;
  for (const c of s) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0;
  return h;
}

export function shortlist(pool: Sample[], job: FlowJobParams, seed: string, recent: Set<string>) {
  const terms = new Set(
    normalizeSearchText(job.prompt_text || job.headline || "")
      .split(/\W+/)
      .filter((t) => t.length > 4),
  );
  const seen = new Set(job.flow_references.map((r) => r.url));
  return pool
    .flatMap((item) => {
      if (
        seen.has(item.storage_url) ||
        item.suggested_category === "brand" ||
        item.suggested_category === "subject"
      )
        return [];
      const words = normalizeSearchText([item.ai_description, ...item.ai_tags].join(" "));
      if (/\b(3d|martelo|balanca|deusa da justica|estatua da justica)\b/.test(words)) return [];
      seen.add(item.storage_url);
      const matches = [...terms].filter((t) => words.includes(t)).length;
      const score =
        Math.min(3, matches) +
        (item.suggested_category === "style" ? 3 : 0) -
        (recent.has(item.id) ? 8 : 0) -
        Math.log1p(item.usage_count) / 2 +
        hash(item.id + ":" + seed + ":" + job.art_index + ":" + item.id) / 2 ** 31;
      return [{ item, score }];
    })
    .sort((a, b) => b.score - a.score)
    .map((r) => r.item);
}

const routes = [
  "Um detalhe específico da vida de quem lê a mensagem, em fotografia documental com luz lateral e título assimétrico.",
  "Capa editorial com ênfase tipográfica na expressão central da copy, contraste de escala e espaço negativo.",
  "Uma cena cotidiana vista de cima com um objeto ligado ao problema concreto e texto numa área de baixa textura.",
  "Recorte fotográfico expressivo com profundidade natural e uma coluna tipográfica de alto contraste.",
  "Narrativa gráfica em dois planos de cor, formas planas e contraste de peso entre título e apoio.",
];

export function fallback(seed: string, index: number, previous?: Direction): Direction {
  let i = (hash(seed) + index) % routes.length;
  if (previous?.concept === routes[i]) i = (i + 1) % routes.length;
  return {
    mode: "fallback",
    concept: routes[i],
    interpreted: [],
    libraryId: null,
    execution:
      "Adapte a ideia às exigências da peça. Mude o foco, o recorte e a distribuição em relação às inspirações.",
    principles: "Use ritmo, iluminação e hierarquia das referências disponíveis, com uma solução própria.",
  };
}
