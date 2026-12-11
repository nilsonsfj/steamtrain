import { homedir } from "node:os";
import { render } from "ink";
import { parseGlobalArgs, runCli } from "./cli";
import { message } from "./cli-util";
import { configDisplayLabel, loadConfig } from "./config";
import { resolveProjectDir, resolveProjectIdentity } from "./project";
import { loadSettings } from "./settings";
import { App } from "./tui/App";
import { STEAMTRAIN_VERSION } from "./version";
import { resolveWebAuthToken, resolveWebReadToken, startWebUi } from "./web";
import { loadWorkflowCatalog, setProjectLockNoticeSink } from "./workflow";
import { loadWorkspaceConfig, workspaceScopeLabel } from "./workspace";

/**
 * steamtrain entry point.
 *
 *   bun src/index.tsx     # dev (TSX, no build step)
 *   steamtrain            # after `npm run build` + global install
 *
 * With no args, loads project config (defaults + optional steamtrain.json),
 * user workflows (~/.steamtrain/workflows.json), workspace presets, then renders the TUI.
 *
 * Pass `--project-dir <path>` (alias `--cwd`) to operate on another directory
 * as if steamtrain were launched from there — config, `.steamtrain/` state,
 * and agent cwd all follow that path.
 */
// `steamtrain workflow list | head` closes stdout early; without a handler
// the resulting EPIPE is an unhandled 'error' event that crashes with a stack
// trace. Downstream closing the pipe is normal — end quietly like other CLIs.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exit(0);
    throw error;
  });
}

