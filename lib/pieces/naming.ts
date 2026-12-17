/**
 * Padrão de nomes da Scale (T04 do Scale Brain). Cada peça tem um código
 * próprio (S00873) e o arquivo entregue no Drive se chama
 * CLIENTE_PECA_FORMATO[_cNN].ext, ex.: C0412_S00873_4x5.png ou, num carrossel,
 * C0412_S00874_4x5_c02.png. O código do cliente (C0412) é criado pelo War e
 * chega na demanda (clientCodigo / cliente.codigo).
 */

export const PIECE_CODE = /^S[0-9]{5,}$/;
export const CLIENT_CODE = /^C[0-9]{4,}$/;

type Json = Record<string, unknown>;
const asRecord = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const asText = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Código curto do cliente no payload do War; null se não veio ou está fora do padrão */
export function clientCodeFromPayload(payload: unknown): string | null {
  const record = asRecord(payload);
  const code = (asText(record.clientCodigo) || asText(asRecord(record.cliente).codigo)).toUpperCase();
  return CLIENT_CODE.test(code) ? code : null;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** Formato a partir do tamanho da imagem: 1080x1350 → 4x5. Sem tamanho, o padrão do slot. */
export function formatFromSize(
  width: number | undefined,
  height: number | undefined,
  slot: "feed" | "story"
): string {
  if (!width || !height) return slot === "story" ? "9x16" : "4x5";
  if (Math.abs(width / height - 1.91) < 0.01) return "191x1";
  const g = gcd(Math.round(width), Math.round(height));
  const ratio = `${Math.round(width) / g}x${Math.round(height) / g}`;
  // tamanhos que não reduzem a uma proporção do padrão (ex.: 1079x1350): a mais próxima
  if (["1x1", "4x5", "9x16", "16x9"].includes(ratio)) return ratio;
  const known: [string, number][] = [["1x1", 1], ["4x5", 0.8], ["9x16", 9 / 16], ["16x9", 16 / 9]];
  const r = width / height;
  return known.reduce((best, cur) => (Math.abs(cur[1] - r) < Math.abs(best[1] - r) ? cur : best))[0];
}

/** Peça a que o slot de entrega pertence: carrossel é uma peça só; arte N é a peça N */
export function pieceSlot(isCarousel: boolean, artIndex: number): { pieceIndex: number; card: number | null } {
  return isCarousel ? { pieceIndex: 1, card: artIndex } : { pieceIndex: artIndex, card: null };
}

/**
 * Nome do arquivo no Drive. Sem o código do cliente ou da peça, devolve o nome
 * antigo do slot (fallback) para a entrega nunca travar.
 */
export function pieceFilename(params: {
  clientCode: string | null;
  pieceCode: string | null | undefined;
  format: string;
  card: number | null;
  fallback: string;
}): string {
  const { clientCode, pieceCode, format, card, fallback } = params;
  if (!clientCode || !pieceCode || !PIECE_CODE.test(pieceCode)) return fallback;
  const ext = fallback.includes(".") ? fallback.split(".").pop()!.toLowerCase() : "png";
  const cardPart = card ? `_c${String(card).padStart(2, "0")}` : "";
  return `${clientCode}_${pieceCode}_${format}${cardPart}.${ext}`;
}
