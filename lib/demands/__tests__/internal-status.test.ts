import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEMAND_AI_REVIEW_STATUS,
  isInternalDemandStatus,
  shouldMoveToAiReview,
} from "@/types/demand";
import {
  notifyWarDueDateChange,
  notifyWarStatusChange,
  warVisibleStatus,
} from "@/lib/demands/war-status-callback";
import { resolveIncomingWarStatus } from "@/lib/demands/war-status-event";

const rawPayload = { callback: { url: "https://war.test/api/webhooks/demandas/status", header: "x-api-key" } };

describe("status interno do Storm", () => {
  it("reconhece 'Revisar Artes da IA' como interno", () => {
    expect(isInternalDemandStatus(DEMAND_AI_REVIEW_STATUS)).toBe(true);
    expect(isInternalDemandStatus("Fazendo")).toBe(false);
    expect(isInternalDemandStatus(null)).toBe(false);
  });

  it("o fim da revisão só move demandas que ainda não passaram da revisão", () => {
    expect(shouldMoveToAiReview("Em Fila")).toBe(true);
    expect(shouldMoveToAiReview("Fazendo")).toBe(true);
    expect(shouldMoveToAiReview("Ajuste")).toBe(true);
    expect(shouldMoveToAiReview(null)).toBe(true);
    expect(shouldMoveToAiReview("Aprovação do Gestor")).toBe(false);
    expect(shouldMoveToAiReview("Aprovado")).toBe(false);
    expect(shouldMoveToAiReview("Concluído")).toBe(false);
    expect(shouldMoveToAiReview(DEMAND_AI_REVIEW_STATUS)).toBe(false);
  });

  it("warVisibleStatus troca o interno pelo último status do WAR", () => {
    expect(warVisibleStatus(DEMAND_AI_REVIEW_STATUS, "Fazendo")).toBe("Fazendo");
    expect(warVisibleStatus(DEMAND_AI_REVIEW_STATUS, null)).toBeNull();
    expect(warVisibleStatus("Em Fila", "Fazendo")).toBe("Em Fila");
  });
});

describe("callback do WAR", () => {
  const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("DEMANDAS_WEBHOOK_SECRET", "test-secret");
  });

  afterEach(() => {
    fetchMock.mockClear();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("não avisa o WAR quando o status é interno", async () => {
    await notifyWarStatusChange({ externalId: "ext-1", status: DEMAND_AI_REVIEW_STATUS, rawPayload });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("avisa o WAR para status normais", async () => {
    await notifyWarStatusChange({ externalId: "ext-1", status: "Aprovação do Gestor", rawPayload });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("mudança de data nunca leva o status interno", async () => {
    await notifyWarDueDateChange({
      externalId: "ext-1",
      dueDate: "2026-12-20T12:00:00.000Z",
      status: DEMAND_AI_REVIEW_STATUS,
      rawPayload,
    });
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.status).toBeUndefined();
    expect(body.dueDate).toBeTruthy();
  });
});

describe("resolveIncomingWarStatus", () => {
  it("mantém o interno quando o WAR reenvia o mesmo status", () => {
    expect(
      resolveIncomingWarStatus({
        currentStatus: DEMAND_AI_REVIEW_STATUS,
        currentWarStatus: "Fazendo",
        incoming: "Fazendo",
      })
    ).toEqual({ keep: true, warStatus: "Fazendo" });
  });

  it("aplica o status do WAR quando ele mudou de verdade", () => {
    expect(
      resolveIncomingWarStatus({
        currentStatus: DEMAND_AI_REVIEW_STATUS,
        currentWarStatus: "Fazendo",
        incoming: "Aprovação do Cliente",
      })
    ).toEqual({ keep: false });
  });

  it("conclusão/cancelamento do WAR sempre vale", () => {
    expect(
      resolveIncomingWarStatus({ currentStatus: DEMAND_AI_REVIEW_STATUS, currentWarStatus: null, incoming: "Concluído" })
    ).toEqual({ keep: false });
  });

  it("não interfere quando a demanda não está num status interno", () => {
    expect(
      resolveIncomingWarStatus({ currentStatus: "Fazendo", currentWarStatus: null, incoming: "Em Fila" })
    ).toEqual({ keep: false });
  });
});
