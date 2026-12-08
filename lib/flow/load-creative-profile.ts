import { createAdminClient } from "@/lib/supabase/admin";

export type FlowCreativeProfile = {
  logo_url: string | null;
  style_reference_urls: string[] | null;
  base_prompt: string | null;
  palette: string[] | null;
  /** Fotos reais do cliente (cadastro). Vão no node "Fotos do cliente". */
  photo_urls: string[];
};

/**
 * Perfil criativo do cliente pro enrich do Fluxo (logo + referências visuais).
 * `client_creative_profile.style_reference_urls` nunca é escrito em lugar
 * nenhum do app hoje — a fonte real de referências é `client_references`
 * (a página "Referências" do cliente), então ela entra sempre como fallback.
 */
export async function loadFlowCreativeProfile(
  clientId: string | null
): Promise<FlowCreativeProfile | null> {
  if (!clientId) return null;

  const supabase = createAdminClient();
  const [{ data: profile }, { data: refRows }, { data: onboarding }, { data: photoRows }] = await Promise.all([
    supabase
      .from("client_creative_profile")
      .select("logo_url, style_reference_urls, identity_sample_urls, base_prompt, palette")
      .eq("client_id", clientId)
      .maybeSingle(),
    supabase
      .from("client_references")
      .select("public_url")
      .eq("client_id", clientId)
      .order("sort_order", { ascending: true }),
    supabase
      .from("onboarding_answers")
      .select("answers")
      .eq("client_id", clientId)
      .maybeSingle(),
    supabase
      .from("client_photos")
      .select("public_url")
      .eq("client_id", clientId)
      .order("sort_order", { ascending: true }),
  ]);

  const onboardingLogo =
    onboarding?.answers &&
    typeof onboarding.answers === "object" &&
    "logoUrl" in onboarding.answers
      ? String((onboarding.answers as { logoUrl?: string }).logoUrl ?? "").trim() || null
      : null;

  const referenceUrls = Array.from(
    new Set([
      ...(profile?.style_reference_urls ?? []),
      ...(profile?.identity_sample_urls ?? []),
      ...(refRows ?? []).map((r) => r.public_url),
    ])
  );

  const photoUrls = Array.from(new Set((photoRows ?? []).map((r) => r.public_url).filter(Boolean)));

  if (!profile && referenceUrls.length === 0 && !onboardingLogo && photoUrls.length === 0) return null;

  return {
    logo_url: profile?.logo_url ?? onboardingLogo,
    style_reference_urls: referenceUrls,
    base_prompt: profile?.base_prompt?.trim() || null,
    palette: (profile?.palette as string[] | null) ?? null,
    photo_urls: photoUrls,
  };
}
