import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAntigravityMapper,
  invalidateModelFamilyCache,
  nativeModelForProvider,
  parseAntigravityModelsOutput,
  resolveAntigravityModel,
  resolveModelBinding,
  runAntigravityProcess,
} from "../src/agents";
import { DEFAULT_CONFIG } from "../src/config/defaults";
import { loadConfig } from "../src/config/load";
import { configFileSchema } from "../src/config/types";
import { resolveBinarySync } from "../src/config/validate";
import { checkApi } from "../src/doctor/api-doctor";
import { checkAgent, killDoctorVersionChecks, resolveBinary } from "../src/doctor/doctor";
import type { AgentEvent } from "../src/types/events";
import { TooManyRuns, type WorkflowHost, WorkflowRunManager } from "../src/web/runs";
import { createWebServer } from "../src/web/server";
import type { StepResult, WorkflowCacheStore, WorkflowEvent, WorkflowSpec } from "../src/workflow";
import { createLiveRunStore, createWorkflowCacheStore, workflowCacheKey } from "../src/workflow";

afterEach(() => {
  killDoctorVersionChecks();
});

async function collect(iter: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of iter) out.push(e);
  return out;
}

describe("antigravity 1.5+ stream-json and Gemini 4 / Claude 5.5 models", () => {
  it("maps init, streaming deltas, tool use/result, and result usage", () => {
    const map = createAntigravityMapper();
    expect(
      map({
        event: "init",
        conversation_id: "conv-42",
        init: { model: "gemini-4-neon-high", tools: ["run_command", "view_file"] },
      }),
    ).toEqual([
      expect.objectContaining({
        kind: "session_start",
        agent: "antigravity",
        sessionId: "conv-42",
        model: "gemini-4-neon-high",
        tools: ["run_command", "view_file"],
      }),
    ]);

    expect(
      map({
        event: "step_update",
        step_update: { step_index: 0, state: "DONE", step_type: "user_input" },
      }),
    ).toEqual([]);

    expect(
      map({
        event: "step_update",
        step_update: {
          step_index: 1,
          state: "ACTIVE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: { name: "run_command", parameters: { CommandLine: "ls" } },
        },
      }),
    ).toEqual([
      expect.objectContaining({
        kind: "tool_use",
        id: "step-1",
        name: "run_command",
        input: { CommandLine: "ls" },
      }),
    ]);

    expect(
      map({
        event: "step_update",
        step_update: {
          step_index: 1,
          state: "DONE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: { name: "run_command", output: "README.md" },
        },
      }),
    ).toEqual([
      expect.objectContaining({
        kind: "tool_result",
        id: "step-1",
        name: "run_command",
        output: "README.md",
        isError: false,
      }),
    ]);

    expect(
      map({
        event: "step_update",
        step_update: {
          step_index: 2,
          state: "ACTIVE",
          step_type: "agent_response",
          text_delta: "OK",
        },
      }),
    ).toEqual([expect.objectContaining({ kind: "text_delta", text: "OK" })]);

    expect(
      map({
        event: "result",
        result: {
          conversation_id: "conv-42",
          status: "SUCCESS",
          response: "OK\n",
          duration_seconds: 1.5,
          usage: {
            input_tokens: 1000,
            output_tokens: 50,
            thinking_tokens: 20,
            cache_read_tokens: 400,
          },
        },
      }),
    ).toEqual([
      expect.objectContaining({
        kind: "result",
        isError: false,
        text: "OK\n",
        durationMs: 1500,
        tokens: { input: 1000, output: 50, cacheRead: 400, reasoning: 20 },
      }),
    ]);
  });

  it("streams NDJSON through runAntigravityProcess without emitting duplicate result", async () => {
    const events = await collect(
      runAntigravityProcess({
        id: "antigravity",
        binary: "agy",
        args: [],
        opts: { prompt: "hi", model: "gemini-4-neon-high", cwd: "/tmp" },
        lastConversationForCwd: () => undefined,
        runLines: async function* () {
          yield {
            kind: "line",
            line: JSON.stringify({
              event: "init",
              conversation_id: "conv-99",
              init: { model: "gemini-4-neon-high" },
            }),
          };
          yield {
            kind: "line",
            line: JSON.stringify({
              event: "step_update",
              step_update: {
                step_index: 1,
                state: "ACTIVE",
                step_type: "agent_response",
                text_delta: "done",
              },
            }),
          };
          yield {
            kind: "line",
            line: JSON.stringify({
              event: "result",
              result: {
                status: "SUCCESS",
                response: "done",
                duration_seconds: 0.5,
                usage: { input_tokens: 10, output_tokens: 2 },
              },
            }),
          };
          yield {
            kind: "exit",
            code: 0,
            signal: null,
            timedOut: false,
            stderr: "",
            sawStdout: true,
          };
        },
      }),
    );

    expect(events.map((e) => e.kind)).toEqual(["session_start", "text_delta", "result"]);
    expect(events[2]).toMatchObject({
      kind: "result",
      text: "done",
      durationMs: 500,
      tokens: { input: 10, output: 2 },
    });
  });

  it("resolves Gemini 4 and Claude 5.5 slugs with xhigh support", () => {
    expect(resolveAntigravityModel("gemini-4-neon", "xhigh")).toBe("gemini-4-neon-xhigh");
    expect(resolveAntigravityModel("gemini-4-neon", "max")).toBe("gemini-4-neon-xhigh");
    expect(resolveAntigravityModel("gemini-4-carbon", "xhigh")).toBe("gemini-4-carbon-high");
    expect(resolveAntigravityModel("gemini-4-hydrogen", "xhigh")).toBe("gemini-4-hydrogen-xhigh");
    expect(resolveAntigravityModel("claude-opus-5-5", "medium")).toBe("claude-opus-5-5-medium");
    expect(resolveAntigravityModel("claude-sonnet-5-5", "low")).toBe("claude-sonnet-5-5-low");
    expect(resolveAntigravityModel("gemini-pro-orchestrator", "high")).toBe(
      "gemini-pro-orchestrator",
    );

    const parsed = parseAntigravityModelsOutput("gemini-4-neon-xhigh\nclaude-sonnet-5-5-high\n");
    expect(parsed.get("gemini-4-neon-xhigh")).toEqual({ name: "Gemini 4 Neon (XHigh)" });
    expect(parsed.get("claude-sonnet-5-5-high")).toEqual({ name: "Claude Sonnet 5.5 (High)" });
  });
});

