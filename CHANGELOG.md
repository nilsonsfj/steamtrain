# Changelog

Notable changes, newest first.

## Unreleased

## 0.1.0-alpha.5 — 2026-12-11

Changes since v0.1.0-alpha.4.

### Added

- **First-class `"free"` `modelClass` with live rotation resilience.** Steps
  using `modelClass: "free"` resolve to live keyless OpenCode Zen free models
  with an automatic cross-model failover chain, and dynamically discover any
  newly-rotated `opencode/*-free` models present in the live catalog.
- **OpenRouter free-tier postmortem default.** `resolvePostmortemApi` now
  auto-selects `openrouter/free` when `OPENROUTER_API_KEY` is set.

### Changed

- **Refreshed Dec 2026 OpenCode Zen free-model catalog and bundled workflows.**
  Replaced retired free models (`nemotron-3-ultra-free`,
  `ling-3.0-flash-fin-free`, `fledge-alpha-free`, `longcat-2.5-preview-free`,
  `space-bunny-free`, `muse-spark-*-contributor-free`) with all 12 active Zen
  free models (`mimo-v2.6-flash-free`, `nemotron-3.5-super-vl-free`,
  `nemotron-3.5-lightning-free`, `flint-v1.1-free`, `muse-ember-1.1-free`,
  `deepseek-v4.1-flash-free`, `hy4-flash-free`, `subq-savant-1.4-free`,
  `big-pickle`, `iceman-free`, `seaglass-alpha-free`, `tidepool-alpha-free`),
  updated effort heuristics, and added explicit `fallbackModels` to every
  hardcoded step in `bug-hunt` and `code-review`. Aliased retired
  `nemotron-3-ultra-free` onto `opencode/nemotron-3.5-super-vl-free`.
- **`opencode-zen` direct HTTP API now requires `OPENCODE_API_KEY`.** OpenCode
  Zen rejects unauthenticated direct `/zen/v1/chat/completions` calls with `429
  FreeUsageLimitError`; removed the stale `keyless: true` flag so `api-doctor`
  reports readiness honestly (keyless free Zen models run via the `opencode`
  CLI; `keyless: true` remains supported for local servers like Ollama/vLLM),
  and fixed postmortem's `opencode-zen` model id to bare `big-pickle`.

### Fixed

- **Read-only step mid-flight failover.** Steps running under `permissions:
  "read-only"` (`bug-hunt`, `code-review`, etc.) now safely fail over to
  `fallbackModels` on quota/rate-limit/transient failures even after read tool
  calls, instead of being blocked by the write-side-effect guard.
- **Keyless free-family failover isolation.** Keyless `opencode/` free model
  families no longer auto-discover keyed `opencode-go/` models that share a
  display name, preventing failover from crossing onto an authenticated
  provider.
- **OpenCode free-tier quota classification and rotation fallback.** Classified
  `FreeUsageLimitError` and `subscribe to OpenCode Go` as `"quota"` for instant
  failover, demoted retired `opencode/*-free` candidates behind live fallbacks
  when the live catalog is loaded, and guarded `defaultModelForAgent("opencode")`
  to pick any live `opencode/*-free` model before falling back to paid models.

## 0.1.0-alpha.4 — 2026-12-11

Changes since v0.1.0-alpha.3.

### Added

- **Antigravity (`agy` 1.5+) native `stream-json` support.** Runs now stream
  incremental text deltas, tool calls, session IDs, duration, and token usage
  directly from `agy --output-format stream-json`, with automatic fallback to
  plain-text and transcript recovery on older `agy` 1.1.x builds.
- **Updated model catalogs, pricing, and role classes.** Added Claude Fable
  5.2, Opus 5.5, Sonnet 5.5, and Haiku 5.5; GPT-6.2 Sol/Astra and GPT-6.1
  Sol/Terra; Gemini 4 Neon/Carbon/Hydrogen and Orchestrator; and new OpenCode
  Zen/Go models. Updated adapter defaults (`claude-sonnet-5-5`, `gpt-6.2-sol`,
  `gemini-4-neon-high`), Codex pricing tables, and all 7 built-in model classes.

### Changed

- **Cursor CLI defaults to `cursor-agent`.** Avoids colliding with Grok
  Build's `~/.grok/bin/agent` shim; doctor falls back to `agent` only when it
  is not Grok.
- **Reasoning effort menus sort in ascending intensity order** (`none` →
  `minimal` → `low` → `medium` → `high` → `xhigh` → `max` → `ultra`) instead
  of alphabetically, and empty live catalog refreshes no longer overwrite
  static fallbacks.

### Fixed

- **Top-level `permissions` in config files** (`steamtrain.json` /
  `~/.steamtrain/config.json`) now survive `mergeConfig()` instead of being
  silently dropped, and `binaries.grok` is preserved by `configFileSchema`.
- **Mid-flight model failover continuity.** Post-attempt `canAsk` follow-ups
  and structured-output repair now target the active failed-over step rather
  than the original failed binding, `resumedSessionId` is guarded on agent
  changes, permissions-blocked failover candidates are skipped, and
  `effortForModelChange` receives `agentConfig` for custom instances.