async function main(): Promise<void> {
  const {
    args,
    workspacePath,
    configPath,
    projectDir,
    webUi,
    port,
    host,
    authToken,
    readToken,
    readOnly,
    noAuth,
    trustProxy,
    desktopReadyJson,
    version,
    error,
  } = parseGlobalArgs(process.argv.slice(2));
  if (error) {
    process.stderr.write(`${error}\n`);
    process.exitCode = 1;
    return;
  }

  if (version) {
    process.stdout.write(`steamtrain ${STEAMTRAIN_VERSION}\n`);
    return;
  }

  const projectResolved = resolveProjectDir(projectDir ?? process.cwd());
  if (!projectResolved.ok) {
    process.stderr.write(`${projectResolved.error}\n`);
    process.exitCode = 1;
    return;
  }
  const cwd = projectResolved.cwd;

  // Lock waits (and a stuck lock release) are reported on stderr, except in the
  // TUI, where a stray write would corrupt the screen.
  if (args.length > 0 || webUi) {
    setProjectLockNoticeSink((text) => process.stderr.write(`steamtrain: ${text}\n`));
  }

  if (args.length > 0) {
    process.exitCode = await runCli(args, { cwd, workspacePath, configPath });
    return;
  }

  const home = homedir();
  const {
    config,
    scope,
    user,
    userAgents,
    projectAgents,
    userApis,
    projectApis,
    ignored,
    warning,
  } = loadConfig({
    cwd,
    customPath: configPath,
    home,
  });
  const project = resolveProjectIdentity(cwd, { home, configName: config.name });
  const { settings, hasUserFile, warning: settingsWarning } = loadSettings(home);
  const configLabel = configDisplayLabel(scope, {
    hasUserSettings: hasUserFile,
    hasUserConfig: user?.exists,
    home,
  });
  const {
    config: workspaces,
    scope: workspaceScope,
    warning: workspaceWarning,
  } = loadWorkspaceConfig({
    cwd,
    customPath: workspacePath,
    home,
  });
  const workflowCatalog = loadWorkflowCatalog({
    home,
    projectWorkflows: config.workflows,
  });

  if (webUi) {
    if (warning) process.stderr.write(`${warning}\n`);
    if (workspaceWarning) process.stderr.write(`${workspaceWarning}\n`);
    if (workflowCatalog.warning) process.stderr.write(`${workflowCatalog.warning}\n`);
    // --auth-token / --read-token win; STEAMTRAIN_*_TOKEN keeps secrets out of
    // the process list and shell history; --no-auth explicitly disables both.
    const envToken = process.env.STEAMTRAIN_AUTH_TOKEN?.trim() || undefined;
    const envReadToken = process.env.STEAMTRAIN_READ_TOKEN?.trim() || undefined;
    const resolvedAuth = resolveWebAuthToken({ authToken, envToken, noAuth });
    const resolvedRead = resolveWebReadToken({ readToken, envToken: envReadToken, noAuth });
    if (resolvedAuth && resolvedRead && resolvedAuth === resolvedRead) {
      process.stderr.write(
        "--auth-token and --read-token must be different values (including after STEAMTRAIN_AUTH_TOKEN / STEAMTRAIN_READ_TOKEN resolution)\n",
      );
      process.exitCode = 1;
      return;
    }
    try {
      const {
        server,
        url,
        port: boundPort,
        runs,
        authToken: launchedAuthToken,
      } = await startWebUi({
        config,
        workspaces,
        workflowCatalog,
        configLabel,
        project,
        cwd,
        configPath: scope.path,
        userConfigPath: scope.kind === "custom" ? undefined : user?.path,
        userAgents,
        projectAgents,
        userApis,
        projectApis,
        ignoredFields: ignored,
        configWarning: warning,
        customConfig: scope.kind === "custom",
        home,
        port,
        host,
        authToken: resolvedAuth,
        readToken: resolvedRead,
        readOnly,
        noAuth,
        trustProxy,
      });
      // One machine-readable line for a supervising process (the desktop app).
      // It arrives after the human banner and is the only stdout line that
      // parses as JSON, so a reader can scan for it without matching prose.
      if (desktopReadyJson) {
        process.stdout.write(
          `${JSON.stringify({
            steamtrain: "ready",
            url,
            port: boundPort,
            pid: process.pid,
            ...(launchedAuthToken ? { authToken: launchedAuthToken } : {}),
          })}\n`,
        );
      }
      let shuttingDown = false;
      const shutdown = (): void => {
        if (shuttingDown) return;
        shuttingDown = true;
        // Stop accepting new HTTP traffic and drop idle keep-alive/SSE sockets,
        // then cancel and drain any manager-owned runs so child process groups
        // receive SIGTERM/SIGKILL and canceled history is written before exit.
        const serverClosed = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeAllConnections?.();
        const hardTimer = setTimeout(() => process.exit(0), 4_500);
        hardTimer.unref?.();
        void Promise.allSettled([runs.cancelAllAndDrain(3_500), serverClosed]).finally(() => {
          clearTimeout(hardTimer);
          process.exit(0);
        });
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    } catch (e) {
      // Friendly bind failures (EADDRINUSE → "--port" hint) and other boot
      // errors should exit cleanly — not as an unhandled rejection stack.
      process.stderr.write(`${message(e)}\n`);
      process.exitCode = 1;
    }
    return;
  }

  let idleQuit = false;
  const app = render(
    <App
      config={config}
      configSource={configLabel}
      configPath={scope.path}
      configKind={scope.kind}
      cwd={cwd}
      project={project}
      userAgents={userAgents}
      projectAgents={projectAgents}
      userApis={userApis}
      projectApis={projectApis}
      hasUserSettings={hasUserFile}
      configWarning={warning}
      settings={settings}
      settingsWarning={settingsWarning}
      workflowCatalog={workflowCatalog}
      workspaces={workspaces}
      workspaceScope={workspaceScope}
      workspaceLabel={workspaceScopeLabel(workspaceScope, home)}
      workspaceWarning={workspaceWarning}
      onIdleQuit={() => {
        idleQuit = true;
      }}
    />,
    // Own Ctrl+C so we can confirm before quitting an owned (non-detached) run.
    { exitOnCtrlC: false },
  );
  await app.waitUntilExit();
  // With no run cleanup to drain, no application handle should keep the CLI
  // alive after Ink restores the terminal. Force termination to reap any
  // readiness probe or socket that ignored unmount.
  if (idleQuit) process.exit(0);
}

void main();
