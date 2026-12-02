/**
 * URL pública do app para links mandados para fora (OpenBot: ackUrl, redoUrl,
 * demandUrl...). `CREATIVEOS_APP_URL` vence; sem ela, usa o domínio de
 * produção que a própria Vercel injeta (`VERCEL_PROJECT_PRODUCTION_URL`, sem
 * protocolo). Sem nenhuma das duas, null.
 */
export function appBaseUrl(): string | null {
  const explicit = process.env.CREATIVEOS_APP_URL?.trim();
  if (explicit) return explicit;
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  return vercel ? `https://${vercel.replace(/^https?:\/\//, "")}` : null;
}
