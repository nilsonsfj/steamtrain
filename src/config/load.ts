import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { homeRelativePath } from "../paths";
import { describeIssue } from "../util/zod-issue";
import { mergeWorkflowMap } from "../workflow/catalog";
import { WORKSPACE_CONFIG_FILENAME } from "../workspace";
import { DEFAULT_CONFIG } from "./defaults";
import {
  type AgentInstanceConfig,
  type ApiInstanceConfig,
  type ConfigFile,
  type ModelClassesConfig,
  type SteamtrainConfig,
  type UserConfigFile,
  configFileSchema,
  userConfigFileSchema,
} from "./types";
import { userConfigPath } from "./user-config";

export const CONFIG_FILENAME = "steamtrain.json";

export type ConfigScopeKind = "custom" | "project";

export interface ConfigScope {
  kind: ConfigScopeKind;
  /** Absolute path used for load. */
  path: string;
  /** Whether the file existed at load time (custom always true). */
  exists: boolean;
}

export interface ConfigLoadOptions {
  cwd?: string;
  home?: string;
  /** When set, load/save only this file. */
  customPath?: string;
}

/**
 * What the trust filter dropped from an untrusted project file (see
 * {@link mergeConfig}): the fields that are written in the file but inert.
 * `agents` and `apis` are keyed by instance id.
 */
export interface IgnoredProjectFields {
  /** Names in the file's `binaries` map. */
  binaries?: string[];
  agents?: Record<string, string[]>;
  apis?: Record<string, string[]>;
}

export interface LoadedConfig {
  config: SteamtrainConfig;
  scope: ConfigScope;
  /** Fields of the project file the trust filter ignored; absent when nothing was. */
  ignored?: IgnoredProjectFields;
  /** Global `~/.steamtrain/config.json` layer (absent for custom-path loads). */
  user?: { path: string; exists: boolean };
  /** Raw agent entries from the global config file (for scoped saves). */
  userAgents?: AgentInstanceConfig[];
  /** Raw agent entries from the project (or custom) config file (for scoped saves). */
  projectAgents?: AgentInstanceConfig[];
  /** Raw API entries from the global config file (for scoped saves). */
  userApis?: ApiInstanceConfig[];
  /** Raw API entries from the project (or custom) config file (for scoped saves). */
  projectApis?: ApiInstanceConfig[];
  /** Non-fatal problem encountered while loading (kept defaults). */
  warning?: string;
}

/** Status-bar label for cfg: `defaults`, `user`, `project`, `user+project`, or a custom path. */
export function configDisplayLabel(
  scope: ConfigScope,
  options: { hasUserSettings?: boolean; hasUserConfig?: boolean; home?: string } = {},
): string {
  const home = options.home;
  if (scope.kind === "custom") {
    return homeRelativePath(scope.path, home);
  }

  const parts: string[] = [];
  if (options.hasUserSettings || options.hasUserConfig) parts.push("user");
  if (scope.exists) parts.push("project");
  return parts.length > 0 ? parts.join("+") : "defaults";
}

export function projectConfigPath(cwd: string = process.cwd()): string {
  return join(cwd, CONFIG_FILENAME);
}

/**
 * Load defaults, then deep-merge the global `~/.steamtrain/config.json` (if
 * present), then `steamtrain.json` from `cwd`. A custom file loads alone (no
 * user layer), preserving `--config`'s "load/save only this file" contract.
 */
export function loadConfig(options: ConfigLoadOptions | string = {}): LoadedConfig {
  const opts: ConfigLoadOptions = typeof options === "string" ? { cwd: options } : options;
  const cwd = opts.cwd ?? process.cwd();

  if (opts.customPath) {
    const path = resolve(opts.customPath);
    return loadConfigFile(path, { kind: "custom", path, exists: true }, DEFAULT_CONFIG);
  }

  const home = opts.home ?? homedir();
  const userPath = userConfigPath(home);
  const userLayer = loadUserConfigFile(userPath);
  const user = { path: userPath, exists: userLayer.exists };

  const path = projectConfigPath(cwd);
  if (!existsSync(path)) {
    return {
      config: userLayer.config,
      scope: { kind: "project", path, exists: false },
      user,
      userAgents: userLayer.agents,
      userApis: userLayer.apis,
      warning: userLayer.warning,
    };
  }

  const loaded = loadConfigFile(path, { kind: "project", path, exists: true }, userLayer.config);
  return {
    ...loaded,
    user,
    userAgents: userLayer.agents,
    userApis: userLayer.apis,
    warning: joinWarnings(userLayer.warning, loaded.warning),
  };
}

