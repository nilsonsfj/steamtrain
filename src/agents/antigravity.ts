import type {
  AgentEvent,
  AgentId,
  AgentInstanceId,
  EventMapper,
  TokenUsage,
} from "../types/events";
import {
  type AntigravityUsage,
  antigravityEnvelope,
  antigravityInit,
  antigravityResult,
  antigravityStepUpdate,
} from "../types/raw-antigravity";
import { type AgentAdapter, type AgentRunOptions } from "./adapter";
import type { AgentModel } from "./agent-model";
import {
  type RecoverAntigravityTranscriptOptions,
  lastAntigravityConversationForCwd,
  recoverAntigravityTranscriptText,
} from "./antigravity-transcript";
import { classifyAgentFailure } from "./failure-classify";
import { permissionArgs } from "./permissions";
import {
  type ProcessLine,
  type ProcessRunOptions,
  resolveAgentIdleTimeoutMs,
  runProcessLines,
} from "./spawn";
import { stderrSummary, stringifyContent } from "./util";

/**
 * Known Antigravity CLI models (used by `/model` and autocomplete).
 *
 * Ground truth is `agy models` (agy 1.5.27). Bare bases without an effort
 * suffix are kept so the effort picker can rewrite them onto a listed variant
 * via {@link resolveAntigravityModel}. Live installs refresh via `agy models`.
 */
