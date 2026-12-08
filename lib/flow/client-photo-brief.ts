/**
 * A arte pede a foto do PRÓPRIO cliente? Decide se o node "Fotos do cliente"
 * nasce ligado a ela no Space (ver generator.ts).
 *
 * Os briefings falam muito de "pessoa" no sentido genérico ("pessoa preocupada
 * lendo documentos" = imagem de banco), então isso NÃO conta. Conta quando a
 * foto é de alguém identificável como o cliente: "Foto do Dr.", "foto real da
 * Dra.", "fotografia acolhedora da advogada", "foto do cliente"…
 */

type ArtBrief = {
  informacoesExtras?: string | null;
  observacaoVisual?: string | null;
};

const PHOTO_WORD = String.raw`(?:fotos?|fotografias?|retratos?|selfies?|imagem|imagens)`;
const WHO = String.raw`(?:dr|dra|doutor|doutora|advogad[oa]s?|cliente|m[eé]dic[oa]|dentista|profissional|especialista|propriet[aá]ri[oa]|dono|dona|nutricionista|psic[oó]log[oa]|fisioterapeuta|fundador[a]?|s[oó]ci[oa]s?)`;

/**
 * Palavra de foto, até 3 palavras de qualificação ("real", "acolhedora",
 * "profissional"…), depois "do/da/dos/das" ou "com o/a" e quem é o cliente.
 * Também "foto dele/dela" e "foto própria".
 */
const CLIENT_PHOTO = new RegExp(
  String.raw`\b${PHOTO_WORD}(?:\s+[\p{L}-]+){0,3}?\s+(?:(?:d[oa]s?|com\s+[oa]s?)\s+${WHO}\b|del[ea]s?\b|pr[oó]pri[oa]s?\b)`,
  "iu"
);

/** "sem foto do Dr.", "não usar foto da Dra." — pedido explícito para NÃO usar. */
const NEGATED = /\b(?:sem|n[aã]o(?:\s+\S+){0,2}|evit(?:ar|e))\s*$/i;

export function briefAsksForClientPhoto(text: string | null | undefined): boolean {
  if (!text) return false;
  const pattern = new RegExp(CLIENT_PHOTO.source, "giu");
  for (const match of text.matchAll(pattern)) {
    const before = text.slice(Math.max(0, (match.index ?? 0) - 24), match.index ?? 0);
    if (!NEGATED.test(before)) return true;
  }
  return false;
}

/** Só os campos de direção visual da arte — headline/CTA são texto da peça. */
export function artAsksForClientPhoto(arte: ArtBrief | null | undefined): boolean {
  if (!arte) return false;
  return (
    briefAsksForClientPhoto(arte.informacoesExtras) ||
    briefAsksForClientPhoto(arte.observacaoVisual)
  );
}
