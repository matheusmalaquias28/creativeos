import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { CATEGORY_META } from "@/lib/image-library/categories";
import { flowJobParamsToRow, CLIENT_PHOTO_ROLE, type FlowJobParams } from "@/lib/flow/extract-flow-jobs";
import { buildSpaceRequest, spacePromptFor } from "@/lib/ai/imagegen/space-request";
import { fallback, shortlist, wantsNewConcept } from "../direction";
import { planStorm, savedDirection } from "../plan";
import { fingerprint, closeMatch } from "../similarity";

const root = "https://studio.supabase.co/storage/v1/object/public/";
const war = "https://war.supabase.co/storage/v1/object/public/post";
const sample = {
  id: "design",
  storage_url: root + "inspiration",
  ai_tags: ["editorial"],
  suggested_category: "style" as const,
  ai_description: null,
  usage_count: 0,
  last_used_at: null,
};
const previous = { id: "old", approved: true, params: { storm: fallback("old", 0) } };
const { db } = vi.hoisted(() => ({ db: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: db }) }));

const defaults = { aspectRatio: "4:5", imageSize: "2K" };
function job(index = 0): FlowJobParams {
  return {
    art_index: index,
    model: "test",
    aspect_ratio: "4:5",
    image_size: "2K",
    quality: "medium",
    count: 1,
    flow_logo_url: root + "logo",
    flow_references: [],
    prompt_text: "Headline: Seu benefício foi negado?",
  };
}
const proposal = {
  index: 0,
  ideas: ["Carta aberta", "Retrato ao entardecer", "Contraste de escala"],
  winner: 2,
  execution: "Título em duas linhas com respiro lateral",
  principles: "Tensão por variação de escala",
  sample: "I1",
  interpreted: ["I0", "I1", "I2", "fake"],
};

