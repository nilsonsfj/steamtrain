import { describe, expect, it } from "vitest";
import {
  parseOpencodeModelsPlain,
  parseOpencodeModelsVerbose,
} from "../src/agents/opencode-variants";

const SAMPLE = `opencode-go/deepseek-v4-flash
{
  "id": "deepseek-v4-flash",
  "providerID": "opencode-go",
  "name": "DeepSeek V4 Flash",
  "variants": {
    "low": { "reasoningEffort": "low" },
    "high": { "reasoningEffort": "high" },
    "max": { "reasoningEffort": "max" }
  }
}
opencode-go/glm-5
{
  "id": "glm-5",
  "providerID": "opencode-go",
  "name": "GLM-5",
  "variants": {}
}
opencode/gpt-5.4-mini
{
  "id": "gpt-5.4-mini",
  "providerID": "opencode",
  "name": "GPT 5.4 Mini",
  "variants": {
    "none": { "reasoningEffort": "none" },
    "high": { "reasoningEffort": "high" },
    "xhigh": { "reasoningEffort": "xhigh" }
  }
}
`;

describe("parseOpencodeModelsVerbose", () => {
  it("extracts name and sorted variant keys per provider/model id", () => {
    const parsed = parseOpencodeModelsVerbose(SAMPLE);
    expect(parsed.get("opencode-go/deepseek-v4-flash")).toEqual({
      name: "DeepSeek V4 Flash",
      efforts: ["low", "high", "max"],
    });
    expect(parsed.get("opencode-go/glm-5")).toEqual({
      name: "GLM-5",
      efforts: [],
    });
    expect(parsed.get("opencode/gpt-5.4-mini")).toEqual({
      name: "GPT 5.4 Mini",
      efforts: ["none", "high", "xhigh"],
    });
  });

  it("parses plain `opencode models` output from OpenCode 2.x", () => {
    const parsed = parseOpencodeModelsPlain(
      "opencode/mimo-v2.6-flash-free\nopenrouter/nvidia/nemotron-3.5-super-vl:free\nnot-a-model\n",
    );
    expect(parsed.has("opencode/mimo-v2.6-flash-free")).toBe(true);
    expect(parsed.has("openrouter/nvidia/nemotron-3.5-super-vl:free")).toBe(true);
    expect(parsed.has("not-a-model")).toBe(false);
  });
});
