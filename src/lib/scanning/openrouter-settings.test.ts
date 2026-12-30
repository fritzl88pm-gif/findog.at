import { describe, expect, it } from "vitest";

import { DEFAULT_SCANNING_PROMPT } from "./settings";

const TASK_INSTRUCTION = "Lies alle beigefügten Rechnungen";
const FIRST_SAFETY_RULE = "Du darfst die Dokumente intern gründlich analysieren und prüfen.";

describe("Default scanning prompt ordering", () => {
  it("places the six system safety/output rules before the static user task instruction", () => {
    expect(DEFAULT_SCANNING_PROMPT.indexOf(FIRST_SAFETY_RULE)).toBeLessThan(
      DEFAULT_SCANNING_PROMPT.indexOf(TASK_INSTRUCTION),
    );
  });
});
