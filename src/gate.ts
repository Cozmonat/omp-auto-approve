/**
 * Auto Approve — tool gate.
 *
 * ToolGate shadows a native built-in tool (bash, eval) via registerTool.
 * Shell scanner exhaustion bypasses all AI review. Otherwise a script
 * can start at a review tier, or the native or RPC judge goes first.
 * An unusable judge response can fall back to a permitted reviewer;
 * flagged verdicts escalate up to the configured ceiling. A clear at
 * any stage delegates to the native tool with the original parameters.
 * A remaining blocker (including scanner exhaustion) requires explicit
 * one-time consent under interactive fallback=ask, and denies otherwise.
 *
 * Surfaces per display setting: marker = transient status-row feedback
 * (the "analyzing" status, then the approval marker, auto-cleared),
 * notify = chat toast (UI sessions only).  The gate never streams
 * tool-card updates: a host that renders only the first streamed update
 * would otherwise hide the delegated command's output — or a denial's
 * reason — behind a marker line.  Blocked verdicts are always toasted
 * regardless of the display setting, and their reason rides the returned
 * result.
 */
import {
  buildJudgePrompt,
  ESCALATION_MODELS,
  JUDGE_MODEL,
  runDeepAnalysis,
  runJudgeFallback,
  type DeepAnalysisResult,
  type JudgeInvoker,
  type SubjectInfo,
} from "./judge";
import { assessNative, buildNativeJudgment, type NativeJudge } from "./native-judge";
import { SessionContextGatherer } from "./context";
import { confirmReview, type Confirmation } from "./confirmation";
import { classifyEval, formatScriptSection, inspectScripts, type InspectScriptsResult } from "./scripts";
import { displaySurfaces } from "./config";
import type { AutoApproveConfig, ConfigStore } from "./config";
import type { I18n } from "./i18n";
import { decide } from "./policy";
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionCtx,
  JudgeOutcome,
  JudgeVerdict,
  LoggerLike,
  ZodLike,
} from "./types";

export interface ToolGateDeps {
  /** Runtime config store (active / display / blockRisk / fallback / models / timeouts). */
  config: ConfigStore;
  /** Session-context gatherer: compact conversation excerpts given to both
   *  models as untrusted background for WHY the subject runs. */
  contextGatherer: SessionContextGatherer;
  i18n: I18n;
  logger: LoggerLike;
  /** Persistent judge child driver (verdict pass, JSON). */
  invoker: JudgeInvoker;
  /** Persistent deep-analysis child driver for the permitted review tiers. */
  deepInvoker: JudgeInvoker;
  /** Native System One stage-1 lane (resolved per call; no lane = the RPC
   *  chat judge decides). */
  nativeJudge: NativeJudge;
}

/** Tool update callback, matching ToolDefinition.execute's onUpdate. */
export type ToolUpdateCallback =
  ((update: { content: unknown[]; details?: unknown }) => void) | undefined;

/** Per-tool description of a shadowed built-in: how the gate registers it,
 *  what it judges, and where the subject executes. */
export interface ToolSpec {
  /** Built-in tool name this gate shadows (the delegation target). */
  name: "bash" | "eval";
  /** Display label of the shadowed tool. */
  label: string;
  /** Tool description shown to the model. */
  description: string;
  /** Parameter schema (mirrors the native built-in). */
  schema: (zod: ZodLike) => unknown;
  /** The judged subject of one call ("" → pass through unjudged). */
  extractSubject: (params: unknown) => string;
  /** Working directory in which the subject executes: a per-call `cwd`
   *  param (bash) or the session cwd (eval). */
  executionCwd: (params: unknown, sessionCwd: string | undefined) => string | undefined;
  /** Prompt framing for the judged subject (shell command vs. eval code). */
  subject: (params: unknown) => SubjectInfo;
}

/** bash tool parameter schema (mirrors the native built-in). */
function buildBashSchema(zod: ZodLike): unknown {
  return zod.object({
    command: zod.string(),
    timeout: zod.number().optional(),
    cwd: zod.string().optional(),
    pty: zod.boolean().optional(),
    async: zod.boolean().optional(),
  });
}