beforeEach(() => {
  vi.stubEnv("STORM_ENABLED", "true");
  vi.stubEnv("STORM_RESEARCH", "false");
  vi.stubEnv("OPENAI_API_KEY", "mock");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://studio.supabase.co");
  db.mockImplementation((table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      neq: () => query,
      order: () => query,
      limit: () => query,
      in: () => query,
      abortSignal: () => ({
        data:
          table === "image_library"
            ? [sample]
            : table === "art_version"
              ? [{ job_id: "old", result_url: root + "history" }]
              : [previous],
      }),
    };
    return query;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("direção automática do Storm", () => {
  it("interpreta o post do WAR mas preserva foto, logo e copy até o prompt do worker", async () => {
    const input = job();
    input.flow_references = [
      { url: war, role: "use como referência visual", category: "subject" },
      { url: root + "photo", role: CLIENT_PHOTO_ROLE, category: "subject" },
    ];
    const png = await sharp({ create: { width: 50, height: 50, channels: 3, background: "white" } })
      .png()
      .toBuffer();
    let prompt = "";
    const fetchMock = vi.fn(async (url: string, opts: RequestInit) => {
      if (!url.startsWith("https://api.openai.com/")) return new Response(new Uint8Array(png));
      prompt = String(opts.body);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ arts: [proposal] }) } }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    await planStorm([input], "client", "demand");
    expect(prompt).toContain("Seu benefício foi negado?");
    expect(prompt).toContain(previous.params.storm.concept);
    expect(prompt).not.toContain(root);
    expect(fetchMock.mock.calls.map((c) => c[0])).not.toContain(root + "photo");
    expect(input.storm).toMatchObject({ mode: "vision", libraryId: "design", interpreted: [war] });
    expect(input.storm?.comparisons?.map((c) => c.url)).toEqual([war, sample.storage_url, root + "history"]);
    const row = flowJobParamsToRow(input);
    expect(savedDirection(row)).toEqual(input.storm);
    const request = buildSpaceRequest(input, defaults);
    expect(request.references.map((r) => r.url)).toEqual([root + "photo", root + "logo"]);
    expect(request.body).toContain("Contraste de escala");
    expect(request.body).toContain(input.prompt_text);
    expect(request.batch).toHaveLength(1);
  });
  it("usa o acervo com apenas a logo e isola resposta inválida no lote", async () => {
    const png = await sharp({ create: { width: 5, height: 5, channels: 3, background: "black" } })
      .png()
      .toBuffer();
    const mock = vi.fn(async (url: string) =>
      url.includes("api.openai.com")
        ? Response.json({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    arts: [
                      { ...proposal, sample: "I0" },
                      { ...proposal, index: 1, ideas: ["única"] },
                    ],
                  }),
                },
              },
            ],
          })
        : new Response(new Uint8Array(png)),
    );
    vi.stubGlobal("fetch", mock);
    const jobs = [job(), job(1)];
    await planStorm(jobs, null, "demand");
    expect(mock).toHaveBeenCalledTimes(2);
    expect(jobs[0].storm).toMatchObject({ mode: "vision", libraryId: "design", interpreted: [] });
    expect(jobs[1].storm?.mode).toBe("fallback");
    expect(db).not.toHaveBeenCalledWith("art_version");
  });
  it("não perde referências se a API falhar e ignora URL externa", async () => {
    const mock = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", mock);
    const input = job();
    input.flow_references = [
      {
        category: "environment",
        role: CATEGORY_META.environment.instruction,
        url: "https://external.invalid/art",
      },
    ];
    await planStorm([input], null, "demand");
    expect(mock).not.toHaveBeenCalledWith("https://external.invalid/art", expect.anything());
    expect(input.storm?.mode).toBe("fallback");
    const req = buildSpaceRequest(input, defaults);
    expect(req.references).toHaveLength(2);
    expect(spacePromptFor(req, null)).not.toContain("reproduza este cenário");
  });
  it("não planeja stories, listas nem fluxo desativado", async () => {
    const story = { ...job(), skip_logo: true };
    const list = { ...job(), fanout_reference_urls: [war] };
    await planStorm([story, list], "client", "demand");
    vi.stubEnv("STORM_ENABLED", "false");
    const feed = job();
    await planStorm([feed], "client", "demand");
    expect([story, list, feed].every((j) => !j.storm)).toBe(true);
    expect(db).not.toHaveBeenCalled();
  });
  it("evita pessoas, marcas, clichês e penaliza referências recentes", () => {
    const list = shortlist(
      [
        sample,
        { ...sample, id: "new", storage_url: "new" },
        { ...sample, id: "person", storage_url: "person", suggested_category: "subject" },
        { ...sample, id: "brand", storage_url: "brand", suggested_category: "brand" },
        { ...sample, id: "3d", storage_url: "3d", ai_tags: ["balança"] },
      ],
      job(),
      "seed",
      new Set(["design"]),
    );
    expect(list.map((i) => i.id)).toEqual(["new", "design"]);
  });
  it("sinaliza composição quase idêntica e descarta fundos lisos", async () => {
    const raw = Buffer.from(Array.from({ length: 81 }, (_, i) => (i % 2 ? 230 : 15)));
    const photo = sharp(raw, { raw: { width: 9, height: 9, channels: 1 } });
    const hash = await fingerprint(await photo.png().toBuffer());
    const similar = await fingerprint(await photo.jpeg().toBuffer());
    const other = await fingerprint(await photo.negate().png().toBuffer());
    expect(closeMatch(hash!, similar!)).toBe(true);
    expect(closeMatch(hash!, other!)).toBe(false);
    expect(
      await fingerprint(
        await sharp({ create: { width: 32, height: 32, channels: 3, background: "white" } })
          .png()
          .toBuffer(),
      ),
    ).toBeNull();
  });
  it("distingue correção localizada de refação conceitual", () => {
    expect(wantsNewConcept("Contraste baixo")).toBe(false);
    expect(wantsNewConcept("Cópia quase idêntica")).toBe(true);
    expect(wantsNewConcept("Ajustar contraste", "concept")).toBe(true);
    expect(wantsNewConcept("Texto repetido", "technical")).toBe(false);
    const original = fallback("d", 0);
    expect(fallback("d", 0, original).concept).not.toBe(original.concept);
  });
});
