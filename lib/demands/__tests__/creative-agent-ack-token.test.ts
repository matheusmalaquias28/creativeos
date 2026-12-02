import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  creativeAgentAckToken,
  verifyCreativeAgentAckToken,
} from "@/lib/demands/creative-agent-webhook";

const DEMAND = "11111111-1111-4111-8111-111111111111";
const DELIVERY = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

describe("token da ackUrl do agente", () => {
  const original = process.env.OPENBOT_CREATIVE_DEMAND_WEBHOOK_SECRET;
  beforeEach(() => {
    process.env.OPENBOT_CREATIVE_DEMAND_WEBHOOK_SECRET = "segredo-de-teste";
  });
  afterEach(() => {
    process.env.OPENBOT_CREATIVE_DEMAND_WEBHOOK_SECRET = original;
  });

  it("aceita o token da própria demanda + entrega", () => {
    const token = creativeAgentAckToken(DEMAND, DELIVERY)!;
    expect(verifyCreativeAgentAckToken(DEMAND, DELIVERY, token)).toBe(true);
  });

  it("recusa token de outra entrega ou demanda", () => {
    const token = creativeAgentAckToken(DEMAND, DELIVERY)!;
    expect(verifyCreativeAgentAckToken(DEMAND, OTHER, token)).toBe(false);
    expect(verifyCreativeAgentAckToken(OTHER, DELIVERY, token)).toBe(false);
    expect(verifyCreativeAgentAckToken(DEMAND, DELIVERY, "abc")).toBe(false);
  });

  it("sem segredo configurado, nada é aceito", () => {
    delete process.env.OPENBOT_CREATIVE_DEMAND_WEBHOOK_SECRET;
    expect(creativeAgentAckToken(DEMAND, DELIVERY)).toBeNull();
    expect(verifyCreativeAgentAckToken(DEMAND, DELIVERY, "x".repeat(64))).toBe(false);
  });
});
