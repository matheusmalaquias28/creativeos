import { afterEach, describe, expect, it, vi } from "vitest";
import { clientCodeFromPayload, formatFromSize, pieceFilename, pieceSlot } from "../naming";
import { pieceEvent, sendToBrain } from "../brain";
import { pieceIndexesOf } from "../pieces";

describe("padrão de nomes das peças", () => {
  it("lê o código do cliente do payload do War", () => {
    expect(clientCodeFromPayload({ clientCodigo: "c0412" })).toBe("C0412");
    expect(clientCodeFromPayload({ cliente: { codigo: "C0007" } })).toBe("C0007");
    expect(clientCodeFromPayload({ clientCodigo: "412" })).toBeNull();
    expect(clientCodeFromPayload(null)).toBeNull();
  });

  it("formato pelo tamanho da imagem, com o padrão do slot quando não dá para ler", () => {
    expect(formatFromSize(1080, 1350, "feed")).toBe("4x5");
    expect(formatFromSize(1080, 1080, "feed")).toBe("1x1");
    expect(formatFromSize(1080, 1920, "story")).toBe("9x16");
    expect(formatFromSize(1079, 1350, "feed")).toBe("4x5");
    expect(formatFromSize(1200, 628, "feed")).toBe("191x1");
    expect(formatFromSize(undefined, undefined, "feed")).toBe("4x5");
    expect(formatFromSize(undefined, undefined, "story")).toBe("9x16");
  });

  it("carrossel é uma peça só; cada página é um card", () => {
    expect(pieceSlot(false, 3)).toEqual({ pieceIndex: 3, card: null });
    expect(pieceSlot(true, 3)).toEqual({ pieceIndex: 1, card: 3 });
    expect(pieceIndexesOf({ id: "d", artes: [{}, {}, {}] })).toEqual([1, 2, 3]);
    expect(pieceIndexesOf({ id: "d", artes: [] })).toEqual([1]);
    expect(pieceIndexesOf({ id: "d", tipo: "arte", briefing: { tipo: "Carrossel" }, artes: [{}, {}] })).toEqual([1]);
  });

  it("monta o nome no padrão e cai no antigo sem os códigos", () => {
    const base = { format: "4x5", card: null, fallback: "criativos-cliente-feed-1.png" };
    expect(pieceFilename({ ...base, clientCode: "C0412", pieceCode: "S00873" })).toBe("C0412_S00873_4x5.png");
    expect(pieceFilename({ ...base, clientCode: "C0412", pieceCode: "S00873", card: 2 })).toBe(
      "C0412_S00873_4x5_c02.png"
    );
    expect(
      pieceFilename({ ...base, clientCode: "C0412", pieceCode: "S00873", format: "9x16", fallback: "x-story-1.jpg" })
    ).toBe("C0412_S00873_9x16.jpg");
    expect(pieceFilename({ ...base, clientCode: null, pieceCode: "S00873" })).toBe(base.fallback);
    expect(pieceFilename({ ...base, clientCode: "C0412", pieceCode: null })).toBe(base.fallback);
  });
});

describe("aviso ao Scale Brain", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const common = {
    pieceCode: "S00873",
    warClientId: "10029603590",
    clientCode: "C0412",
    demandWarId: "war-d1",
    title: "Implante",
    requestedAt: "2026-12-10T12:00:00.000Z",
  };

  it("monta o evento da peça entregue", () => {
    expect(
      pieceEvent({ ...common, status: "entregue", at: "2026-12-11T15:00:00.000Z", formats: ["4x5", "9x16"] })
    ).toEqual({
      fonte: "storm",
      tipo: "criativo.atualizado",
      id_evento: "storm-S00873-entregue-2026-12-11T15:00:00.000Z",
      cliente_id: null,
      ocorrido_em: "2026-12-11T15:00:00.000Z",
      dados: {
        codigo: "S00873",
        tipo: "arte",
        cliente_war_id: "10029603590",
        cliente_codigo: "C0412",
        demanda_war_id: "war-d1",
        titulo: "Implante",
        status: "entregue",
        pedido_em: "2026-12-10T12:00:00.000Z",
        entregue_em: "2026-12-11T15:00:00.000Z",
        formatos: ["4x5", "9x16"],
      },
    });
    expect(pieceEvent({ ...common, warClientId: null, status: "pedido", at: "x" })).toBeNull();
  });

  it("sem configuração não envia; com configuração manda com a chave; erro não lança", async () => {
    const ev = pieceEvent({ ...common, status: "pedido", at: "2026-12-10T12:00:00.000Z" });
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    await sendToBrain([ev], fetchMock as unknown as typeof fetch);
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubEnv("BRAIN_INGEST_URL", "https://brain/ingest");
    vi.stubEnv("BRAIN_INGEST_CHAVE", "chave-teste");
    await sendToBrain([ev, null], fetchMock as unknown as typeof fetch);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://brain/ingest");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer chave-teste");
    expect(JSON.parse(String(init.body)).eventos[0].id_evento).toBe("storm-S00873-pedido");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failing = vi.fn(async () => {
      throw new Error("rede fora");
    });
    await expect(sendToBrain([ev], failing as unknown as typeof fetch)).resolves.toBeUndefined();
    warn.mockRestore();
  });
});