describe("config merge and schema fixes", () => {
  it("preserves top-level permissions and binaries.grok through loadConfig", () => {
    const parsed = configFileSchema.parse({
      binaries: { grok: "/custom/grok" },
      permissions: "read-only",
    });
    expect(parsed.binaries?.grok).toBe("/custom/grok");
    expect(parsed.permissions).toBe("read-only");

    const dir = mkdtempSync(join(tmpdir(), "st-cfg-perms-"));
    const home = join(dir, "home");
    const project = join(dir, "proj");
    mkdirSync(join(home, ".steamtrain"), { recursive: true });
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(home, ".steamtrain", "config.json"),
      JSON.stringify({ permissions: "read-only", binaries: { grok: "/opt/grok" } }),
    );
    const loaded = loadConfig({ cwd: project, home });
    expect(loaded.config.permissions).toBe("read-only");
    expect(loaded.config.binaries?.grok).toBe("/opt/grok");
  });
});

describe("doctor binary resolution and cursor collision guard", () => {
  it("does not treat a directory matching a binary name as executable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "st-dir-bin-"));
    const fakeBinDir = join(dir, "mybin");
    mkdirSync(fakeBinDir, { mode: 0o755 });
    expect(await resolveBinary("mybin", dir)).toBeUndefined();
    expect(resolveBinarySync(fakeBinDir)).toBeUndefined();
  });

  it("ignores Grok's agent shim when checking cursor and honors options.env.PATH", async () => {
    const dir = mkdtempSync(join(tmpdir(), "st-cursor-collision-"));
    const grokBinDir = join(dir, ".grok", "bin");
    mkdirSync(grokBinDir, { recursive: true });
    const fakeGrokAgent = join(grokBinDir, "agent");
    writeFileSync(fakeGrokAgent, "#!/bin/sh\necho 'grok 1.0.92'\n", { mode: 0o755 });

    const missing = await checkAgent("cursor", "cursor-agent", {
      provider: "cursor",
      env: { PATH: grokBinDir },
    });
    expect(missing.status).toBe("binary_missing");

    // Once real cursor-agent is on PATH, doctor resolves it cleanly.
    const localBin = join(dir, "local-bin");
    mkdirSync(localBin, { recursive: true });
    writeFileSync(join(localBin, "cursor-agent"), "#!/bin/sh\necho '2026.07.23-abc'\n", {
      mode: 0o755,
    });
    const ok = await checkAgent("cursor", "cursor-agent", {
      provider: "cursor",
      env: { PATH: `${grokBinDir}:${localBin}` },
    });
    expect(ok.status).toBe("ok");
    expect(ok.binary).toBe("cursor-agent");
    expect(ok.version).toBe("2026.07.23-abc");
  });
});