export const ANTIGRAVITY_MODELS: readonly AgentModel[] = [
  { id: "gemini-4-neon", name: "Gemini 4 Neon" },
  { id: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)" },
  { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
  { id: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
  { id: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
  { id: "gemini-4-carbon", name: "Gemini 4 Carbon" },
  { id: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)" },
  { id: "gemini-4-carbon-medium", name: "Gemini 4 Carbon (Medium)" },
  { id: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)" },
  { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
  { id: "gemini-4-hydrogen-xhigh", name: "Gemini 4 Hydrogen (XHigh)" },
  { id: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
  { id: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" },
  { id: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen (Low)" },
  { id: "gemini-pro-orchestrator-neon", name: "Gemini Pro Orchestrator (Neon)" },
  { id: "gemini-pro-orchestrator", name: "Gemini Pro Orchestrator (Carbon)" },
  { id: "gemini-pro-orchestrator-argon", name: "Gemini Pro Orchestrator (Argon)" },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
  { id: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
  { id: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)" },
  { id: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
  { id: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
  { id: "claude-sonnet-5-5-medium", name: "Claude Sonnet 5.5 (Medium)" },
  { id: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 (Low)" },
];

/**
 * Bare model → allowed effort suffixes + default when none requested.
 * Sourced from live `agy models` (agy 1.5.27) plus legacy 1.1.x bases so older
 * saved workflows continue resolving cleanly.
 */
const AGY_VARIANT_BASES: Readonly<
  Record<string, { readonly efforts: readonly string[]; readonly defaultEffort: string }>
> = {
  // Current agy 1.5.x models
  "gemini-4-neon": { efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
  "gemini-4-carbon": { efforts: ["low", "medium", "high"], defaultEffort: "high" },
  "gemini-4-hydrogen": { efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
  "claude-opus-5-5": { efforts: ["low", "medium", "high"], defaultEffort: "high" },
  "claude-sonnet-5-5": { efforts: ["low", "medium", "high"], defaultEffort: "high" },
  // Legacy agy 1.1.x models (kept for backwards compatibility)
  "gemini-3.8-flash": { efforts: ["low", "medium", "high"], defaultEffort: "high" },
  "gemini-3.7-flash": { efforts: ["low", "medium", "high"], defaultEffort: "high" },
  "gemini-3.6-flash": { efforts: ["low", "medium", "high"], defaultEffort: "high" },
  "gemini-3.1-pro": { efforts: ["low", "high"], defaultEffort: "high" },
  "claude-opus-4-6": { efforts: ["thinking"], defaultEffort: "thinking" },
  "gpt-oss-120b": { efforts: ["medium"], defaultEffort: "medium" },
};

/** Ids that current agy accepts as `--model` values (plus legacy ids for resolution). */
const AGY_LISTED_MODEL_IDS = new Set<string>([
  "gemini-4-neon-xhigh",
  "gemini-4-neon-high",
  "gemini-4-neon-medium",
  "gemini-4-neon-low",
  "gemini-4-carbon-high",
  "gemini-4-carbon-medium",
  "gemini-4-carbon-low",
  "gemini-4-hydrogen-xhigh",
  "gemini-4-hydrogen-high",
  "gemini-4-hydrogen-medium",
  "gemini-4-hydrogen-low",
  "gemini-pro-orchestrator-neon",
  "gemini-pro-orchestrator",
  "gemini-pro-orchestrator-argon",
  "claude-opus-5-5-high",
  "claude-opus-5-5-medium",
  "claude-opus-5-5-low",
  "claude-sonnet-5-5-high",
  "claude-sonnet-5-5-medium",
  "claude-sonnet-5-5-low",
  // Legacy
  "gemini-3.8-flash-high",
  "gemini-3.8-flash-medium",
  "gemini-3.8-flash-low",
  "gemini-3.7-flash-high",
  "gemini-3.7-flash-medium",
  "gemini-3.7-flash-low",
  "gemini-3.6-flash-high",
  "gemini-3.6-flash-medium",
  "gemini-3.6-flash-low",
  "gemini-3.1-pro-high",
  "gemini-3.1-pro-low",
  "claude-sonnet-4-6",
  "claude-opus-4-6-thinking",
  "gpt-oss-120b-medium",
]);

/** Display labels from current & older agy builds → slug ids. */
const LEGACY_DISPLAY_TO_SLUG: Readonly<Record<string, string>> = {
  "Gemini 4 Neon": "gemini-4-neon",
  "Gemini 4 Neon (XHigh)": "gemini-4-neon-xhigh",
  "Gemini 4 Neon (High)": "gemini-4-neon-high",
  "Gemini 4 Neon (Medium)": "gemini-4-neon-medium",
  "Gemini 4 Neon (Low)": "gemini-4-neon-low",
  "Gemini 4 Carbon": "gemini-4-carbon",
  "Gemini 4 Carbon (High)": "gemini-4-carbon-high",
  "Gemini 4 Carbon (Medium)": "gemini-4-carbon-medium",
  "Gemini 4 Carbon (Low)": "gemini-4-carbon-low",
  "Gemini 4 Hydrogen": "gemini-4-hydrogen",
  "Gemini 4 Hydrogen (XHigh)": "gemini-4-hydrogen-xhigh",
  "Gemini 4 Hydrogen (High)": "gemini-4-hydrogen-high",
  "Gemini 4 Hydrogen (Medium)": "gemini-4-hydrogen-medium",
  "Gemini 4 Hydrogen (Low)": "gemini-4-hydrogen-low",
  "Gemini Pro Orchestrator (Neon)": "gemini-pro-orchestrator-neon",
  "Gemini Pro Orchestrator (Carbon)": "gemini-pro-orchestrator",
  "Gemini Pro Orchestrator (Argon)": "gemini-pro-orchestrator-argon",
  "Claude Opus 5.5": "claude-opus-5-5",
  "Claude Opus 5.5 (High)": "claude-opus-5-5-high",
  "Claude Opus 5.5 (Medium)": "claude-opus-5-5-medium",
  "Claude Opus 5.5 (Low)": "claude-opus-5-5-low",
  "Claude Sonnet 5.5": "claude-sonnet-5-5",
  "Claude Sonnet 5.5 (High)": "claude-sonnet-5-5-high",
  "Claude Sonnet 5.5 (Medium)": "claude-sonnet-5-5-medium",
  "Claude Sonnet 5.5 (Low)": "claude-sonnet-5-5-low",
  // Legacy display labels
  "Gemini 3.8 Flash": "gemini-3.8-flash",
  "Gemini 3.8 Flash (High)": "gemini-3.8-flash-high",
  "Gemini 3.8 Flash (Medium)": "gemini-3.8-flash-medium",
  "Gemini 3.8 Flash (Low)": "gemini-3.8-flash-low",
  "Gemini 3.7 Flash": "gemini-3.7-flash",
  "Gemini 3.7 Flash (High)": "gemini-3.7-flash-high",
  "Gemini 3.7 Flash (Medium)": "gemini-3.7-flash-medium",
  "Gemini 3.7 Flash (Low)": "gemini-3.7-flash-low",
  "Gemini 3.6 Flash": "gemini-3.6-flash",
  "Gemini 3.6 Flash (High)": "gemini-3.6-flash-high",
  "Gemini 3.6 Flash (Medium)": "gemini-3.6-flash-medium",
  "Gemini 3.6 Flash (Low)": "gemini-3.6-flash-low",
  "Gemini 3.5 Flash": "gemini-3.5-flash",
  "Gemini 3.5 Flash (High)": "gemini-3.5-flash-high",
  "Gemini 3.5 Flash (Medium)": "gemini-3.5-flash-medium",
  "Gemini 3.5 Flash (Low)": "gemini-3.5-flash-low",
  "Gemini 3.1 Pro": "gemini-3.1-pro",
  "Gemini 3.1 Pro (High)": "gemini-3.1-pro-high",
  "Gemini 3.1 Pro (Low)": "gemini-3.1-pro-low",
  "Gemini 3.1 Pro (Medium)": "gemini-3.1-pro-high",
  "Claude Sonnet 4.6": "claude-sonnet-4-6",
  // Older steamtrain / agy builds used a -thinking suffix; current agy rejects it.
  "Claude Sonnet 4.6 (Thinking)": "claude-sonnet-4-6",
  "Claude Opus 4.6": "claude-opus-4-6",
  "Claude Opus 4.6 (Thinking)": "claude-opus-4-6-thinking",
  "GPT-OSS 120B": "gpt-oss-120b",
  "GPT-OSS 120B (Medium)": "gpt-oss-120b-medium",
};

/** Ordered fallback preferences when remapping an effort onto a model's supported suffixes. */
const EFFORT_FALLBACK_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  low: ["low"],
  medium: ["medium"],
  high: ["high"],
  xhigh: ["xhigh", "high", "thinking"],
  max: ["max", "xhigh", "high", "thinking"],
  ultra: ["max", "xhigh", "high", "thinking"],
  thinking: ["thinking", "high"],
  minimal: ["minimal", "low"],
};

const EFFORT_LABELS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  thinking: "Thinking",
  minimal: "Minimal",
};

const HAS_PAREN_EFFORT_SUFFIX = /\((Low|Medium|High|XHigh|Max|Thinking|Minimal)\)\s*$/i;
/** Slug id that already encodes effort, with a mistaken paren glued on. */
const SLUG_WITH_GLUED_PAREN =
  /^([a-z0-9]+(?:[.-][a-z0-9]+)*-(?:low|medium|high|xhigh|max|thinking|minimal))\s+\((?:Low|Medium|High|XHigh|Max|Thinking|Minimal)\)$/i;
const LOOKS_LIKE_SLUG = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/i;
/** Retired Sonnet thinking slug that older steamtrain builds invented. */
const CLAUDE_SONNET_THINKING_ALIAS = /^claude-sonnet-4-6-thinking$/i;
/** Retired / invalid Gemini Pro medium slug (agy only lists low|high). */
const GEMINI_PRO_MEDIUM_ALIAS = /^gemini-3\.1-pro-medium$/i;

function splitSlugEffort(model: string): { base: string; effort?: string } {
  const match = /^(.*?)-(low|medium|high|xhigh|max|thinking|minimal)$/i.exec(model);
  if (!match?.[1] || !match[2]) return { base: model };
  return { base: match[1], effort: match[2].toLowerCase() };
}

/**
 * Effort levels that may be baked into a slug for this bare model id.
 * Empty when the model already encodes an effort or has no effort variants.
 */
export function antigravitySlugEffortsForModel(model: string): readonly string[] {
  const resolved = normalizeAntigravityModelId(model);
  const { base, effort } = splitSlugEffort(resolved);
  if (effort || HAS_PAREN_EFFORT_SUFFIX.test(resolved)) return [];
  return AGY_VARIANT_BASES[base.toLowerCase()]?.efforts ?? [];
}

function normalizeAntigravityModelId(model: string): string {
  const trimmed = model.trim();
  // Repair "gemini-3.6-flash-high (High)" from older double-append bugs.
  const glued = SLUG_WITH_GLUED_PAREN.exec(trimmed);
  if (glued?.[1]) {
    const fixed = glued[1].toLowerCase();
    return repairRetiredAntigravitySlug(fixed);
  }

  const direct = LEGACY_DISPLAY_TO_SLUG[trimmed];
  if (direct) return direct;
  const lower = trimmed.toLowerCase();
  for (const [label, slug] of Object.entries(LEGACY_DISPLAY_TO_SLUG)) {
    if (label.toLowerCase() === lower) return slug;
  }
  return repairRetiredAntigravitySlug(trimmed);
}

/** Map retired / invalid invented slugs onto ids current agy accepts. */
function repairRetiredAntigravitySlug(id: string): string {
  if (CLAUDE_SONNET_THINKING_ALIAS.test(id)) return "claude-sonnet-4-6";
  if (GEMINI_PRO_MEDIUM_ALIAS.test(id)) return "gemini-3.1-pro-high";
  return id;
}

/**
 * Normalize to a slug current agy accepts, baking effort only when the
 * resulting id is a real catalog variant.
 *
 * Never invent suffixes for fixed models (e.g. `claude-sonnet-4-6`,
 * `gemini-pro-orchestrator`). Never append a parenthetical `(High)` onto a kebab slug.
 */
export function resolveAntigravityModel(model: string, effort?: string): string {
  const resolved = normalizeAntigravityModelId(model);
  if (HAS_PAREN_EFFORT_SUFFIX.test(resolved)) return resolved;

  const { base, effort: bakedEffort } = splitSlugEffort(resolved);
  const variant = AGY_VARIANT_BASES[base.toLowerCase()];

  // Already a fully-qualified listed id (or unknown non-variant slug): keep it,
  // after repairing retired aliases above.
  if (bakedEffort) {
    if (!variant) return resolved;
    if (variant.efforts.includes(bakedEffort)) return `${base}-${bakedEffort}`;
    // Invalid baked effort for this family (e.g. gemini-3.1-pro-medium).
    return `${base}-${variant.defaultEffort}`;
  }

  if (!variant) {
    // Fixed models with no effort surface (Orchestrator, legacy Sonnet 4.6): ignore carried-over efforts.
    return resolved;
  }

  const requested = effort?.trim() ? effort.trim().toLowerCase() : undefined;
  const candidates = requested ? EFFORT_FALLBACK_CANDIDATES[requested] : undefined;
  const matchedSuffix = candidates?.find((candidate) => variant.efforts.includes(candidate));
  const suffix = matchedSuffix ?? variant.defaultEffort;
  const candidate = `${base}-${suffix}`;
  if (AGY_LISTED_MODEL_IDS.has(candidate) || variant.efforts.includes(suffix)) {
    // Unknown Title Case display labels still use the legacy paren form.
    if (!LOOKS_LIKE_SLUG.test(resolved) && /\s/.test(resolved)) {
      const label = EFFORT_LABELS[suffix];
      return label ? `${resolved} (${label})` : resolved;
    }
    return candidate;
  }
  return resolved;
}

/** Format steamtrain timeoutMs as a Go duration string for `--print-timeout`. */
export function formatAntigravityPrintTimeout(timeoutMs?: number): string | undefined {
  if (!timeoutMs || timeoutMs <= 0) return undefined;
  return `${Math.max(1, Math.ceil(timeoutMs / 1000))}s`;
}

/**
 * Build headless argv for `agy`.
 *
 * Critical: `--print` consumes the next token as the prompt, so it must be
 * the final flag pair. Open inherited stdin can hang print mode — callers
 * must spawn with stdin ignored (this adapter does).
 */
export function buildAntigravityRunArgs(opts: AgentRunOptions): string[] {
  const printTimeout = formatAntigravityPrintTimeout(opts.timeoutMs);
  return [
    "--model",
    resolveAntigravityModel(opts.model, opts.effort),
    "--output-format",
    "stream-json",
    "--dangerously-skip-permissions",
    "--mode",
    "accept-edits",
    ...(opts.resumeSessionId ? ["--conversation", opts.resumeSessionId] : []),
    ...(printTimeout ? ["--print-timeout", printTimeout] : []),
    ...permissionArgs("antigravity", opts.permissions),
    ...(opts.extraArgs ?? []),
    "--print",
    opts.prompt,
  ];
}

function antigravityTokens(usage: AntigravityUsage | undefined): TokenUsage | undefined {
  if (!usage) return undefined;
  const tokens: TokenUsage = {};
  if (usage.input_tokens !== undefined) tokens.input = usage.input_tokens;
  if (usage.output_tokens !== undefined) tokens.output = usage.output_tokens;
  if (usage.cache_read_tokens !== undefined) tokens.cacheRead = usage.cache_read_tokens;
  if (usage.cache_write_tokens !== undefined) tokens.cacheWrite = usage.cache_write_tokens;
  if (usage.thinking_tokens !== undefined) tokens.reasoning = usage.thinking_tokens;
  return Object.keys(tokens).length > 0 ? tokens : undefined;
}

const TOOL_DONE_STATES = new Set(["DONE", "COMPLETED", "SUCCESS"]);
const TOOL_ERROR_STATES = new Set(["ERROR", "FAILED", "CANCELLED", "CANCELED"]);

/**
 * Build a stateful mapper for one `agy --output-format stream-json` run.
 *
 * Maps agy 1.5+ NDJSON events onto normalized steamtrain events:
 *  - `init`                             → `session_start`
 *  - `step_update` (`agent_response`)   → `text_delta`
 *  - `step_update` (`tool`, ACTIVE)     → `tool_use` (deduped per step_index)
 *  - `step_update` (`tool`, DONE/ERROR) → `tool_result` (deduped per step_index)
 *  - `result`                           → `result` (plus `error` on non-SUCCESS)
 */
export function createAntigravityMapper(agent: AgentInstanceId = "antigravity"): EventMapper {
  const toolStarted = new Set<string>();
  const toolFinished = new Set<string>();
  const toolNames = new Map<string, string>();
  let sessionStarted = false;

  return (raw: unknown): AgentEvent[] => {
    const ts = Date.now();
    const env = antigravityEnvelope.safeParse(raw);
    if (!env.success) return [{ kind: "unknown", agent, ts, raw }];

    switch (env.data.event) {
      case "init": {
        const parsed = antigravityInit.safeParse(raw);
        if (!parsed.success) return [{ kind: "unknown", agent, ts, rawType: "init", raw }];
        if (sessionStarted) return [];
        sessionStarted = true;
        return [
          {
            kind: "session_start",
            agent,
            ts,
            sessionId: parsed.data.conversation_id,
            model: parsed.data.init?.model,
            tools: parsed.data.init?.tools,
          },
        ];
      }

      case "step_update": {
        const parsed = antigravityStepUpdate.safeParse(raw);
        if (!parsed.success || !parsed.data.step_update) {
          return [{ kind: "unknown", agent, ts, rawType: "step_update", raw }];
        }
        const update = parsed.data.step_update;
        const out: AgentEvent[] = [];

        if (update.step_type === "user_input") {
          return [];
        }

        if (update.step_type === "agent_response") {
          if (typeof update.thinking_delta === "string" && update.thinking_delta.length > 0) {
            out.push({
              kind: "text_delta",
              agent,
              ts,
              text: update.thinking_delta,
              thinking: true,
            });
          }
          if (typeof update.text_delta === "string" && update.text_delta.length > 0) {
            out.push({
              kind: "text_delta",
              agent,
              ts,
              text: update.text_delta,
            });
          }
          return out;
        }

        if (update.step_type === "tool") {
          const name = update.tool_name ?? update.tool_info?.name ?? "tool";
          const id =
            update.step_index !== undefined ? `step-${update.step_index}` : `${name}-${ts}`;
          const state = (update.state ?? "").toUpperCase();

          if (TOOL_DONE_STATES.has(state) || TOOL_ERROR_STATES.has(state)) {
            if (!toolStarted.has(id)) {
              toolStarted.add(id);
              toolNames.set(id, name);
              out.push({
                kind: "tool_use",
                agent,
                ts,
                id,
                name,
                input: update.tool_info?.parameters,
              });
            }
            if (!toolFinished.has(id)) {
              toolFinished.add(id);
              const failed =
                TOOL_ERROR_STATES.has(state) ||
                update.tool_info?.error !== undefined ||
                Boolean(update.error);
              const output = stringifyContent(
                update.tool_info?.output ?? update.tool_info?.error ?? update.error ?? "",
              );
              out.push({
                kind: "tool_result",
                agent,
                ts,
                id,
                name: toolNames.get(id) ?? name,
                output,
                isError: failed,
                status: update.state,
              });
            }
            return out;
          }

          if (!toolStarted.has(id)) {
            toolStarted.add(id);
            toolNames.set(id, name);
            out.push({
              kind: "tool_use",
              agent,
              ts,
              id,
              name,
              input: update.tool_info?.parameters,
              status: update.state,
            });
          }
          return out;
        }

        return [];
      }

      case "result": {
        const parsed = antigravityResult.safeParse(raw);
        if (!parsed.success || !parsed.data.result) {
          return [{ kind: "unknown", agent, ts, rawType: "result", raw }];
        }
        const r = parsed.data.result;
        const status = (r.status ?? "SUCCESS").toUpperCase();
        const isError = status !== "SUCCESS" && status !== "OK";
        const out: AgentEvent[] = [];

        if (isError) {
          const message = r.error || r.response || `antigravity finished with status ${r.status}`;
          const category = classifyAgentFailure(message);
          out.push({
            kind: "error",
            agent,
            ts,
            message,
            code: null,
            category: category === "unknown" ? undefined : category,
          });
        }

        out.push({
          kind: "result",
          agent,
          ts,
          isError,
          text: r.response,
          subtype: r.status,
          durationMs:
            typeof r.duration_seconds === "number"
              ? Math.round(r.duration_seconds * 1000)
              : undefined,
          tokens: antigravityTokens(r.usage),
        });
        return out;
      }

      default:
        return [{ kind: "unknown", agent, ts, rawType: env.data.event, raw }];
    }
  };
}

const CONVERSATION_ID_PATTERNS: readonly RegExp[] = [
  /Created conversation\s+([0-9a-fA-F-]{8,})/,
  /conversation=([0-9a-fA-F-]{8,})/,
  /Stream completed for\s+([0-9a-fA-F-]{8,})/,
  /Stream goroutine exited for\s+([0-9a-fA-F-]{8,})/,
];

/** Pull a conversation UUID out of agy stderr / log noise. */
export function extractAntigravityConversationId(text: string): string | undefined {
  for (const pattern of CONVERSATION_ID_PATTERNS) {
    const match = pattern.exec(text);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

export interface RunAntigravityProcessParams {
  id: AgentId;
  binary: string;
  args: string[];
  opts: AgentRunOptions;
  /** @internal Test seam — defaults to {@link runProcessLines}. */
  runLines?: (opts: ProcessRunOptions) => AsyncIterable<ProcessLine>;
  /** @internal Test seam — defaults to {@link recoverAntigravityTranscriptText}. */
  recoverTranscript?: (
    options: RecoverAntigravityTranscriptOptions,
  ) => ReturnType<typeof recoverAntigravityTranscriptText>;
  /** @internal Test seam — defaults to {@link lastAntigravityConversationForCwd}. */
  lastConversationForCwd?: (cwd: string) => string | undefined;
}

function tryParseAntigravityJson(line: string): unknown | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return antigravityEnvelope.safeParse(parsed).success ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Driver for Antigravity print mode.
 *
 * Uses `agy 1.5+`'s native `--output-format stream-json` NDJSON stream when
 * emitted (giving real streaming deltas, tool calls, session IDs, and token
 * usage), while transparently falling back to plain-text line streaming +
 * on-disk transcript recovery for older `agy 1.1.x` installs.
 */
export async function* runAntigravityProcess(
  params: RunAntigravityProcessParams,
): AsyncGenerator<AgentEvent> {
  const { binary, args, opts } = params;
  const id = opts.agentId ?? params.id;
  const startedAt = Date.now();
  let sessionId = opts.resumeSessionId;
  let emittedSession = false;
  let sawStreamJson = false;
  let emittedResult = false;
  const textParts: string[] = [];
  const pendingDeltas: string[] = [];
  let sawStdout = false;
  let sawError = false;
  const cwd = opts.cwd ?? process.cwd();
  const runLines = params.runLines ?? runProcessLines;
  const recoverTranscript = params.recoverTranscript ?? recoverAntigravityTranscriptText;
  const lastConversationForCwd =
    params.lastConversationForCwd ?? ((path: string) => lastAntigravityConversationForCwd(path));
  const mapStreamEvent = createAntigravityMapper(id);

  const emitSession = function* (): Generator<AgentEvent> {
    if (emittedSession || !sessionId) return;
    emittedSession = true;
    yield {
      kind: "session_start",
      agent: id,
      ts: Date.now(),
      sessionId,
      model: resolveAntigravityModel(opts.model, opts.effort),
    };
  };

  const flushPendingDeltas = function* (): Generator<AgentEvent> {
    while (pendingDeltas.length > 0) {
      const line = pendingDeltas.shift() as string;
      yield { kind: "text_delta", agent: id, ts: Date.now(), text: `${line}\n` };
    }
  };

  const processOpts: ProcessRunOptions = {
    binary,
    args,
    cwd: opts.cwd,
    env: opts.env,
    timeoutMs: opts.timeoutMs,
    idleTimeoutMs: opts.idleTimeoutMs,
    signal: opts.signal,
    // Intentionally omit prompt — stdin must stay closed for agy print mode.
  };

  for await (const item of runLines(processOpts)) {
    if (item.kind === "stderr") {
      const found = extractAntigravityConversationId(item.text);
      if (found && !sessionId) {
        sessionId = found;
        if (!sawStreamJson) {
          yield* emitSession();
          yield* flushPendingDeltas();
        }
      }
      continue;
    }

    if (item.kind === "line") {
      sawStdout = true;
      const jsonEvent = tryParseAntigravityJson(item.line);
      if (jsonEvent !== undefined) {
        sawStreamJson = true;
        for (const event of mapStreamEvent(jsonEvent)) {
          if (event.kind === "session_start") {
            emittedSession = true;
            if (event.sessionId) sessionId = event.sessionId;
          } else if (event.kind === "text_delta" && !event.thinking) {
            textParts.push(event.text);
          } else if (event.kind === "result") {
            emittedResult = true;
          } else if (event.kind === "error") {
            sawError = true;
          }
          yield event;
        }
        continue;
      }

      textParts.push(item.line);
      if (emittedSession || sessionId) {
        if (!emittedSession) yield* emitSession();
        yield* flushPendingDeltas();
        yield { kind: "text_delta", agent: id, ts: Date.now(), text: `${item.line}\n` };
      } else {
        // Hold text until session_start so event order matches other adapters.
        pendingDeltas.push(item.line);
      }
      continue;
    }

    if (item.kind === "exit") {
      const ts = Date.now();
      const stderr = item.stderr.trim();
      const summary = stderrSummary(stderr);
      const stderrTail = summary ? `: ${summary}` : "";
      if (item.sawStdout) sawStdout = true;

      if (!sessionId) {
        const fromStderr = extractAntigravityConversationId(item.stderr);
        if (fromStderr) sessionId = fromStderr;
      }
      if (!sessionId) {
        sessionId = lastConversationForCwd(cwd);
      }

      if (item.spawnError) {
        sawError = true;
        yield* emitSession();
        yield* flushPendingDeltas();
        yield {
          kind: "error",
          agent: id,
          ts,
          message: `failed to start '${binary}': ${item.spawnError}`,
          stderr: stderr || undefined,
          code: item.code,
        };
        return;
      }
      if (item.timedOut) {
        sawError = true;
        yield* emitSession();
        yield* flushPendingDeltas();
        yield {
          kind: "error",
          agent: id,
          ts,
          message: item.idleTimedOut
            ? `'${binary}' idle timeout after ${(resolveAgentIdleTimeoutMs(opts) ?? 0) / 1000}s with no output`
            : `'${binary}' timed out after ${opts.timeoutMs! / 1000}s`,
          category: "transient",
          timedOut: true,
          stderr: stderr || undefined,
          code: item.code,
        };
        return;
      }
      if ((item.code ?? 0) !== 0) {
        if (!sawError) {
          sawError = true;
          yield* emitSession();
          yield* flushPendingDeltas();
          const message = `'${binary}' exited with code ${item.code}${stderrTail}`;
          const category = classifyAgentFailure(`${message}\n${stderr}`);
          yield {
            kind: "error",
            agent: id,
            ts,
            message,
            stderr: stderr || undefined,
            code: item.code,
            category: category === "unknown" ? undefined : category,
          };
        }
        return;
      }

      if (sawStreamJson && emittedResult) {
        return;
      }

      let text = (sawStreamJson ? textParts.join("") : textParts.join("\n")).trim();
      if (!text || !sawStdout) {
        const recovered = recoverTranscript({
          cwd,
          conversationId: sessionId,
        });
        if (recovered) {
          sessionId = sessionId ?? recovered.conversationId;
          text = recovered.text;
          // session_start (if any) then any buffered lines, then recovered text.
          yield* emitSession();
          yield* flushPendingDeltas();
          yield { kind: "text_delta", agent: id, ts, text: `${text}\n` };
        }
      }

      // Prefer session_start before any remaining buffered text_delta / result.
      // emitSession / flushPendingDeltas are no-ops when already drained above.
      yield* emitSession();
      yield* flushPendingDeltas();

      if (!text && !sawError) {
        yield {
          kind: "error",
          agent: id,
          ts,
          message: `'${binary}' produced no output${stderrTail}`,
          stderr: stderr || undefined,
          code: item.code,
        };
        return;
      }

      yield {
        kind: "result",
        agent: id,
        ts,
        isError: false,
        text,
        durationMs: Date.now() - startedAt,
      };
    }
  }
}

export class AntigravityAdapter implements AgentAdapter {
  readonly id: AgentId = "antigravity";
  readonly binary: string;
  /** Prefer Gemini 4 Neon at High effort; users can switch to the base id + effort. */
  readonly defaultModel = "gemini-4-neon-high";
  readonly supportsResume = true;

  constructor(binary = "agy") {
    this.binary = binary;
  }

  run(opts: AgentRunOptions): AsyncIterable<AgentEvent> {
    return runAntigravityProcess({
      id: this.id,
      binary: this.binary,
      args: buildAntigravityRunArgs(opts),
      opts,
    });
  }
}
