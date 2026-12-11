import sharp from "sharp";
import { afterEach, it, expect, vi } from "vitest";
import { buildSpaceRequest, type SpaceJobParams } from "../../imagegen/space-request";
import { composition } from "../compose";
import { fallback } from "../direction";

const defaults = { aspectRatio: "4:5", imageSize: "2K" };
function input(): SpaceJobParams {
  const headline = "Seu benefício foi negado?";
  const subheadline = "Entenda quais são os próximos passos.";
  return {
    headline,
    subheadline,
    cta: "Saiba mais",
    prompt_text: "Headline: " + headline + "\nSubheadline: " + subheadline + "\nCTA: Saiba mais",
    storm: {
      ...fallback("studio", 1),
      layout: {
        frame: "bottom",
        paper: "#102738",
        accent: "#E5BD94",
        face: "serif",
        scene: "Pessoa lendo uma carta em casa.",
      },
    },
  };
}
afterEach(() => vi.unstubAllEnvs());
it.each(["left", "right", "top", "bottom", "poster"] as const)(
  "renderiza a copy em %s sem pedir texto ao gerador",
  async (frame) => {
    const p = input();
    const layout = p.storm!.layout!;
    layout.frame = frame;
    if (frame === "left") layout.face = "sans";
    if (frame === "top") layout.face = "condensed";
    const art = await composition(p, buildSpaceRequest(p, defaults));
    expect(art).toBeTruthy();
    expect(art!.prompt).not.toContain(p.headline);
    const bg = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#86ADA8" } })
      .png()
      .toBuffer();
    const { raw, final } = await art!.render(bg);
    expect(raw.equals(final)).toBe(true);
    expect(await sharp(final).metadata()).toMatchObject({ width: 1080, height: 1350 });
    const stats = await sharp(final).stats();
    expect(stats.channels[0].max).toBe(255);
    if (process.env.STORM_TEST_PREVIEW)
      await sharp(final)
        .resize(360)
        .toFile(process.env.STORM_TEST_PREVIEW + "/" + frame + ".png");
  },
);
it("usa o arquivo original da logo, separando o resultado sem logo", async () => {
  const p = input();
  p.flow_logo_url =
    "data:image/png;base64," +
    (
      await sharp(
        Buffer.from('<svg width="120" height="64"><circle cx="60" cy="32" r="26" fill="red"/></svg>'),
      )
        .png()
        .toBuffer()
    ).toString("base64");
  p.logo_position = "bottom-right";
  p.flow_references = [{ category: "subject", url: "real-photo", role: "manter a pessoa" }];
  const art = await composition(p, buildSpaceRequest(p, defaults));
  expect(art?.refs.map((r) => r.url)).toEqual(["real-photo"]);
  const bg = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#888888" } })
    .png()
    .toBuffer();
  const { raw, final } = await art!.render(bg);
  expect(raw.equals(final)).toBe(false);
  const color = await sharp(final)
    .extract({ left: 990, top: 1253, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer();
  expect([...color]).toEqual([255, 0, 0]);
});
it("mantém o gerador integral quando faltam glifos, há instrução especial ou texto fora do limite", async () => {
  const p = input();
  for (const change of [
    { headline: "A".repeat(200) },
    { headline: "🧾", prompt_text: "Headline: 🧾" },
    { prompt_text: "Instrução livre" },
    { informacoesExtras: "Inserir telefone" },
    { skip_logo: true },
  ]) {
    const job = { ...p, ...change };
    expect(await composition(job, buildSpaceRequest(job, defaults))).toBeNull();
  }
  vi.stubEnv("STORM_COMPOSE", "false");
  expect(await composition(p, buildSpaceRequest(p, defaults))).toBeNull();
});
