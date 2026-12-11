import sharp from "sharp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isPreview, research } from "../research";
import { planStorm } from "../plan";
import type { FlowJobParams } from "@/lib/flow/extract-flow-jobs";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        limit: () => q,
        order: () => q,
        abortSignal: () => ({ data: [] }),
      };
      return q;
    },
  }),
}));
beforeEach(() => {
  vi.stubEnv("OPENAI_API_KEY", "mock");
  vi.stubEnv("STORM_RESEARCH", "true");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://studio.supabase.co");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const page = "https://www.behance.net/gallery/1234/Editorial";
const image = "https://mir-s3-cdn-cf.behance.net/project_modules/123.jpg";
const pin = "https://www.pinterest.com/pin/12345/";
it("pesquisa por tema genérico, valida a origem, analisa só a prévia e guarda a fonte", async () => {
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "blue" } })
    .png()
    .toBuffer();
  let search = "",
    vision = "";
  const mock = vi.fn(async (url: string, options: RequestInit) => {
    if (url.endsWith("/responses")) {
      search = String(options.body);
      return Response.json({
        output: [
          {
            type: "web_search_call",
            action: {
              sources: [{ url: page }, { url: "https://behance.net.unknown.invalid/gallery/12/test" }],
            },
          },
          { type: "message", content: [{ annotations: [{ url: pin }] }] },
        ],
      });
    }
    if (url === page || url === pin)
      return new Response(
        '<meta content="' +
          (url === page ? image : "http://127.0.0.1/private.png") +
          '" property="og:image">',
        { headers: { "content-type": "text/html" } },
      );
    if (url === image) return new Response(new Uint8Array(png));
    if (url.endsWith("completions")) {
      vision = String(options.body);
      const proposal = {
        index: 0,
        winner: 0,
        ideas: ["Conversa com a família", "Calendário e datas", "Retrato em casa"],
        execution: "Foco à direita",
        principles: "Editorial com luz natural",
        sample: "I0",
        interpreted: [],
        layout: {
          frame: "left",
          face: "serif",
          paper: "#141B27",
          accent: "#DAC090",
          scene: "Família à mesa",
        },
      };
      return Response.json({ choices: [{ message: { content: JSON.stringify({ arts: [proposal] }) } }] });
    }
    throw new Error("URL inesperada");
  });
  vi.stubGlobal("fetch", mock);
  const job: FlowJobParams = {
    art_index: 0,
    headline: "Aposentadoria de Maria Exemplo",
    flow_references: [],
    flow_logo_url: null,
    aspect_ratio: "4:5",
    image_size: "2K",
    quality: "medium",
    model: "test",
    count: 1,
  };
  await planStorm([job], null, "demand");
  expect(search).toContain("retirement");
  expect(search).not.toContain("Maria");
  expect(vision).toContain("data:image/jpeg");
  expect(vision).not.toContain(image);
  expect(job.storm?.sourcePage).toBe(page);
  expect(job.storm?.layout?.frame).toBe("left");
  expect(job.flow_references).toHaveLength(0);
  expect(await research("INSS")).toEqual([{ page, image }]);
  expect(mock.mock.calls.map((c) => c[0])).toEqual([
    "https://api.openai.com/v1/responses",
    page,
    pin,
    image,
    "https://api.openai.com/v1/chat/completions",
  ]);
});
it("ignora bloqueios e permite desligar a pesquisa", async () => {
  const mock = vi.fn(async () => new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", mock);
  expect(await research("Contrato de trabalho")).toEqual([]);
  vi.stubEnv("STORM_RESEARCH", "false");
  expect(await research("imóvel")).toEqual([]);
  expect(mock).toHaveBeenCalledTimes(1);
  expect(isPreview("https://i.pinimg.com/path/file.png")).toBe(true);
  expect(isPreview("https://i.pinimg.com@localhost/path/file.jpg")).toBe(false);
});
