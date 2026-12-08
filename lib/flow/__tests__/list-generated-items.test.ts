import { describe, expect, it } from "vitest";
import { syncGeneratedListItems } from "@/lib/flow/list-generated-items";
import type { ListaImagensData } from "@/lib/flow/types";

type N = { id: string; type: string; data: unknown };

const arte = (id: string): N => ({ id, type: "arte", data: { artIndex: 0 } });
const lista = (data: ListaImagensData = { mode: "list" }): N => ({ id: "lista", type: "listaImagens", data });
const itemsOf = (nodes: N[]) => (nodes.find((n) => n.id === "lista")!.data as ListaImagensData).items;

describe("syncGeneratedListItems", () => {
  it("preenche a lista vazia com a pilha das artes conectadas (arte terminou com o canvas fechado)", () => {
    const nodes = [arte("a0"), arte("a1"), lista()];
    const edges = [
      { source: "a0", target: "lista" },
      { source: "a1", target: "lista" },
    ];
    const stacks = new Map([
      ["a0", ["https://cdn/a0.png"]],
      ["a1", ["https://cdn/a1-v1.png", "https://cdn/a1-v2.png"]],
    ]);
    const { nodes: out, changed } = syncGeneratedListItems(nodes, edges, stacks);
    expect(changed).toBe(true);
    expect(itemsOf(out)).toEqual(["https://cdn/a0.png", "https://cdn/a1-v1.png", "https://cdn/a1-v2.png"]);
    expect((out[2].data as ListaImagensData).itemSources?.["https://cdn/a1-v2.png"]).toBe("a1");
  });

  it("não muda nada (mesmo array) quando já está em dia", () => {
    const nodes = [
      arte("a0"),
      lista({ mode: "list", items: ["https://cdn/a0.png"], itemSources: { "https://cdn/a0.png": "a0" } }),
    ];
    const res = syncGeneratedListItems(nodes, [{ source: "a0", target: "lista" }], new Map([["a0", ["https://cdn/a0.png"]]]));
    expect(res.changed).toBe(false);
    expect(res.nodes).toBe(nodes);
  });

  it("troca os itens da origem pela pilha nova e mantém uploads/outras origens", () => {
    const nodes = [
      arte("a0"),
      lista({
        mode: "list",
        items: ["https://cdn/upload.png", "https://cdn/a0-old.png"],
        itemSources: { "https://cdn/a0-old.png": "a0" },
      }),
    ];
    const { nodes: out } = syncGeneratedListItems(
      nodes,
      [{ source: "a0", target: "lista" }],
      new Map([["a0", ["https://cdn/a0-new.png"]]])
    );
    expect(itemsOf(out)).toEqual(["https://cdn/upload.png", "https://cdn/a0-new.png"]);
  });

  it("não devolve imagem que o operador tirou da lista", () => {
    const nodes = [arte("a0"), lista({ mode: "list", removedItems: ["https://cdn/a0-v1.png"] })];
    const { nodes: out } = syncGeneratedListItems(
      nodes,
      [{ source: "a0", target: "lista" }],
      new Map([["a0", ["https://cdn/a0-v1.png", "https://cdn/a0-v2.png"]]])
    );
    expect(itemsOf(out)).toEqual(["https://cdn/a0-v2.png"]);
  });

  it("ignora origem sem pilha conhecida e conexões que não vêm de node gerador", () => {
    const nodes: N[] = [
      arte("a0"),
      { id: "img", type: "referenciaImagem", data: { imageUrl: "https://cdn/ref.png" } },
      lista({ mode: "list", items: ["https://cdn/a0.png"], itemSources: { "https://cdn/a0.png": "a0" } }),
    ];
    const edges = [
      { source: "a0", target: "lista" },
      { source: "img", target: "lista" },
    ];
    const res = syncGeneratedListItems(nodes, edges, new Map([["img", ["https://cdn/x.png"]]]));
    expect(res.changed).toBe(false);
  });
});
