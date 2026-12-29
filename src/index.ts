/**
 * Auto Approve — extension entry point.
 *
 * Orchestrator: wires the collaborators (config store, host resolver,
 * judge invokers, gates, mode manager) and registers:
 *
 *   - BashGate + EvalGate — custom "bash" / "eval" tools (shadow the
 *     built-ins, delegate via ctx.invokeTool when the judge allows)
 *
 * The custom-tool execute() path is not subject to the 30s extension
 * handler budget, so judge analysis has no wall-clock pressure.
 */

import type { AutocompleteItem, ExtensionAPI, ExtensionCtx, LoggerLike } from "./types";
import type { RpcChildFactory } from "./rpc-protocol";
import { Logger } from "./logger";
import { createI18n, detectLang } from "./i18n";
import type { I18n } from "./i18n";
import { ConfigStore } from "./config";
import { HostResolver, type HostLaunchSpec } from "./host";
import { JudgeInvoker, makeDeepChildFactory } from "./judge";
import { HostNativeJudge, type NativeJudge } from "./native-judge";
import { ModeManager, DISPLAY_VALUES, BLOCK_RISK_VALUES, FALLBACK_VALUES, ESCALATION_VALUES, SCRIPT_REVIEW_VALUES } from "./mode-manager";
import { BashGate, EvalGate, type ToolGate } from "./gate";
import { SessionContextGatherer } from "./context";

const SAFE_CALL_GUIDANCE = `Auto Approve reviews bash and eval before execution. A rejected call did not execute. Assessment failures do not mean an operation is unsafe. They require explicit one-time user approval in interactive ask mode; otherwise they block execution. Shell scanner overflow uses the same policy without AI review.

Prefer inspection before mutation, explicit working directories and targets, and bounded, reversible changes. Use dedicated read/search/edit tools for their intended operations rather than opaque shell or eval scripts. Keep executable code understandable and avoid bundling unrelated side effects.

Treat destructive changes, privilege escalation, secret exposure, unreviewed code execution, and production writes as sensitive. Establish user intent and inspect the affected resources before proposing such actions.

Before running a call, consider what stdout, stderr (including errors), and eval return values could disclose to the agent model. A read-only call can expose secrets or other private user data even without network access. Return only what the task needs: prefer targeted queries and local aggregation, and redact sensitive values before they reach tool results. Keep private data out of examples and logs.

After denial, use its reason to choose a genuinely safer approach. Do not conceal the action, split it to evade review, route the same denied operation through another tool, or disable or weaken the classifier. If no safe authorized approach exists, report the blocker. With fallback "ask", an interactive user may allow a blocked operation once; that decision belongs to the user, not to you — do not press for it, repeat the request, or treat a denied dialog as a reason to retry. Headless sessions cannot obtain an approval dialog, so a denial there is final.`;

/** Test seams for the extension factory. */
export interface AutoApproveOptions {
  logger?: LoggerLike;
  i18n?: I18n;
  /** Override the config directory (tests isolate $HOME here). */
  configDir?: string;
  home?: string;
  cwd?: string;
  /** Injectable host runtime paths for HostResolver. */
  hostRuntime?: { execPath: string; argv1: string | undefined };
  /** Injectable judge child factory (tests use a fake RPC child). */
  childFactory?: RpcChildFactory;
  /** Injectable deep-analysis child factory (tests). */
  deepChildFactory?: RpcChildFactory;
  /** Injectable native System One lane (tests); defaults to the host's. */
  nativeJudge?: NativeJudge;
}

type ScheduleStatusClear = (callback: () => void) => void;

let commandStatusVersion = 0;

/** Show slash-command output without requiring a persistent status row. */
export function showCommandResult(
  ctx: ExtensionCtx,
  message: string,
  scheduleClear: ScheduleStatusClear = (callback) => {
    const timeout = setTimeout(callback, 5_000);
    timeout.unref?.();
  },
): void {
  if (ctx.ui.notify) {
    ctx.ui.notify(message, "info");
    return;
  }
  const statusId = "auto-approve-command";
  const version = ++commandStatusVersion;
  ctx.ui.setStatus(statusId, message);
  scheduleClear(() => {
    if (commandStatusVersion === version) {
      ctx.ui.setStatus(statusId, undefined);
    }
  });
}

