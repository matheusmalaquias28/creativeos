import { normalizeSearchText } from "@/lib/image-library/search";

type Preview = { page: string; image: string };
const cache = new Map<string, { until: number; task: Promise<Preview[]> }>();

// Só frases fixas saem para a pesquisa pública. Não enviar briefing ou nomes.
export function searchTheme(copy: string) {
  const text = normalizeSearchText(copy);
  if (/aposenta|inss|idoso|pensao/.test(text)) return "longevity retirement insurance human portrait";
  if (/trabalh|demiss|salario|emprego/.test(text)) return "workplace labour rights documentary photography";
  if (/banco|golpe|fraude|credito|divida/.test(text))
    return "finance consumer awareness conceptual photography";
  if (/familia|divorcio|guarda|filho/.test(text)) return "family relationships lifestyle editorial";
  if (/imovel|aluguel|condominio/.test(text)) return "architecture real estate editorial";
  if (/saude|medic|hospital/.test(text)) return "healthcare patient advocacy editorial";
  return "public awareness editorial art direction bold typography";
}

function publicURL(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.port && !url.username && !url.password) return url;
  } catch {
    /* URL inválida */
  }
}

function project(value: string) {
  const url = publicURL(value);
  if (!url) return;
  if (
    (/^(www\.)?behance\.net$/.test(url.hostname) && /^\/gallery\/\d+\//.test(url.pathname)) ||
    (/^([a-z]+\.)?pinterest\.com$/.test(url.hostname) && /^\/pin\/[\w-]+\/?$/.test(url.pathname))
  ) {
    return url.origin + url.pathname;
  }
}

export function isPreview(value: string) {
  const url = publicURL(value);
  return (
    !!url &&
    /^(i\.pinimg\.com|mir-s3-cdn-cf\.behance\.net|mir-s3-cdn-cf\.behance\.net\.cdn\.cloudflare\.net)$/.test(
      url.hostname,
    ) &&
    /\.(jpe?g|webp|png)$/i.test(url.pathname)
  );
}

async function preview(page: string, signal: AbortSignal): Promise<Preview | null> {
  try {
    const res = await fetch(page, { signal, redirect: "error", cache: "no-store" });
    if (!res.ok || !res.headers.get("content-type")?.includes("text/html") || !res.body) return null;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let html = "";
    try {
      while (html.length < 250000 && !html.includes("</head>")) {
        const { value, done } = await reader.read();
        if (done) break;
        html += decoder.decode(value, { stream: true });
      }
    } finally {
      await reader.cancel();
    }
    for (const [tag] of html.matchAll(/<meta\s[^>]{1,4096}>/gi)) {
      if (!/(?:property|name)=["']og:image["']/i.test(tag)) continue;
      const image = tag.match(/content=["']([^"']+)["']/i)?.[1]?.replaceAll("&amp;", "&");
      if (image && isPreview(image)) return { page, image };
    }
  } catch {
    /* Sem prévia pública. */
  }
  return null;
}

async function search(theme: string) {
  const signal = AbortSignal.timeout(10000);
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    signal,
    cache: "no-store",
    headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: process.env.STORM_SEARCH_MODEL || "gpt-4.1-mini",
      store: false,
      tools: [{ type: "web_search", filters: { allowed_domains: ["behance.net", "pinterest.com"] } }],
      tool_choice: "required",
      include: ["web_search_call.action.sources"],
      max_output_tokens: 650,
      input:
        "Find 5 individual public Behance gallery projects or Pinterest pins for social media campaign design: " +
        theme +
        ". Prefer excellent typography, original composition, no 3D renders. Cite each project directly, no descriptions.",
    }),
  });
  if (!response.ok) return [];
  const { output } = await response.json();
  const pages = new Set<string>();
  for (const item of output ?? []) {
    const links =
      item.type === "web_search_call"
        ? item.action?.sources
        : item.type === "message"
          ? item.content?.flatMap((c: { annotations?: unknown[] }) => c.annotations ?? [])
          : [];
    for (const link of links ?? []) {
      const page = project(link?.url);
      if (page) pages.add(page);
    }
  }
  const results = await Promise.all([...pages].slice(0, 5).map((page) => preview(page, signal)));
  return results.filter((p): p is Preview => !!p).slice(0, 3);
}

export function research(copy: string): Promise<Preview[]> {
  if (process.env.STORM_RESEARCH === "false" || !process.env.OPENAI_API_KEY) return Promise.resolve([]);
  const theme = searchTheme(copy);
  const hit = cache.get(theme);
  if (hit && hit.until > Date.now()) return hit.task;
  const task = search(theme)
    .catch(() => [])
    .then((results) => {
      if (!results.length) cache.set(theme, { until: Date.now() + 300000, task: Promise.resolve([]) });
      return results;
    });
  cache.set(theme, { until: Date.now() + 21600000, task });
  return task;
}