describe("api-doctor env propagation", () => {
  it("uses options.env base URL override for the HTTP probe", async () => {
    let probedUrl = "";
    const res = await checkApi(
      {
        id: "openai",
        provider: "openai",
        label: "openai",
        enabled: true,
        apiKeyEnv: "OPENAI_API_KEY",
        configured: false,
      },
      {
        env: {
          OPENAI_API_KEY: "test-key",
          OPENAI_BASE_URL: "http://127.0.0.1:9999/v1",
        },
        fetchFn: (async (url: string | URL | Request) => {
          probedUrl = String(url);
          return new Response("{}", { status: 200 });
        }) as typeof fetch,
      },
    );
    expect(res.status).toBe("ok");
    expect(res.baseUrl).toBe("http://127.0.0.1:9999/v1");
    expect(probedUrl).toBe("http://127.0.0.1:9999/v1/models");
  });
});

describe("model resolution fixes", () => {
  it("preserves [1m] context-window suffix on pinned models", () => {
    invalidateModelFamilyCache();
    expect(nativeModelForProvider("claude", "claude-opus-5-5[1m]")).toBe("claude-opus-5-5[1m]");
    const bound = resolveModelBinding(
      { agent: "claude", model: "claude-opus-5-5[1m]" },
      { config: DEFAULT_CONFIG, isReady: () => true },
    );
    expect(bound.ok).toBe(true);
    if (bound.ok) {
      expect(bound.primary.model).toBe("claude-opus-5-5[1m]");
    }
  });

  it("does not promote fallbackModels ahead of the requested primary model via preferAgent", () => {
    const bound = resolveModelBinding(
      { model: "gpt-6.2-astra", fallbackModels: ["claude-opus-5-5"] },
      { config: DEFAULT_CONFIG, isReady: () => true, preferAgent: "claude" },
    );
    expect(bound.ok).toBe(true);
    if (bound.ok) {
      expect(bound.primary.agent).toBe("codex");
      expect(bound.primary.model).toBe("gpt-6.2-astra");
    }
  });
});

describe("cache-store step metadata preservation", () => {
  it("preserves exitCode, permissions, questions, and suppliedBy across save/load", async () => {
    const root = mkdtempSync(join(tmpdir(), "st-cache-meta-"));
    const store = createWorkflowCacheStore(root);
    const spec: WorkflowSpec = {
      name: "meta-test",
      phases: [
        {
          id: "p1",
          title: "P1",
          steps: [{ id: "s1", kind: "command", cmd: "echo ok" }],
        },
      ],
    };
    const key = workflowCacheKey("meta-test", "hi", root, spec);
    const original: StepResult = {
      stepId: "s1",
      ok: true,
      output: "ok",
      durationMs: 12,
      exitCode: 0,
      suppliedBy: "human:web",
      permissions: { profile: "read-only", enforcement: "native", gaps: [] },
      questions: [{ question: "proceed?", answer: "yes" }],
    };
    await store.save(key, new Map([["s1", original]]));
    const loaded = await store.load(key);
    expect(loaded.get("s1")).toMatchObject({
      exitCode: 0,
      suppliedBy: "human:web",
      permissions: { profile: "read-only", enforcement: "native", gaps: [] },
      questions: [{ question: "proceed?", answer: "yes" }],
    });
  });
});