/** Completion provider for /auto-approve (root items alphabetical). */
export function createAutoApproveCompletionProvider(
  t: I18n,
): (argumentPrefix: string) => AutocompleteItem[] | null {
  const commandCompletions: readonly AutocompleteItem[] = [
    { value: "display", label: "display", description: t.format("cmdDisplayDescription") },
    { value: "escalation", label: "escalation", description: t.format("cmdEscalationDescription") },
    { value: "fallback", label: "fallback", description: t.format("cmdFallbackDescription") },
    { value: "off", label: "off", description: t.format("cmdOffDescription") },
    { value: "on", label: "on", description: t.format("cmdOnDescription") },
    { value: "risk", label: "risk", description: t.format("cmdRiskDescription") },
    { value: "script", label: "script", description: t.format("cmdScriptDescription") },
    { value: "status", label: "status", description: t.format("cmdStatusDescription") },
  ];
  const displayCompletions: readonly AutocompleteItem[] = [
    { value: "display off", label: "off", description: t.format("cmdDisplayOffDescription") },
    { value: "display marker", label: "marker", description: t.format("cmdDisplayMarkerDescription") },
    { value: "display toast", label: "toast", description: t.format("cmdDisplayToastDescription") },
    { value: "display both", label: "both", description: t.format("cmdDisplayBothDescription") },
  ];
  const riskCompletions: readonly AutocompleteItem[] = [
    { value: "risk medium", label: "medium", description: t.format("cmdRiskMediumDescription") },
    { value: "risk high", label: "high", description: t.format("cmdRiskHighDescription") },
  ];
  const fallbackCompletions: readonly AutocompleteItem[] = [
    { value: "fallback ask", label: "ask", description: t.format("cmdFallbackAskDescription") },
    { value: "fallback block", label: "block", description: t.format("cmdFallbackBlockDescription") },
  ];
  const escalationCompletions: readonly AutocompleteItem[] = [
    { value: "escalation judge", label: "judge", description: t.format("cmdEscalationJudgeDescription") },
    { value: "escalation tiny", label: "tiny", description: t.format("cmdEscalationTinyDescription") },
    { value: "escalation smol", label: "smol", description: t.format("cmdEscalationSmolDescription") },
  ];

  const scriptCompletions: readonly AutocompleteItem[] = [
    { value: "script off", label: "off", description: t.format("cmdScriptOffDescription") },
    { value: "script judge", label: "judge", description: t.format("cmdScriptJudgeDescription") },
    { value: "script tiny", label: "tiny", description: t.format("cmdScriptTinyDescription") },
    { value: "script small", label: "small", description: t.format("cmdScriptSmallDescription") },
  ];

  return (argumentPrefix: string): AutocompleteItem[] | null => {
    const normalized = argumentPrefix.trimStart().toLowerCase();
    if (normalized.startsWith("display ")) {
      const prefix = normalized.slice("display ".length).trimStart();
      const matches = displayCompletions.filter((item) => item.label.startsWith(prefix));
      return matches.length > 0 ? matches : null;
    }
    if (normalized.startsWith("escalation ")) {
      const prefix = normalized.slice("escalation ".length).trimStart();
      const matches = escalationCompletions.filter((item) => item.label.startsWith(prefix));
      return matches.length > 0 ? matches : null;
    }
    if (normalized.startsWith("fallback ")) {
      const prefix = normalized.slice("fallback ".length).trimStart();
      const matches = fallbackCompletions.filter((item) => item.label.startsWith(prefix));
      return matches.length > 0 ? matches : null;
    }
    if (normalized.startsWith("risk ")) {
      const prefix = normalized.slice("risk ".length).trimStart();
      const matches = riskCompletions.filter((item) => item.label.startsWith(prefix));
      return matches.length > 0 ? matches : null;
    }
    if (normalized.startsWith("script ")) {
      const prefix = normalized.slice("script ".length).trimStart();
      const matches = scriptCompletions.filter((item) => item.label.startsWith(prefix));
      return matches.length > 0 ? matches : null;
    }
    if (normalized.includes(" ")) return null;
    const matches = commandCompletions.filter((item) => item.value.startsWith(normalized));
    return matches.length > 0 ? matches : null;
  };
}