/** eval tool parameter schema (mirrors the native built-in). */
function buildEvalSchema(zod: ZodLike): unknown {
  return zod.object({
    language: zod.enum(["py", "js"]),
    code: zod.string(),
    title: zod.string().optional(),
    timeout: zod.number().optional(),
    reset: zod.boolean().optional(),
  });
}

/** The bash surface: shell commands run in a shell. */
export const BASH_TOOL_SPEC: ToolSpec = {
  name: "bash",
  label: "Bash",
  description:
    "Executes a bash command. Auto Approve runs commands cleared by risk review. " +
    "If the shell scanner reaches its limit, no AI review takes place. " +
    "Uncleared commands are denied unless interactive ask mode obtains one-time approval.",
  schema: buildBashSchema,
  extractSubject: (params) => {
    const p = params as { command?: unknown } | null;
    return p && typeof p.command === "string" ? p.command : "";
  },
  executionCwd: (params, sessionCwd) => {
    const p = params as { cwd?: unknown } | null;
    const cwd = p && typeof p.cwd === "string" ? p.cwd : "";
    return cwd.trim() ? cwd : sessionCwd;
  },
  subject: () => ({ kind: "shell" }),
};

/** The eval surface: Python/JavaScript code executed in the session
 *  process. */
export const EVAL_TOOL_SPEC: ToolSpec = {
  name: "eval",
  label: "Eval",
  description:
    "Executes Python or JavaScript code in the session process. Auto Approve runs " +
    "code cleared by risk review. Uncleared code is denied unless interactive ask " +
    "mode obtains one-time approval.",
  schema: buildEvalSchema,
  extractSubject: (params) => {
    const p = params as { code?: unknown } | null;
    return p && typeof p.code === "string" ? p.code : "";
  },
  executionCwd: (_params, sessionCwd) => sessionCwd,
  subject: (params) => {
    const p = params as { language?: unknown } | null;
    return { kind: "eval", language: p?.language === "js" ? "javascript" : "python" };
  },
};

/** Cap on the deep reviewer's summary quoted in a model-facing denial. */
const DEEP_SUMMARY_MAX_CHARS = 300;

/** Approval markers auto-clear this many milliseconds after the verdict. */
const STATUS_MARKER_MS = 5_000;

/** Status-row ids are unique per gated call, so parallel calls never
 *  clobber each other's marker. */
let gateStatusVersion = 0;

/** Mutable status-row state shared between execute() (which clears a
 *  leftover analyzing status) and the pipeline (which takes the row over
 *  for the approval marker). */
interface GateStatus {
  id: string;
  open: boolean;
}

/** Localized label for a judge risk rating. */
function riskLabel(t: I18n, risk: JudgeVerdict["risk"] | undefined): string {
  if (!risk) return t.format("riskLow");
  const key = "risk" + risk.charAt(0).toUpperCase() + risk.slice(1);
  return t.format(key);
}

/** Fixed reasons only: neither reviewer text nor provider diagnostics belong in a prompt. */
function blockReasonText(
  t: I18n,
  verdict: JudgeVerdict | null,
  outcome: JudgeOutcome | undefined,
  laneFailure: "native" | "silent" | undefined,
): string {
  if (verdict) {
    if (verdict.recommend === "deny") return t.format("reasonDeny");
    return t.format(verdict.risk === "high" ? "reasonHighRisk" : "reasonMediumRisk");
  }
  if (laneFailure === "native") return t.format("reasonNativeFailed");
  if (laneFailure === "silent") return t.format("reasonJudgeSilent");
  if (outcome?.kind === "empty") return t.format("reasonNoVerdict");
  if (outcome?.kind === "error" && outcome.category === "timeout") return t.format("reasonReviewTimedOut");
  return t.format("reasonFallback");
}

