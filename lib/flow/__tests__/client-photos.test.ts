import { describe, expect, it } from "vitest";
import { artAsksForClientPhoto, briefAsksForClientPhoto } from "@/lib/flow/client-photo-brief";
import { mergeDemandIntoClientGraph } from "@/lib/flow/generator";
import { enrichFlowGraphWithProfile } from "@/lib/flow/enrich-graph";
import { CLIENT_PHOTO_ROLE, extractFlowJobParams } from "@/lib/flow/extract-flow-jobs";
import type { CreativeDemand } from "@/types/demand";
import type { FlowGraph } from "@/lib/flow/types";

describe("briefAsksForClientPhoto", () => {
  it.each([
    "Sugestão Visual:\nFoto do Dr. com postura acessível e profissional.",
    "Usar uma foto real do Dr. atendendo ou conversando com um paciente.",
    "Usar uma fotografia acolhedora da advogada, com o texto em destaque ao lado.",
    "Usar uma pasta de documentos e a foto do Dr. em menor proporção.",
    "Retrato da Dra. sorrindo",
    "Colocar a foto do cliente no canto",
    "Imagem da doutora em consultório",
    "Usar foto dela no escritório",
  ])("pede a foto do cliente: %s", (text) => {
    expect(briefAsksForClientPhoto(text)).toBe(true);
  });

  it.each([
    "Sugestão de imagem: pessoa olhando para baixo, expressão de preocupação.",
    "Fotografia de profissional de limpeza com equipamentos de proteção.",
    "Retrato próximo de uma pessoa adulta sorrindo com confiança.",
    "Cartão de embarque, avisos, protocolos, fotografias e recibos ajudam.",
    "“Dra., meu marido não quer assinar o divórcio. E agora?”",
    "Sem foto do Dr. nesta arte, só tipografia.",
    "Não usar foto da Dra.",
    "",
  ])("não pede: %s", (text) => {
    expect(briefAsksForClientPhoto(text)).toBe(false);
  });

  it("olha só os campos de direção visual da arte", () => {
    expect(artAsksForClientPhoto({ informacoesExtras: "", observacaoVisual: "foto do Dr. à direita" })).toBe(true);
    expect(artAsksForClientPhoto({ informacoesExtras: "Documentos sobre a mesa" })).toBe(false);
    expect(artAsksForClientPhoto(null)).toBe(false);
  });
});

const demanda = {
  id: "d1",
  client_id: "c1",
  briefing: { titulo: "Campanha", tipo: "Feed" },
  artes: [
    { headline: "Arte com o Dr.", informacoesExtras: "Sugestão Visual:\nFoto do Dr. em destaque." },
    { headline: "Arte genérica", informacoesExtras: "Pessoa preocupada lendo documentos." },
  ],
} as unknown as Pick<CreativeDemand, "id" | "client_id" | "artes" | "briefing">;

describe("Fotos do cliente no Space", () => {
  it("demanda nova: node de fotos ligado só na arte que pede a foto", () => {
    const graph = mergeDemandIntoClientGraph(null, demanda, 2);
    const fotos = graph.nodes.find((n) => n.type === "clienteFotos");
    expect(fotos).toBeDefined();
    const targets = graph.edges.filter((e) => e.source === fotos!.id).map((e) => e.target);
    expect(targets).toEqual(["arte_d1_0"]);
  });

  it("a arte ligada leva as fotos como Sujeito; a outra não", () => {
    const graph = enrichFlowGraphWithProfile(mergeDemandIntoClientGraph(null, demanda, 2), {
      logo_url: "https://cdn/logo.png",
      style_reference_urls: [],
      photo_urls: ["https://cdn/foto-1.jpg", "https://cdn/foto-2.jpg"],
    });
    const jobs = extractFlowJobParams(graph, demanda.briefing, { demandId: "d1" });
    const withPhoto = jobs.find((j) => j.art_index === 0)!;
    const without = jobs.find((j) => j.art_index === 1)!;

    expect(withPhoto.flow_references).toEqual(
      expect.arrayContaining([
        { url: "https://cdn/foto-1.jpg", role: CLIENT_PHOTO_ROLE, category: "subject" },
        { url: "https://cdn/foto-2.jpg", role: CLIENT_PHOTO_ROLE, category: "subject" },
      ])
    );
    expect(without.flow_references?.some((r) => r.url.includes("foto-"))).toBe(false);
  });

  it("foto tirada do node não volta pelo cadastro", () => {
    const base = mergeDemandIntoClientGraph(null, demanda, 2);
    const graph: FlowGraph = {
      ...base,
      nodes: base.nodes.map((n) =>
        n.type === "clienteFotos" ? { ...n, data: { ...n.data, removedUrls: ["https://cdn/foto-2.jpg"] } } : n
      ),
    };
    const enriched = enrichFlowGraphWithProfile(graph, {
      logo_url: null,
      style_reference_urls: [],
      photo_urls: ["https://cdn/foto-1.jpg", "https://cdn/foto-2.jpg"],
    });
    const fotos = enriched.nodes.find((n) => n.type === "clienteFotos");
    expect(fotos?.type === "clienteFotos" && fotos.data.photoUrls).toEqual(["https://cdn/foto-1.jpg"]);
  });

  it("Space antigo sem o node: aparece solto quando o cliente tem fotos", () => {
    const legacy: FlowGraph = {
      nodes: [
        { id: "logo", type: "clienteLogo", data: { clientId: "c1" }, position: { x: 0, y: 0 } },
        { id: "refs", type: "clienteReferencias", data: { clientId: "c1" }, position: { x: 0, y: 120 } },
      ],
      edges: [],
    };
    const withPhotos = enrichFlowGraphWithProfile(legacy, {
      logo_url: null,
      style_reference_urls: [],
      photo_urls: ["https://cdn/foto-1.jpg"],
    });
    const fotos = withPhotos.nodes.find((n) => n.type === "clienteFotos");
    expect(fotos).toBeDefined();
    expect(withPhotos.edges).toHaveLength(0);

    const noPhotos = enrichFlowGraphWithProfile(legacy, { logo_url: null, style_reference_urls: [], photo_urls: [] });
    expect(noPhotos.nodes.some((n) => n.type === "clienteFotos")).toBe(false);
  });
});