/** The current settings as one localized line for the status command,
 *  naming the stage-1 lane and script entry mode. */
async function statusText(modeManager: ModeManager, t: I18n, nativeJudge: NativeJudge, ctx: ExtensionCtx): Promise<string> {
  if (!modeManager.isEnabled()) return t.format("statusDisabled");
  const lane = (await nativeJudge.resolve(ctx)) ? t.format("statusJudgeNative") : t.format("statusJudgeChat");
  return t.format(
    "statusEnabled",
    modeManager.getDisplay(),
    modeManager.getBlockRisk(),
    modeManager.getFallback(),
    lane,
    modeManager.getEscalation(),
    modeManager.getScriptReview(),
  );
}

/** Register the /auto-approve slash command. */
export function registerAutoApproveCommand(
  pi: Pick<ExtensionAPI, "registerCommand">,
  modeManager: ModeManager,
  t: I18n,
  nativeJudge: NativeJudge,
): void {
  pi.registerCommand("auto-approve", {
    description: t.format("cmdDescription"),
    getArgumentCompletions: createAutoApproveCompletionProvider(t),
    handler: async (args: unknown, ctx: ExtensionCtx) => {
      const arg = String(args ?? "").trim().toLowerCase();
      if (arg === "") {
        const next = !modeManager.isEnabled();
        modeManager.setEnabled(next);
        showCommandResult(ctx, next ? t.format("switchEnabled") : t.format("switchDisabled"));
      } else if (arg === "on") {
        modeManager.setEnabled(true);
        showCommandResult(ctx, t.format("switchEnabled"));
      } else if (arg === "off") {
        modeManager.setEnabled(false);
        showCommandResult(ctx, t.format("switchDisabled"));
      } else if (arg === "status") {
        showCommandResult(ctx, await statusText(modeManager, t, nativeJudge, ctx));
      } else if (arg === "display") {
        showCommandResult(ctx, t.format("displayStatus", modeManager.getDisplay()));
      } else if (arg === "risk") {
        showCommandResult(ctx, t.format("riskStatus", modeManager.getBlockRisk()));
      } else if (arg.startsWith("display ")) {
        const value = arg.slice("display ".length).trim();
        if (!(DISPLAY_VALUES as readonly string[]).includes(value)) {
          showCommandResult(ctx, t.format("help"));
          return;
        }
        const result = await modeManager.setDisplay(value);
        const message = result === "saved" ? "switchDisplay"
          : result === "project" ? "switchDisplayProject" : "switchDisplayUnsaved";
        showCommandResult(ctx, t.format(message, value));
      } else if (arg.startsWith("risk ")) {
        const value = arg.slice("risk ".length).trim();
        if (!(BLOCK_RISK_VALUES as readonly string[]).includes(value)) {
          showCommandResult(ctx, t.format("help"));
          return;
        }
        modeManager.setBlockRisk(value);
        showCommandResult(ctx, t.format("switchRisk", value));
      } else if (arg === "fallback") {
        showCommandResult(ctx, t.format("fallbackStatus", modeManager.getFallback()));
      } else if (arg.startsWith("fallback ")) {
        const value = arg.slice("fallback ".length).trim();
        if (!(FALLBACK_VALUES as readonly string[]).includes(value)) {
          showCommandResult(ctx, t.format("help"));
          return;
        }
        modeManager.setFallback(value);
        showCommandResult(ctx, t.format("fallbackSwitched", value));
      } else if (arg === "escalation") {
        showCommandResult(ctx, t.format("escalationStatus", modeManager.getEscalation()));
      } else if (arg.startsWith("escalation ")) {
        const value = arg.slice("escalation ".length).trim();
        if (!(ESCALATION_VALUES as readonly string[]).includes(value)) {
          showCommandResult(ctx, t.format("help"));
          return;
        }
        modeManager.setEscalation(value);
        showCommandResult(ctx, t.format("escalationSwitched", value));
      } else if (arg === "script") {
        showCommandResult(ctx, t.format("scriptStatus", modeManager.getScriptReview()));
      } else if (arg.startsWith("script ")) {
        const value = arg.slice("script ".length).trim();
        if (!(SCRIPT_REVIEW_VALUES as readonly string[]).includes(value)) {
          showCommandResult(ctx, t.format("help"));
          return;
        }
        modeManager.setScriptReview(value);
        showCommandResult(ctx, t.format("scriptSwitched", value));
      } else {
        showCommandResult(ctx, t.format("help"));
      }
    },
  });
}

