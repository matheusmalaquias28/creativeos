import { openSync, type Font } from "fontkit";
import path from "node:path";
import sharp from "sharp";
import { prepareLogo } from "../imagegen/brand-logo";
import { buildLogoDirective } from "@/lib/flow/logo-directive";
import type { SpaceJobParams, SpaceRequest } from "../imagegen/space-request";
import { urlToInlineDataPart } from "../imagegen/storage-refs";

const files = {
  serif: "instrument-serif/InstrumentSerif-Regular",
  sans: "poppins/Poppins-700",
  condensed: "bebas-neue/BebasNeue-400",
  body: "poppins/Poppins-500",
};
const fonts = new Map<string, Font>();
function font(face: keyof typeof files) {
  if (!fonts.has(face)) {
    const f = openSync(path.join(process.cwd(), "lib/design/fonts", files[face] + ".woff2"));
    if (!("layout" in f)) throw new Error("Fonte indisponível");
    fonts.set(face, f);
  }
  return fonts.get(face)!;
}

// As medidas e os contornos vêm do mesmo arquivo, inclusive para acentos e kerning.
function typeset(text: string, face: Font, width: number, size: number) {
  const scale = size / face.unitsPerEm;
  const lines: string[] = [];
  let line = "";
  for (const word of text.trim().normalize().split(/\s+/)) {
    const candidate = line ? line + " " + word : word;
    if (face.layout(candidate).advanceWidth * scale <= width) line = candidate;
    else {
      if (!line || face.layout(word).advanceWidth * scale > width) return null;
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  let height = 0,
    widest = 0,
    shapes = "";
  for (const row of lines) {
    const run = face.layout(row);
    if (run.glyphs.some((g) => !g.id)) return null;
    const { minX, maxX, minY, maxY } = run.bbox;
    const extent = (maxX - minX) * scale;
    if (!Number.isFinite(extent) || extent > width) return null;
    widest = Math.max(widest, extent);
    let x = -minX;
    shapes +=
      '<g transform="translate(0 ' + (height + maxY * scale) + ") scale(" + scale + " " + -scale + ')">';
    run.glyphs.forEach((g, i) => {
      const p = run.positions[i];
      shapes +=
        '<path transform="translate(' + (x + p.xOffset) + " " + p.yOffset + ')" d="' + g.path.toSVG() + '"/>';
      x += p.xAdvance;
    });
    shapes += "</g>";
    height += (maxY - minY) * scale + size * 0.22;
  }
  return {
    width: widest,
    height: height - size * 0.22,
    draw: (x: number, y: number, fill: string) =>
      '<g fill="' + fill + '" transform="translate(' + x + " " + y + ')">' + shapes + "</g>",
  };
}

function luminance(hex: string) {
  return [1, 3, 5].reduce((sum, i, j) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return sum + [0.2126, 0.7152, 0.0722][j] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
}
function ink(color: string) {
  return luminance(color) > 0.179 ? "#000000" : "#ffffff";
}
function align(pos: string | undefined | null, w: number) {
  return pos?.endsWith("left") ? 64 : pos?.endsWith("right") ? 1016 - w : (1080 - w) / 2;
}
function rect(x: number, y: number, w: number, h: number, fill: string, r = 0) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`;
}

const focus = {
  left: "lado direito, x=77%, y=45%",
  right: "lado esquerdo, x=23%, y=45%",
  top: "metade inferior, x=50%, y=70%",
  bottom: "metade superior, x=50%, y=28%",
  poster: "terço superior, x=50%, y=30%",
};

function structured(p: SpaceJobParams) {
  if (
    !p.headline?.trim() ||
    p.skip_logo ||
    p.fanout_reference_urls?.length ||
    p.headline.length > 150 ||
    (p.subheadline?.length ?? 0) > 200 ||
    (p.cta?.length ?? 0) > 65
  )
    return false;
  if (
    p.logo_directive &&
    p.logo_directive !== buildLogoDirective(p.logo_position ?? undefined, p.logo_size ?? undefined)
  )
    return false;
  const labels = new Set<string>();
  for (const line of p.prompt_text?.split("\n") ?? []) {
    if (!line.trim()) continue;
    const match = line.trim().match(/^(Headline|Subheadline|CTA):\s*(.*)$/i);
    if (match) {
      const key = match[1].toLowerCase() as "headline" | "subheadline" | "cta";
      if (labels.has(key) || p[key]?.trim() !== match[2].trim()) return false;
      labels.add(key);
    } else if (!/^(Identidade da marca:|[^:]{1,65} — |Extras:)/i.test(line.trim())) return false;
  }
  // Campos extras que pedem texto adicional ou instruções especiais ficam no gerador integral.
  return !/texto|escreva|rodapé|assinatura|telefone|contato|fonte|tipografia|frase|selo|título|@|https?:|["“”]/i.test(
    p.informacoesExtras ?? "",
  );
}

async function logoAsset(url: string, size: string | null | undefined) {
  const part = await urlToInlineDataPart(url);
  const clean = await prepareLogo(Buffer.from(part.inlineData.data, "base64"));
  const { data, info } = await sharp(clean)
    .resize(size === "large" ? 300 : size === "medium" ? 232 : 172, 86, { fit: "inside" })
    .png()
    .toBuffer({ resolveWithObject: true });
  const pixels = await sharp(data).ensureAlpha().raw().toBuffer();
  let sum = 0,
    total = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    sum += pixels[i + 3] * (pixels[i] * 0.213 + pixels[i + 1] * 0.715 + pixels[i + 2] * 0.072);
    total += pixels[i + 3];
  }
  return { data: clean, width: info.width, height: info.height, light: sum / total > 145 };
}

export async function composition(p: SpaceJobParams, space: SpaceRequest) {
  const layout = p.storm?.layout;
  if (!layout || process.env.STORM_COMPOSE === "false" || !structured(p)) return null;
  const { frame, face, scene } = layout;
  const [a, b] = space.aspectRatio.split(":").map(Number);
  const h = Math.round((1080 * b) / a);
  if (!Number.isFinite(h) || h < 1080 || h > 1620) return null;
  const side = frame === "left" || frame === "right";
  const paper = layout.paper,
    color = ink(paper);
  const contrast =
    (Math.max(luminance(paper), luminance(layout.accent)) + 0.05) /
    (Math.min(luminance(paper), luminance(layout.accent)) + 0.05);
  const accent = contrast < 2.2 ? color : layout.accent;
  const bottomLogo = space.logoUrl && p.logo_position?.startsWith("bottom");
  const top = space.logoUrl && !bottomLogo ? 174 : 72;
  const cta = p.cta?.trim() ? typeset(p.cta, font("body"), 830, 34) : null;
  if (p.cta && (!cta || cta.height > 85)) return null;
  const ctaY = h - (bottomLogo ? 182 : 64) - (cta ? cta.height + 52 : 0);
  const base = ctaY - (cta ? 54 : 0);
  const width = side ? 480 : 952;
  const x = frame === "right" ? 536 : 64;
  const yMin = side || frame === "top" ? top : Math.max(top, h * 0.43);
  const yMax = frame === "top" ? Math.min(h * 0.51, base) : base;
  let typography = "",
    edge = 0;
  for (let size = side ? 98 : 130; size >= 50; size -= 4) {
    const title = typeset(p.headline!, font(face), width, size);
    const body = p.subheadline?.trim()
      ? typeset(p.subheadline, font("body"), width, Math.max(31, Math.min(42, size * 0.42)))
      : null;
    if (!title || (p.subheadline && !body)) continue;
    const total = title.height + (body ? body.height + 34 : 0) + 34;
    if (total > yMax - yMin) continue;
    const y = side ? yMin + (yMax - yMin - total) / 2 : frame === "top" ? yMin : yMax - total;
    edge = frame === "top" ? y + total + 52 : y - 54;
    typography =
      (face === "condensed"
        ? rect(x, y, width, 3, accent)
        : face === "sans"
          ? rect(x, y, 88, 7, accent)
          : "") +
      title.draw(x, y + 34, color) +
      (body?.draw(x, y + 68 + title.height, color) ?? "");
    break;
  }
  if (!typography) return null;
  const logo = space.logoUrl ? await logoAsset(space.logoUrl, p.logo_size) : null;
  const refs = space.references.filter((r) => r.kind !== "logo");
  const prompt = [
    "Gere somente a fotografia ou ilustração de fundo em sangria total. Sem texto, letras, números, marcas, botões, molduras, logo ou diagramação. A montagem será feita depois.",
    scene,
    "Concentre TODOS os elementos essenciais, inclusive o rosto inteiro, no " +
      focus[frame] +
      ". Mantenha o resto da cena contínuo, simples e pouco contrastado. Luz natural e anatomia realista. Sem clichês jurídicos ou ícones 3D.",
    ...refs.map((r, i) => `Imagem ${i + 1}: ${r.intent}`),
  ].join("\n");
  async function render(background: Buffer) {
    const meta = await sharp(background).metadata();
    if (!meta.width || !meta.height) throw new Error("Fundo inválido");
    const w = meta.width,
      height = meta.height;
    const svg = (body: string) =>
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 ${h}" width="${w}" height="${height}" preserveAspectRatio="none">${body}</svg>`,
      );
    let panel = side
      ? rect(frame === "right" ? 472 : 0, 0, 608, h, paper)
      : frame === "top"
        ? rect(0, 0, 1080, edge, paper)
        : rect(0, edge, 1080, h - edge, paper);
    if (frame === "poster")
      panel =
        `<defs><linearGradient id="shade" x2="0%" y2="100%"><stop offset="0%" stop-color="${paper}" stop-opacity="0"/><stop offset="100%" stop-color="${paper}"/></linearGradient></defs>` +
        rect(0, edge - h * 0.24, 1080, h * 0.24 + 1, "url(#shade)") +
        rect(0, edge, 1080, h - edge, paper);
    if (cta) {
      const bx = align(p.cta_position, cta.width + 82);
      panel +=
        rect(bx, ctaY, cta.width + 82, cta.height + 52, accent, 14) +
        cta.draw(bx + 41, ctaY + 26, ink(accent));
    }
    const raw = await sharp(background)
      .composite([{ input: svg(panel + typography) }])
      .png()
      .toBuffer();
    if (!logo) return { raw, final: raw };
    const lx = align(p.logo_position ?? "top-left", logo.width),
      ly = bottomLogo ? h - 97 - logo.height / 2 : 88 - logo.height / 2;
    const onPanel = side
      ? frame === "left"
        ? lx + logo.width < 590
        : lx > 490
      : frame === "top"
        ? !bottomLogo
        : bottomLogo;
    const backing =
      onPanel && logo.light === (color === "#ffffff")
        ? ""
        : rect(lx - 18, ly - 13, logo.width + 36, logo.height + 26, logo.light ? "#11151c" : "#ffffff", 10);
    const asset = await sharp(logo.data)
      .resize(
        Math.max(1, Math.round((logo.width * w) / 1080)),
        Math.max(1, Math.round((logo.height * height) / h)),
        { fit: "inside" },
      )
      .png()
      .toBuffer();
    const final = await sharp(raw)
      .composite([
        { input: svg(backing) },
        { input: asset, left: Math.round((lx * w) / 1080), top: Math.round((ly * height) / h) },
      ])
      .png()
      .toBuffer();
    return { raw, final };
  }
  return { prompt, refs, render };
}