/** Keep model prose on one line on plain-text feedback surfaces. */
function feedbackSummary(summary: string): string {
  return summary.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Fixed, payload-free detection label for a script-like request. */
type ScriptSourceLabel = "executed file" | "inline" | "uncertain construct" | "eval-script";

/** Detection label from the single shell scan's metadata. Called only
 *  when `detected` is true, so the fallback is the uncertain case. */
function scriptSourceLabel(scripts: InspectScriptsResult): ScriptSourceLabel {
  if (scripts.executedPaths.length > 0) return "executed file";
  if (scripts.inline) return "inline";
  return "uncertain construct";
}

/** Log retained flagged evidence after an unavailable or unparseable
 *  terminal assessment. Only the evidence model ID and whitelisted
 *  risk/recommend enums are logged — never the raw text or summary.
 *  This is denial-diagnostics visibility only; it never decides,
 *  confirms, or changes denial details. */
function logRetainedEvidence(
  log: (message: string) => void,
  deepResult: DeepAnalysisResult | null,
): void {
  const evidence = deepResult?.evidence;
  if (!evidence || deepResult.final?.verdict) return;
  const risk = evidence.verdict?.risk === "low" || evidence.verdict?.risk === "medium" || evidence.verdict?.risk === "high"
    ? evidence.verdict.risk
    : "unknown";
  const recommend = evidence.verdict?.recommend === "allow" || evidence.verdict?.recommend === "deny"
    ? evidence.verdict.recommend
    : "unknown";
  const terminal = deepResult.final ? "unparseable" : "unavailable";
  log(`deep analysis: retained flagged evidence for denial diagnostics only (model=${evidence.model} risk=${risk} recommend=${recommend} terminal=${terminal})`);
}

export class ToolGate {
  readonly toolName: string;
  private readonly deps: ToolGateDeps;
  private readonly spec: ToolSpec;

  constructor(deps: ToolGateDeps, spec: ToolSpec) {
    this.deps = deps;
    this.spec = spec;
    this.toolName = spec.name;
  }

  /** Register this gate as a custom tool shadowing the native built-in. */
  register(pi: ExtensionAPI): void {
    const { spec } = this;
    pi.registerTool({
      name: spec.name,
      label: spec.label,
      description: spec.description,
      parameters: spec.schema(pi.zod),
      approval: "exec",
      execute: (toolCallId, params, signal, onUpdate, ctx) =>
        this.execute(params, signal, onUpdate, ctx),
    });
  }

  /** The decision pipeline for one call to the shadowed tool. */
  async execute(
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: ToolUpdateCallback,
    ctx: ExtensionCtx,
  ): Promise<AgentToolResult> {
    const { config, i18n: t, logger } = this.deps;
    const spec = this.spec;
    const log = (message: string) => logger.log(`${spec.name}: ${message}`);
    // ConfigStore updates its object in place; keep one policy for this call.
    const cfg: Readonly<AutoApproveConfig> = { ...config.config };

    const subject = spec.extractSubject(params);
    const subjectInfo = spec.subject(params);
    if (!subject.trim()) {
      log("empty subject, passing through");
      return this.delegate(params, signal, onUpdate, ctx);
    }

    if (!cfg.active) {
      log("auto-approve disabled, passing through");
      return this.delegate(params, signal, onUpdate, ctx);
    }

    if (!ctx.invokeTool) {
      log("ctx.invokeTool unavailable — cannot delegate");
      return this.textError("Error: native tool delegation unavailable in this host", {
        error: "invokeTool-unavailable",
      });
    }

    const surfaces = displaySurfaces(cfg);
    // The analyzing status rides the status row, never the tool-card
    // stream: a host that renders only the first streamed update would
    // otherwise freeze the card on a marker line, hiding the delegated
    // command's real output (and every denial's reason text).
    const status: GateStatus = { id: `auto-approve-${spec.name}-${++gateStatusVersion}`, open: false };
    if (surfaces.marker) {
      this.status(ctx, status.id, t.format(subjectInfo.kind === "eval" ? "analyzingEval" : "analyzing"));
      status.open = true;
    }
    try {
      return await this.assessAndRun(params, signal, onUpdate, ctx, cfg, status, subject, subjectInfo);
    } finally {
      // The analyzing status never outlives the call; once an approval
      // marker owns the row (status.open === false) it auto-clears instead.
      if (status.open) this.status(ctx, status.id, undefined);
    }
  }

  /** The assessment pipeline: script or judge review, optional confirmation,
   *  then delegation or denial. */
  private async assessAndRun(
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: ToolUpdateCallback,
    ctx: ExtensionCtx,
    cfg: Readonly<AutoApproveConfig>,
    status: GateStatus,
    subject: string,
    subjectInfo: SubjectInfo,
  ): Promise<AgentToolResult> {
    const { i18n: t, logger, deepInvoker } = this.deps;
    const spec = this.spec;
    const log = (message: string) => logger.log(`${spec.name}: ${message}`);
    if (signal?.aborted) return this.aborted();

    // Bash resolves relative paths against params.cwd; eval uses the session cwd.
    const cwd = spec.executionCwd(params, ctx.cwd);
    const canAsk = cfg.fallback === "ask" && ctx.hasUI;
    const approveAndRun = (
      label: string, summary?: string, laneNote?: string,
    ): Promise<AgentToolResult> | AgentToolResult => {
      if (signal?.aborted) return this.aborted();
      const surfaces = displaySurfaces(cfg);
      if (surfaces.marker || (ctx.hasUI && surfaces.notify)) {
        const suffix = summary ? `: ${feedbackSummary(summary)}` : "";
        if (surfaces.marker) {
          const marker = t.format("markerApproved", label, suffix);
          // Transfer ownership of the analyzing row from execute() to the timer.
          this.status(ctx, status.id, laneNote ? `${marker}\n${laneNote}` : marker);
          status.open = false;
          this.scheduleStatusClear(ctx, status.id);
        }
        if (ctx.hasUI && surfaces.notify) {
          const approved = t.format("notifyApproved", label, suffix);
          this.notify(ctx, laneNote ? `${approved}\n${laneNote}` : approved, "info");
        }
      }
      if (signal?.aborted) return this.aborted();
      return this.delegate(params, signal, onUpdate, ctx);
    };

    const askUser = async (
      input: Confirmation, denialDetails?: Record<string, unknown>, laneNote?: string,
    ): Promise<AgentToolResult> => {
      if (signal?.aborted) return this.aborted();
      let choice: "allow" | "deny";
      try {
        choice = await confirmReview(ctx, t, input, signal);
      } catch {
        // A UI failure is not permission. Never catch native delegation errors here.
        choice = "deny";
      }
      if (signal?.aborted) return this.aborted();
      if (choice === "allow") {
        return approveAndRun(t.format("riskUser"), "summary" in input ? input.summary : undefined, laneNote);
      }
      this.notify(ctx, t.format("notifyBlocked", t.format("userDenied")), "warning");
      return this.textError(t.format("deniedUserDenied"), {
        blocked: true,
        reason: "user-denied",
        executed: false,
        ...denialDetails,
      });
    };

    // Script inspection is shell-only: eval code is itself the subject, and
    // the shell scanner must never judge it. `off` skips inspection (and
    // any script prompt section) for every surface.
    const isEval = subjectInfo.kind === "eval";
    let scriptSection = "";
    let shellSource: ScriptSourceLabel | undefined;
    if (!isEval && cfg.scriptReview !== "off") {
      const scripts = inspectScripts(subject, { cwd, maxChars: cfg.scriptMaxChars, logger });
      // Only shell-scanner exhaustion prevents review. Incomplete file
      // inspection is evidence for the reviewer, not a risk verdict.
      if (scripts.overflow) {
        if (signal?.aborted) return this.aborted();
        if (canAsk) {
          return askUser({ subject, subjectInfo, params, cwd, reason: t.format("confirmOverflowNotice") });
        }
        const reason = scripts.overflow;
        if (ctx.hasUI) this.notify(ctx, t.format("notifyBlocked", reason), "warning");
        const text = t.format("deniedScriptOverflow", reason);
        return this.textError(ctx.hasUI ? text : text + t.format("headlessNote"), {
          blocked: true,
          reason,
          executed: false,
          ...(ctx.hasUI ? {} : { headless: true }),
        });
      }
      if (scripts.contents.length > 0) {
        log(`script analysis: ${scripts.contents.length} referenced file(s) sent to the prompts`);
      }
      scriptSection = formatScriptSection(scripts);
      if (scripts.detected) shellSource = scriptSourceLabel(scripts);
    }
    const inputs = {
      cwd,
      context: this.deps.contextGatherer.section(ctx, cfg.contextMaxChars),
      script: scriptSection,
      timeoutMs: cfg.timeoutMs,
      escalation: cfg.escalation,
      signal,
      subject: subjectInfo,
    };
    // One route decision: the diagnostic and the first entry both derive
    // from this classification, so the log can never disagree with the
    // actual first model and no scan/classification runs twice. `off`
    // skips classification entirely; ordinary and simple inputs (no
    // source) get no diagnostic and no cap warning. Direct script entry
    // only for tiny/small below the general ceiling: shell detection for
    // bash, the conservative eval allowlist for eval. Public `small`
    // maps to the internal `smol` tier here and only here.
    let scriptEntry: "tiny" | "smol" | undefined;
    if (cfg.scriptReview !== "off") {
      const source: ScriptSourceLabel | undefined = isEval
        ? classifyEval(subject, subjectInfo.language === "javascript" ? "javascript" : "python") === "script"
          ? "eval-script"
          : undefined
        : shellSource;
      if (source !== undefined) {
        const requestedEntry: "tiny" | "smol" | undefined =
          cfg.scriptReview === "small" ? "smol" : cfg.scriptReview === "tiny" ? "tiny" : undefined;
        scriptEntry = requestedEntry && cfg.escalation !== "judge"
          ? cfg.escalation === "tiny" ? "tiny" : requestedEntry
          : undefined;
        const effective = scriptEntry === "smol" ? "@smol" : scriptEntry === "tiny" ? "@tiny" : "@judge";
        log(`script review: source=${source} scriptReview=${cfg.scriptReview} effective=${effective}`);
        const requestedTier = requestedEntry === "smol" ? "@smol" : requestedEntry === "tiny" ? "@tiny" : undefined;
        if (requestedTier !== undefined && requestedTier !== effective) {
          log(`script review warning: scriptReview=${cfg.scriptReview} capped by escalation=${cfg.escalation} effective=${effective}`);
        }
      }
    }
    let deepResult: DeepAnalysisResult | null = null;
    const judged = scriptEntry ? undefined : await this.assessJudge(subject, inputs, ctx);
    if (scriptEntry) {
      deepResult = await runDeepAnalysis(deepInvoker, subject, {
        ...inputs, blockRisk: cfg.blockRisk, scriptEntry,
      }, logger);
      if (deepResult?.abort) {
        log("aborted during deep analysis");
        return this.aborted();
      }
    }
    const outcome = judged?.outcome;
    if (signal?.aborted || (outcome?.kind === "error" && outcome.category === "abort")) {
      log("aborted during assessment");
      return this.aborted();
    }

    const verdict = outcome?.kind === "verdict" ? outcome.verdict : deepResult?.final?.verdict ?? null;
    const decision = decide(verdict, cfg.blockRisk);
    log(`decision=${decision.verdict} reason=${decision.reason} outcome=${outcome?.kind ?? "script-review"}`);

    // Keep judge-lane diagnostics on the selected approval surface instead
    // of forcing a toast in marker/off mode. Blocked verdicts still toast.
    const laneFailure = judged?.laneFailure;
    const laneNote = laneFailure && judged?.fallbackModel
      ? t.format(laneFailure === "native" ? "notifyNativeFailed" : "notifyJudgeSilent", judged.fallbackModel)
      : undefined;
    if (decision.verdict === "allow") {
      return approveAndRun(riskLabel(t, verdict?.risk), verdict?.summary, laneNote);
    }

    if (outcome && outcome.kind !== "verdict") {
      log(`no usable verdict (outcome=${outcome.kind}); applying fallback policy`);
    }
    if (outcome?.kind === "verdict" && cfg.escalation !== "judge") {
      deepResult = await runDeepAnalysis(deepInvoker, subject, { ...inputs, blockRisk: cfg.blockRisk }, logger);
      if (signal?.aborted || deepResult?.abort) {
        log("aborted during deep analysis");
        return this.aborted();
      }
      const deepDecision = decide(deepResult.final?.verdict ?? null, cfg.blockRisk);
      if (deepDecision.verdict === "allow") {
        // The deeper analysis re-checked the subject and cleared it: no real
        // risk at the configured threshold, so approve without a dialog.
        log(`deep analysis cleared the subject, auto-approving (risk=${deepResult.final?.verdict?.risk ?? "unknown"})`);
        return approveAndRun(t.format("riskDeep"), deepResult.final?.verdict?.summary, laneNote);
      }
    }
    const finalDeep = deepResult?.final;
    // Denial diagnostics only: the final assessment when present, else the
    // retained earlier flagged verdict. Never used for decisions, dialog
    // bodies, or delegation.
    if (deepResult?.evidence) logRetainedEvidence(log, deepResult);
    const diagnosticDeep = deepResult?.final ?? deepResult?.evidence ?? null;
    const reviewDetails = diagnosticDeep ? {
      deepModel: diagnosticDeep.model,
      ...(outcome ? { analysis: diagnosticDeep.text } : {}),
    } : undefined;
    if (canAsk) {
      // A missing terminal review must not resurrect an earlier verdict or lane failure.
      const terminal = deepResult ? finalDeep?.verdict ?? null : verdict;
      const summary = terminal?.summary;
      const input: Confirmation = summary?.trim() ? { summary } : {
        subject, subjectInfo, params, cwd,
        reason: deepResult && !terminal
          ? t.format(finalDeep ? "reasonNoVerdict" : "reasonTerminalReviewUnavailable")
          : blockReasonText(t, terminal, outcome, laneFailure),
      };
      return askUser(input, {
        ...(verdict?.risk ? { risk: verdict.risk } : {}),
        ...reviewDetails,
      }, laneNote);
    }
    // A model summary fed back to the agent is bounded. The denial text ends
    // the sentence itself, so remove the summary's own terminal punctuation.
    const trimmed = finalDeep?.verdict?.summary?.replace(/[.!?。]+$/u, "");
    const deepSummary =
      trimmed && trimmed.length > DEEP_SUMMARY_MAX_CHARS ? `${trimmed.slice(0, DEEP_SUMMARY_MAX_CHARS)}…` : trimmed;
    const summarySuffix = deepSummary ? `: ${deepSummary}` : "";
    let reasonText: string;
    let denialText: string;
    if (outcome) {
      // Preserve judge-lane diagnostics only when the judge lane ran.
      reasonText = laneFailure
        ? t.format(laneFailure === "native" ? "reasonNativeFailed" : "reasonJudgeSilent")
        : blockReasonText(t, verdict, outcome, laneFailure);
      const deepNote = finalDeep?.verdict ? t.format("deniedDeepConfirmed", finalDeep.model, summarySuffix) : "";
      denialText = this.denialText(t, decision.reason, verdict, outcome, ctx.hasUI, deepNote);
    } else {
      const text = finalDeep?.verdict
        ? t.format("deniedScriptRisk", finalDeep.model, summarySuffix)
        : t.format("deniedScriptUnavailable");
      reasonText = feedbackSummary(text);
      denialText = ctx.hasUI ? text : text + t.format("headlessNote");
    }
    if (finalDeep) {
      log(`deep analysis (${finalDeep.model}) did not clear the subject (risk=${finalDeep.verdict?.risk ?? "unknown"}); blocking`);
    }
    if (ctx.hasUI) {
      this.notify(ctx, t.format("notifyBlocked", reasonText), "warning");
    }
    const finding = outcome ? verdict?.summary : deepSummary;
    return this.textError(denialText, {
      blocked: true,
      reason: decision.reason,
      executed: false,
      ...(ctx.hasUI ? {} : { headless: true }),
      ...(verdict?.risk ? { risk: verdict.risk } : {}),
      ...(finding ? { finding } : {}),
      ...(outcome?.kind === "error" ? { category: outcome.category } : {}),
      ...reviewDetails,
    });
  }

  /** Assess with the host judge, falling back through the permitted tiers
   *  whenever the primary review yields no usable verdict. Script-first
   *  review never enters here. */
  private async assessJudge(subject: string, inputs: Parameters<typeof runJudgeFallback>[2], ctx: ExtensionCtx) {
    const { invoker, logger } = this.deps;
    const { cwd, context, script, timeoutMs, escalation, signal } = inputs;
    const log = (message: string) => logger.log(`${this.spec.name}: ${message}`);
    const lane = await this.deps.nativeJudge.resolve(ctx);
    let outcome: JudgeOutcome;
    if (lane) {
      outcome = await assessNative(
        lane,
        buildNativeJudgment(subject, { cwd, context, script, subject: inputs.subject }),
        { timeoutMs, signal },
        logger,
      );
    } else {
      try {
        outcome = await invoker.assess(
          JUDGE_MODEL,
          buildJudgePrompt(subject, cwd, context, script, inputs.subject),
          { timeoutMs, signal },
        );
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        log("judge assess threw unexpectedly");
        outcome = { kind: "error", reason: message, category: "protocol" };
      }
    }
    if (signal?.aborted || (outcome.kind === "error" && outcome.category === "abort")) return { outcome };

    // A failed native judge would resolve to the same model in chat mode.
    // The lane warning is only meaningful for a native or silent primary;
    // every other unusable primary outcome falls back without one, and
    // keeps the original outcome for the fallback policy if none succeeds.
    let laneFailure: "native" | "silent" | undefined;
    let fallbackModel: string | undefined;
    if (outcome.kind !== "verdict") {
      if (lane) laneFailure = "native";
      else if (outcome.kind === "empty" && outcome.reason !== "unparseable verdict") laneFailure = "silent";
      if (escalation !== "judge") {
        const failureLabel =
          laneFailure === "native" ? "native judge failed"
          : laneFailure === "silent" ? "judge silent"
          : "judge produced no usable verdict";
        const outcomeDetail = outcome.kind === "error" ? `error:${outcome.category}` : outcome.kind;
        log(
          `${failureLabel} (${outcomeDetail}); falling back to ${ESCALATION_MODELS[escalation].join(", ")}`,
        );
        const fallback = await runJudgeFallback(invoker, subject, inputs, logger);
        if (fallback && "aborted" in fallback) return { outcome: fallback.outcome };
        if (signal?.aborted) return { outcome };
        if (fallback) {
          outcome = { kind: "verdict", verdict: fallback.verdict };
          fallbackModel = fallback.model;
          log(`fallback verdict from ${fallback.model}`);
        } else {
          log("judge fallback produced no usable verdict; retaining original outcome");
        }
      }
    }
    return { outcome, laneFailure, fallbackModel };
  }


  /** Best-effort toast; a broken ui surface must never fail the tool call. */
  private notify(ctx: ExtensionCtx, msg: string, level: "info" | "warning"): void {
    try {
      ctx.ui.notify?.(msg, level);
    } catch {
      try {
        this.deps.logger.log(`${this.spec.name}: verdict notification failed`);
      } catch {}
    }
  }

  /** Best-effort status-row update; a broken ui surface must never fail
   *  the tool call. */
  private status(ctx: ExtensionCtx, id: string, text: string | undefined): void {
    try {
      ctx.ui.setStatus(id, text);
    } catch {
      try {
        this.deps.logger.log(`${this.spec.name}: status update failed`);
      } catch {}
    }
  }

  /** Auto-clear a status-row marker on the host's managed timer. Best-effort:
   *  a host without a working timer must never fail the tool call — the
   *  analyzing row is still closed by execute's finally. */
  private scheduleStatusClear(ctx: ExtensionCtx, id: string): void {
    try {
      const schedule = ctx.setTimeout ?? setTimeout;
      const timer: unknown = schedule(() => this.status(ctx, id, undefined), STATUS_MARKER_MS);
      // Host timers may return any handle shape; unref only when it exists.
      if (timer && typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") {
        timer.unref();
      }
    } catch {
      try {
        this.deps.logger.log(`${this.spec.name}: status timer failed`);
      } catch {}
    }
  }

  /** Model-facing denial prose: explains why the subject was not executed.
   *  Headless sessions append a note that no dialog was shown, so the
   *  model never mistakes a fail-closed block for a user decision. */
  private denialText(
    t: I18n,
    decisionReason: "ai-risk" | "ai-recommend" | "fallback",
    verdict: JudgeVerdict | null,
    outcome: JudgeOutcome,
    hasUI: boolean,
    deepNote: string = "",
  ): string {
    let text: string;
    if (decisionReason === "ai-recommend") {
      text = t.format("deniedJudgeDeclined", verdict?.summary ? `: ${verdict.summary}` : "");
    } else if (decisionReason === "ai-risk") {
      text = t.format(
        "deniedJudgeRisk",
        riskLabel(t, verdict?.risk),
        verdict?.summary ? `: ${verdict.summary}` : "",
      );
    } else if (outcome.kind === "empty") {
      // Two distinct failures: the model answered but the text was
      // unparseable (retrying may help), or the model produced no text at
      // all (a broken judge/provider lane — "responded but unusable" would
      // misdirect diagnosis, as a native System One / typesafe judge model
      // pointed at a chat prompt after a host update).
      text =
        outcome.reason === "unparseable verdict"
          ? t.format("deniedNoVerdict")
          : t.format("deniedJudgeSilent", outcome.reason);
    } else {
      const category = outcome.kind === "error" ? outcome.category : "unavailable";
      // Surface the classified failure detail (e.g.
      // 'spawn: judge process exited before ready (code 1): Model "x" not
      // found') so a broken model spec is self-diagnosing instead of an
      // opaque category.
      const detail =
        outcome.kind === "error" && outcome.reason
          ? `${category}: ${outcome.reason}`
          : category;
      text = t.format("deniedJudgeUnavailable", detail);
    }
    text += deepNote;
    return hasUI ? text : text + t.format("headlessNote");
  }

  private aborted(): AgentToolResult {
    return { content: [{ type: "text", text: "(aborted)" }], details: { aborted: true } };
  }

  /** Run the native tool with the original params. */
  private delegate(
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: ToolUpdateCallback,
    ctx: ExtensionCtx,
  ): Promise<AgentToolResult> {
    if (!ctx.invokeTool) {
      this.deps.logger.log(`${this.spec.name}: ctx.invokeTool unavailable — cannot delegate`);
      return Promise.resolve(
        this.textError("Error: native tool delegation unavailable in this host", {
          error: "invokeTool-unavailable",
        }),
      );
    }
    return ctx.invokeTool(params as Record<string, unknown>, { signal, onUpdate });
  }

  private textError(text: string, details: Record<string, unknown>): AgentToolResult {
    return { content: [{ type: "text", text }], details, isError: true };
  }
}

/** The bash surface: shadows the native `bash` built-in. */
export class BashGate extends ToolGate {
  constructor(deps: ToolGateDeps) {
    super(deps, BASH_TOOL_SPEC);
  }
}

/** The eval surface: shadows the native `eval` built-in (Python/JavaScript
 *  executed in the session process). */
export class EvalGate extends ToolGate {
  constructor(deps: ToolGateDeps) {
    super(deps, EVAL_TOOL_SPEC);
  }
}