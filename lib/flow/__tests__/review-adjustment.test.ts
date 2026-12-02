import { describe, expect, it } from "vitest";
import { applyReviewAdjustment } from "@/lib/flow/review-adjustment";
import type { FlowGraph } from "@/lib/flow/types";

const DEMAND = "d1";

function graph(): FlowGraph {
  return {
    nodes: [
      { id: "a0", type: "arte", position: { x: 0, y: 0 }, data: { demandId: DEMAND, artIndex: 0, promptText: "Headline: Oi\nCTA: Compre" } },
      { id: "a0s", type: "arte", position: { x: 0, y: 0 }, data: { demandId: DEMAND, artIndex: 0, format: "story", promptText: "story" } },
      { id: "b0", type: "arte", position: { x: 0, y: 0 }, data: { demandId: "outra", artIndex: 0, promptText: "outra demanda" } },
    ],
    edges: [],
  } as unknown as FlowGraph;
}

const text = (g: FlowGraph, id: string) =>
  (g.nodes.find((n) => n.id === id)!.data as { promptText: string }).promptText;

describe("ajuste da revisão do agente no prompt do node", () => {
  it("acrescenta a linha visível só na arte feed da demanda", () => {
    const g = applyReviewAdjustment(graph(), DEMAND, 0, "  aumente o contraste\n do CTA ")!;
    expect(text(g, "a0")).toBe("Headline: Oi\nCTA: Compre\nAjuste da revisão: aumente o contraste do CTA");
    expect(text(g, "a0s")).toBe("story");
    expect(text(g, "b0")).toBe("outra demanda");
  });

  it("um novo ajuste substitui o anterior em vez de acumular", () => {
    const once = applyReviewAdjustment(graph(), DEMAND, 0, "primeiro")!;
    const twice = applyReviewAdjustment(once, DEMAND, 0, "segundo")!;
    expect(text(twice, "a0")).toBe("Headline: Oi\nCTA: Compre\nAjuste da revisão: segundo");
  });

  it("arte inexistente retorna null", () => {
    expect(applyReviewAdjustment(graph(), DEMAND, 3, "x y z")).toBeNull();
  });
});