describe("web API params validation and run manager limits/drain", () => {
  const specWithInputs: WorkflowSpec = {
    name: "typed",
    inputs: {
      dryRun: { type: "boolean", default: false },
      target: { type: "string", required: true },
    },
    phases: [
      {
        id: "p1",
        title: "P1",
        steps: [
          {
            id: "s1",
            kind: "command",
            cmd: "echo {{inputs.target}} {{inputs.dryRun}}",
          },
        ],
      },
    ],
  };

  function makeMemoryCache(): WorkflowCacheStore {
    const map = new Map<string, Map<string, StepResult>>();
    return {
      rootDir: "/tmp",
      async load(k) {
        return map.get(k.specHash) ?? new Map();
      },
      async save(k, v) {
        map.set(k.specHash, new Map(v));
      },
      async clear() {},
      async clearAll() {},
    };
  }

  it("validates missing required inputs and coerces boolean/number JSON params on /api/runs", async () => {
    const root = mkdtempSync(join(tmpdir(), "st-web-params-"));
    const host: WorkflowHost = {
      listWorkflows: () => ({ typed: specWithInputs }),
      canDispatchWorkflowSpec: () => ({ ok: true }),
      async *runWorkflow(): AsyncIterable<WorkflowEvent> {
        yield { kind: "workflow_done", ok: true, results: [], ts: Date.now() };
      },
    };
    const runs = new WorkflowRunManager({
      host,
      cacheStore: makeMemoryCache(),
      cwd: root,
      config: DEFAULT_CONFIG,
    });
    const server = createWebServer({ host, runs });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    try {
      const port = (server.address() as { port: number }).port;
      const base = `http://127.0.0.1:${port}`;

      // Omitting params must fail required input validation with 400 (not bypass it).
      const missing = await fetch(`${base}/api/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workflow: "typed", input: "go" }),
      });
      expect(missing.status).toBe(400);

      // Native JSON boolean must coerce cleanly instead of throwing 500.
      const ok = await fetch(`${base}/api/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workflow: "typed",
          input: "go",
          params: { target: "staging", dryRun: true },
        }),
      });
      expect(ok.status).toBe(201);

      // Nested object param is rejected with 400.
      const nested = await fetch(`${base}/api/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workflow: "typed",
          input: "go",
          params: { target: { bad: 1 } },
        }),
      });
      expect(nested.status).toBe(400);
      await runs.cancelAllAndDrain(1000);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("enforces maxConcurrent with liveRuns enabled and drains active runs cleanly", async () => {
    const root = mkdtempSync(join(tmpdir(), "st-runs-cap-"));
    const liveRuns = createLiveRunStore(join(root, "runs"));
    let aborted = false;
    let markStarted!: () => void;
    const started = new Promise<void>((r) => {
      markStarted = r;
    });
    const host: WorkflowHost = {
      listWorkflows: () => ({
        slow: {
          name: "slow",
          phases: [{ id: "p1", title: "P1", steps: [{ id: "s1", kind: "command", cmd: "true" }] }],
        },
      }),
      canDispatchWorkflowSpec: () => ({ ok: true }),
      async *runWorkflow(_n, _i, signal): AsyncIterable<WorkflowEvent> {
        markStarted();
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            aborted = true;
            resolve();
            return;
          }
          signal?.addEventListener(
            "abort",
            () => {
              aborted = true;
              resolve();
            },
            { once: true },
          );
        });
      },
    };
    const runs = new WorkflowRunManager({
      host,
      cacheStore: makeMemoryCache(),
      cwd: root,
      config: { ...DEFAULT_CONFIG, maxParallelRuns: 1 },
      liveRuns,
      maxConcurrent: 2,
    });

    const r1 = runs.start("slow", "one");
    const r2 = runs.start("slow", "two");
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(() => runs.start("slow", "three")).toThrow(TooManyRuns);

    await started;
    await runs.cancelAllAndDrain(2000);
    expect(aborted).toBe(true);
    if (r1.ok && r1.runId) expect(runs.get(r1.runId)?.status).toBe("canceled");
    if (r2.ok && r2.runId) expect(runs.get(r2.runId)?.status).toBe("canceled");
  });
});
