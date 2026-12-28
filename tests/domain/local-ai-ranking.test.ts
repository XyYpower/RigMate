import { describe, expect, it } from "vitest";
import { budgetTargetTiers } from "@/domain/design/budget-tiers";
import { rankCandidates, type RankedCandidate } from "@/domain/catalog/ranking";
import { selectPlaybookGuidance } from "@/domain/design/playbook";
import { structuredIntentSchema } from "@/contracts/design";

describe("10K local-AI deployment calibration & budget-aware ranking", () => {
  const intent10kAi = structuredIntentSchema.parse({
    rawPrompt: "预算1w，跑本地部署大模型，外观没要求",
    region: "中国大陆",
    budgetCents: 1_000_000,
    useCases: ["AI 本地部署"],
    appearance: [],
    constraints: ["外观无要求"],
    existingParts: [],
  });

  it("calibrates 10K AI 本地部署 targets to RTX 5060 Ti 16GB (tier 6) and 64GB RAM (tier 7)", () => {
    const targets = budgetTargetTiers(intent10kAi);
    expect(targets).toMatchObject({ gpu: 6, cpu: 5, ram: 7 });
  });

  it("ranks 16GB NVIDIA GPU above 8GB and AMD cards for local AI", () => {
    const gpus: RankedCandidate[] = [
      {
        id: "gpu-5060ti-8",
        category: "gpu",
        name: "ASUS RTX 5060 Ti 8GB",
        aliases: [],
        spec: { gpuChip: "RTX 5060 Ti 8GB", vramGb: 8, tier: 6, perfScore: 60 },
        qualityStatus: "supported",
        manufacturer: "ASUS",
      },
      {
        id: "gpu-rx9070-16",
        category: "gpu",
        name: "Sapphire RX 9070 16GB",
        aliases: [],
        spec: { gpuChip: "RX 9070", vramGb: 16, tier: 7, perfScore: 70 },
        qualityStatus: "supported",
        manufacturer: "Sapphire",
      },
      {
        id: "gpu-5060ti-16",
        category: "gpu",
        name: "ASUS RTX 5060 Ti 16GB",
        aliases: [],
        spec: { gpuChip: "RTX 5060 Ti 16GB", vramGb: 16, tier: 6, perfScore: 62 },
        qualityStatus: "supported",
        manufacturer: "ASUS",
      },
    ];
    const ranked = rankCandidates(gpus, intent10kAi);
    expect(ranked[0]?.canonicalId).toBe("gpu-5060ti-16");
    expect(ranked[ranked.length - 1]?.canonicalId).toBe("gpu-5060ti-8");
  });

  it("ranks 64GB RAM above 32GB, Gold 750W PSU above Titanium 1000W, and B850 above Z890 on 10K", () => {
    const rams: RankedCandidate[] = [
      {
        id: "ram-32",
        category: "ram",
        name: "Kingston DDR5-6000 32GB",
        aliases: [],
        spec: { ddrType: "DDR5", capacityGb: 32, tier: 6, perfScore: 50 },
        qualityStatus: "supported",
        manufacturer: "Kingston",
      },
      {
        id: "ram-64",
        category: "ram",
        name: "Kingston DDR5-6000 64GB",
        aliases: [],
        spec: { ddrType: "DDR5", capacityGb: 64, tier: 7, perfScore: 52 },
        qualityStatus: "supported",
        manufacturer: "Kingston",
      },
    ];
    expect(rankCandidates(rams, intent10kAi)[0]?.canonicalId).toBe("ram-64");

    const psus: RankedCandidate[] = [
      {
        id: "psu-tx1000",
        category: "psu",
        name: "Seasonic PRIME TX-1000 Titanium",
        aliases: [],
        spec: { ratedWatts: 1000, rating: "80PLUS 钛金", perfScore: 98 },
        qualityStatus: "supported",
        manufacturer: "Seasonic",
      },
      {
        id: "psu-gx750",
        category: "psu",
        name: "Seasonic FOCUS GX-750 Gold",
        aliases: [],
        spec: { ratedWatts: 750, rating: "80PLUS 金牌", perfScore: 80 },
        qualityStatus: "supported",
        manufacturer: "Seasonic",
      },
    ];
    expect(rankCandidates(psus, intent10kAi)[0]?.canonicalId).toBe("psu-gx750");

    const mbs: RankedCandidate[] = [
      {
        id: "mb-z890",
        category: "motherboard",
        name: "ASUS PRIME Z890M-PLUS",
        aliases: [],
        spec: { chipset: "Z890", ramType: "DDR5", tier: 5, perfScore: 64 },
        qualityStatus: "supported",
        manufacturer: "ASUS",
      },
      {
        id: "mb-b850",
        category: "motherboard",
        name: "ASUS TUF B850M-PLUS",
        aliases: [],
        spec: { chipset: "B850", ramType: "DDR5", tier: 5, perfScore: 60 },
        qualityStatus: "supported",
        manufacturer: "ASUS",
      },
    ];
    expect(rankCandidates(mbs, intent10kAi)[0]?.canonicalId).toBe("mb-b850");
  });

  it("inherits chip tier even when BuildCores writes '16 GB' with a space", () => {
    const gpus: RankedCandidate[] = [
      {
        id: "ref-5060ti-16",
        category: "gpu",
        name: "NVIDIA RTX 5060 Ti 16GB",
        aliases: [],
        spec: { gpuChip: "RTX 5060 Ti 16GB", vramGb: 16, tier: 6, perfScore: 60 },
        qualityStatus: "supported",
        manufacturer: "NVIDIA",
      },
      {
        id: "aib-5060ti-16",
        category: "gpu",
        name: "ASUS TUF Gaming GeForce RTX 5060 Ti 16GB GDDR7",
        aliases: [],
        spec: { gpuChip: "RTX 5060 Ti 16 GB", vramGb: 16 },
        qualityStatus: "supported",
        manufacturer: "ASUS",
      },
    ];
    const ranked = rankCandidates(gpus, intent10kAi);
    const aib = ranked.find((r) => r.canonicalId === "aib-5060ti-16");
    expect(aib?.effectiveTier).toBe(6);
  });

  it("injects dedicated local-AI guidance card in playbook", () => {
    const cards = selectPlaybookGuidance(intent10kAi);
    expect(cards.some((c) => c.includes("AI 本地部署场景") && c.includes("RTX 5060 Ti 16GB") && c.includes("64GB"))).toBe(true);
  });
});