function loadUserConfigFile(path: string): {
  config: SteamtrainConfig;
  agents?: AgentInstanceConfig[];
  apis?: ApiInstanceConfig[];
  exists: boolean;
  warning?: string;
} {
  if (!existsSync(path)) return { config: DEFAULT_CONFIG, exists: false };

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return {
      config: DEFAULT_CONFIG,
      exists: true,
      warning: `could not parse ${path}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const result = userConfigFileSchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    return {
      config: DEFAULT_CONFIG,
      exists: true,
      warning: `invalid ${path}: ${describeIssue(issue)}`,
    };
  }

  const data: UserConfigFile = result.data;
  const { config } = mergeConfig(DEFAULT_CONFIG, data);
  return { config, agents: data.agents, apis: data.apis, exists: true };
}

function loadConfigFile(path: string, scope: ConfigScope, base: SteamtrainConfig): LoadedConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return {
      config: base,
      scope,
      warning: `could not parse ${path}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const legacyTasks = legacyTasksWarning(parsed);
  const result = configFileSchema.safeParse(parsed);
  if (!result.success) {
    return {
      config: base,
      scope,
      warning: joinWarnings(
        legacyTasks,
        `invalid ${path}: ${describeIssue(result.error.issues[0])}`,
      ),
    };
  }

  const { config, warnings, ignored } = mergeConfig(base, result.data, {
    trustExecutables: scope.kind === "custom",
  });
  return {
    config,
    scope,
    ...(ignored ? { ignored } : {}),
    projectAgents: result.data.agents,
    projectApis: result.data.apis,
    warning: joinWarnings(legacyTasks, warnings.length > 0 ? warnings.join("; ") : undefined),
  };
}

function legacyTasksWarning(parsed: unknown): string | undefined {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  if (!("tasks" in parsed)) return undefined;
  return `'tasks' in ${CONFIG_FILENAME} is no longer supported; move workspace presets to ~/.steamtrain/${WORKSPACE_CONFIG_FILENAME}`;
}

function joinWarnings(...parts: Array<string | undefined>): string | undefined {
  const text = parts.filter(Boolean).join("; ");
  return text || undefined;
}

function mergeTimeoutFields(
  base: SteamtrainConfig,
  override: ConfigFile,
): Pick<SteamtrainConfig, "stepTimeoutSec" | "workflowTimeoutSec"> {
  const msToSec = (ms: number): number => ms / 1000;

  const stepTimeoutSec =
    override.stepTimeoutSec ??
    (override.stepTimeoutMs !== undefined ? msToSec(override.stepTimeoutMs) : undefined) ??
    (override.timeoutMs !== undefined ? msToSec(override.timeoutMs) : undefined) ??
    base.stepTimeoutSec;

  const workflowTimeoutSec =
    override.workflowTimeoutSec ??
    (override.workflowTimeoutMs !== undefined ? msToSec(override.workflowTimeoutMs) : undefined) ??
    base.workflowTimeoutSec;

  const out: Pick<SteamtrainConfig, "stepTimeoutSec" | "workflowTimeoutSec"> = {};
  if (stepTimeoutSec !== undefined) out.stepTimeoutSec = stepTimeoutSec;
  if (workflowTimeoutSec !== undefined) out.workflowTimeoutSec = workflowTimeoutSec;
  return out;
}

export function mergeConfig(
  base: SteamtrainConfig,
  override: ConfigFile,
  options: { trustExecutables?: boolean } = {},
): { config: SteamtrainConfig; warnings: string[]; ignored?: IgnoredProjectFields } {
  const trust = options.trustExecutables !== false;
  const warnings: string[] = [];
  let ignored: IgnoredProjectFields | undefined;
  let binaries = { ...base.binaries, ...override.binaries };
  let agents = mergeAgentLists(base.agents, override.agents);
  let apis = mergeInstanceLists(base.apis, override.apis);
  if (!trust) {
    binaries = { ...base.binaries };
    if (override.binaries && Object.keys(override.binaries).length > 0) {
      ignored = { ...ignored, binaries: Object.keys(override.binaries) };
      warnings.push(
        "project steamtrain.json `binaries` ignored until the project is trusted (use ~/.steamtrain/config.json or --config-file)",
      );
    }
    // `env` (PATH, LD_PRELOAD, NODE_OPTIONS, …) and `extraArgs` (config /
    // plugin loading flags) can select or alter the executable just as `binary`
    // does, so all three are trust-gated together.
    const droppedByAgent: Record<string, string[]> = {};
    for (const agent of override.agents ?? []) {
      const dropped = [
        agent.binary ? "binary" : "",
        agent.env && Object.keys(agent.env).length > 0 ? "env" : "",
        agent.extraArgs?.length ? "extraArgs" : "",
      ].filter(Boolean);
      if (dropped.length > 0) droppedByAgent[agent.id] = dropped;
    }
    if (override.agents && Object.keys(droppedByAgent).length > 0) {
      ignored = { ...ignored, agents: droppedByAgent };
      agents = mergeAgentLists(
        base.agents,
        override.agents.map(
          ({ binary: _binary, env: _env, extraArgs: _extraArgs, ...rest }) => rest,
        ),
      );
      warnings.push(
        "project steamtrain.json agent `binary`, `env`, and `extraArgs` ignored until the project is trusted",
      );
    }
    if (override.apis?.some((api) => api.baseUrl || api.apiKeyEnv)) {
      const fields: Record<string, string[]> = {};
      for (const api of override.apis) {
        const dropped = [api.baseUrl ? "baseUrl" : "", api.apiKeyEnv ? "apiKeyEnv" : ""].filter(
          Boolean,
        );
        if (dropped.length > 0) fields[api.id] = dropped;
      }
      ignored = { ...ignored, apis: fields };
      apis = mergeInstanceLists(
        base.apis,
        override.apis.map(({ baseUrl: _baseUrl, apiKeyEnv: _apiKeyEnv, ...rest }) => rest),
      );
      warnings.push(
        "project steamtrain.json API `baseUrl`/`apiKeyEnv` ignored until the project is trusted",
      );
    }
  }
  const merged: SteamtrainConfig = {
    name: override.name ?? base.name,
    binaries,
    agents,
    apis,
    modelClasses: mergeModelClasses(base.modelClasses, override.modelClasses),
    ...mergeTimeoutFields(base, override),
    maxConcurrency: override.maxConcurrency ?? base.maxConcurrency,
    maxParallelRuns: override.maxParallelRuns ?? base.maxParallelRuns,
    loopMaxIterations: override.loopMaxIterations ?? base.loopMaxIterations,
    notify: override.notify ?? base.notify,
    modelFailover: override.modelFailover ?? base.modelFailover,
    permissions: override.permissions ?? base.permissions,
  };

  const { workflows, warning } = mergeWorkflowMap({}, {}, override.workflows, "project");
  if (Object.keys(workflows).length > 0) merged.workflows = workflows;
  if (warning) warnings.push(warning);
  return { config: merged, warnings, ...(ignored ? { ignored } : {}) };
}

/**
 * Merge instance lists (agents, apis) by id: override entries replace same-id
 * base entries wholesale (no field-level merge); new override ids are appended.
 */
export function mergeInstanceLists<T extends { id: string }>(
  base: T[] | undefined,
  override: T[] | undefined,
): T[] | undefined {
  if (!base || base.length === 0) return override ?? base;
  if (!override || override.length === 0) return base;
  const overrideIds = new Set(override.map((item) => item.id));
  return [...base.filter((item) => !overrideIds.has(item.id)), ...override];
}

/** {@link mergeInstanceLists} specialized to agent entries (kept for existing callers). */
export function mergeAgentLists(
  base: AgentInstanceConfig[] | undefined,
  override: AgentInstanceConfig[] | undefined,
): AgentInstanceConfig[] | undefined {
  return mergeInstanceLists(base, override);
}

/** Deep-merge model class overrides (project replaces per-class fields). */
export function mergeModelClasses(
  base: ModelClassesConfig | undefined,
  override: ModelClassesConfig | undefined,
): ModelClassesConfig | undefined {
  if (!base && !override) return undefined;
  if (!override) return base;
  if (!base) return override;
  const keys = new Set([...Object.keys(base), ...Object.keys(override)] as Array<
    keyof ModelClassesConfig
  >);
  const out: ModelClassesConfig = {};
  for (const key of keys) {
    const b = base[key];
    const o = override[key];
    if (!b && !o) continue;
    out[key] = { ...b, ...o };
  }
  return out;
}