- **Model resolution precision.** Literal `[1m]` context-window suffixes are
  preserved on pinned models, `preferAgent` no longer promotes explicit
  `fallbackModels` ahead of the requested primary model, and live catalog
  refreshes invalidate the lazy model-family cache.
- **Web UI and Electron shutdown reliability.** `SIGINT`/`SIGTERM` now cancels
  and drains active runs before exiting, `maxConcurrent` is enforced
  synchronously with `liveRuns` enabled, `/api/runs` and `/api/workflows/:name/plan`
  validate omitted params and coerce JSON primitives cleanly, and Electron
  guards against concurrent project-switch races, crashed-engine dock recovery,
  duplicate Cmd+Q during teardown, and broken-pipe stdout errors.
- **CLI, cache, worktree, and doctor reliability.** Detached `--from
  --retry-failed --retarget-agent --detach` runs carry the retargeted spec;
  step cache reloads preserve `exitCode`, `permissions`, `questions`, and
  `suppliedBy`; `runGit` ignores stdin `EPIPE` and locks failed worktree
  cleanup; `workflow takeover` handles `SIGINT` and signal exits; `resolveBinary`
  checks regular files (`isFile()`) and `options.env.PATH`; and `api-doctor`
  propagates `options.env` into endpoint probes.

## 0.1.0-alpha.3 — 2026-10-02

Changes since v0.1.0-alpha.2.

### Changed (may break existing setups)

- **The web UI requires a token on loopback too.** `steamtrain --web-ui` used
  to bind `127.0.0.1` with no authentication. It now generates a token and
  prints a `?token=` URL, like the exposed mode does, because other local
  processes can reach `127.0.0.1`. A script must `POST /api/auth` with the
  token (your own via `--auth-token`, or the printed one) and send the session
  cookie it gets back; unauthenticated `/api/*` calls get `401`. `--no-auth`
  restores the old behavior. The `--desktop-ready-json` line gains an
  `authToken` field. See [`docs/web-ui.md`](docs/web-ui.md).
- **Harvesting into a branch that already exists now fails.** A harvest
  (`mode` `"branch"`, `"pr"` or `"worktree"`) created its staging branch with
  `git worktree add -B`, which silently reset an existing branch of that name.
  It now uses `-b`, so the harvest stops with git's error instead of
  overwriting the branch. A merge step with a fixed `branch` therefore fails on
  its second run: use a `branch` template that differs per run, or delete the
  old branch (`workflow history apply --branch <name>` is the same). A failed
  harvest also no longer deletes a branch it did not create.
- **A project `steamtrain.json` can no longer pick what gets executed.** Its
  `binaries`, an agent's `binary`, `env` and `extraArgs`, and an API's
  `baseUrl` and `apiKeyEnv` are ignored, with a warning, until the setting
  lives in `~/.steamtrain/config.json` or a file passed with `--config-file`.
  The web Settings marks such rows "inert until trusted".
- **Command templates are rendered differently.** POSIX values are bound to
  generated shell variables and expanded as data in their quoting context,
  instead of being quoted inline, so a placeholder no longer needs surrounding
  quotes (the bundled `babysit-pr` dropped its `"{{inputs.pr}}"`). Placeholders are rejected
  by default inside shell arithmetic (`$(( … ))`, `${v:off:len}`, array
  subscripts, `$[ … ]`, `(( … ))`, `[[ … -eq … ]]`, `let`, `declare -i`),
  inside ANSI-C quoted strings, and where command substitution, backticks or
  compound parameter expansions appear in an unquoted here-document with
  placeholders, since the value would be evaluated there. Pass the value
  through `env` and reference the variable, or set `allowShellTemplates: true`.
  See [`docs/workflow-spec.md`](docs/workflow-spec.md).
- **A command or agent step ends with its process.** A background process that
  still holds the step's output pipes (`cmd &`, a plain `nohup cmd &`) is now
  terminated and reaped before the step reports, instead of the step waiting on
  the pipes until its timeout. One that redirected its own output
  (`cmd >log 2>&1 &`) is left running.
- **File locks no longer expire by age.** A live owner is never revoked because
  its heartbeat is old; recovery needs a provably dead same-host owner. Restart
  every process that shares a lock directory together when upgrading. See
  [`docs/file-locks.md`](docs/file-locks.md).
- **Run report schema is version 2.** `--report json` adds an `outputs` array
  (the run's declared outputs and where each was written), so a consumer that
  checks `version === 1` must accept 2. `--report markdown` gains an Outputs
  section. See [`docs/ci-headless.md`](docs/ci-headless.md).
- Worktree branches and directories are named after the run's own id (a UUID)
  rather than a short hex string, so `git branch` shows
  `steamtrain/<uuid>/<step>`.

### Added

- Releasing the project state lock warns after 10 seconds, and gives up after
  5 minutes, when its coordinator is held by a process that never lets go
  (`releaseWarnAfterMs`, `releaseMaxWaitMs`). The CLI and `--web-ui` print that
  warning, and a wait to acquire the lock that lasts over 3 seconds, on stderr.

### Fixed

- A read-only step that edited a copied ignore-rule file (a nested
  `.gitignore` that ignores itself) was still recorded as `verified: true`.
  It now fails, naming the file.
- Waiting for a process group to exit no longer runs to its timeout when the
  only members left are zombies, as under steamtrain as PID 1 in a container
  (Linux).