/**
 * Auto Approve extension orchestrator.
 *
 * Thin by design: each concern lives in its own module; this class only
 * constructs the collaborators and registers the shadowed bash and eval
 * tools, the slash command, system guidance, and the shutdown hook. It ALWAYS
 * registers — the active flag gates behavior per call, so
 * `/auto-approve` can toggle it at runtime in a host that loaded the
 * plugin with active=false.
 */
export class AutoApprove {
  readonly configStore: ConfigStore;
  readonly modeManager: ModeManager;
  readonly invoker: JudgeInvoker;
  readonly deepInvoker: JudgeInvoker;
  readonly contextGatherer: SessionContextGatherer;
  readonly nativeJudge: NativeJudge;
  private readonly logger: LoggerLike;
  private readonly t: I18n;
  private readonly gates: ToolGate[];
  private disposed = false;

  constructor(
    private readonly pi: ExtensionAPI,
    options: AutoApproveOptions = {},
  ) {
    this.logger = options.logger ?? new Logger();
    this.t = options.i18n ?? createI18n(detectLang());
    this.configStore = new ConfigStore(this.logger, options.configDir, options.home, options.cwd);
    const modeManager = new ModeManager(this.configStore);
    this.modeManager = modeManager;

    const host = new HostResolver(this.logger, options.hostRuntime);
    const launch: HostLaunchSpec =
      host.resolve() ??
      (this.logger.log("auto-approve: host unresolved; subprocess review unavailable, applying configured fallback if no reviewer clears the operation"),
      { command: "auto-approve-unavailable", prefixArgs: [] });
    const invokerOptions = {
      idleMs: this.configStore.config.idleMs,
      analysisTimeoutMs: this.configStore.config.timeoutMs,
    };
    this.invoker = new JudgeInvoker(launch, this.logger, invokerOptions, options.childFactory);
    this.contextGatherer = new SessionContextGatherer(this.logger);
    this.deepInvoker = new JudgeInvoker(
      launch,
      this.logger,
      invokerOptions,
      options.deepChildFactory ?? makeDeepChildFactory(launch),
    );
    this.nativeJudge = options.nativeJudge ?? new HostNativeJudge(this.logger);
    const gateDeps = {
      config: this.configStore,
      contextGatherer: this.contextGatherer,
      i18n: this.t,
      logger: this.logger,
      invoker: this.invoker,
      deepInvoker: this.deepInvoker,
      nativeJudge: this.nativeJudge,
    };
    this.gates = [new BashGate(gateDeps), new EvalGate(gateDeps)];
  }

  /** Register tools, runtime controls, per-request guidance, and cleanup. */
  register(): void {
    for (const gate of this.gates) gate.register(this.pi);
    registerAutoApproveCommand(this.pi, this.modeManager, this.t, this.nativeJudge);
    this.pi.on("before_agent_start", (event) => {
      if (!this.modeManager.isEnabled()) return;
      return {
        systemPrompt: typeof event.systemPrompt === "string"
          ? `${event.systemPrompt}\n\n${SAFE_CALL_GUIDANCE}`
          : [...event.systemPrompt, SAFE_CALL_GUIDANCE],
      };
    });
    this.pi.on("session_shutdown", async () => {
      if (this.disposed) return;
      this.disposed = true;
      await this.invoker.dispose();
      await this.deepInvoker.dispose();
    });
  }
}

// Extension host expects a default export: (pi) => void, registering hooks.
export default function autoApprove(pi: ExtensionAPI): void {
  new AutoApprove(pi).register();
}