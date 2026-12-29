/**
 * Auto Approve — configuration.
 *
 * Loads JSON config from ~/.omp/agent/auto-approve.json (or ~/.pi/agent/...)
 * and deep-merges over defaults.  OMP plugin settings (omp plugin config /
 * the settings UI) win over the config file; the config file wins over
 * defaults.  Encapsulates config + paths so callers don't repeat
 * directory-resolution logic.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { SCRIPT_BYTE_BUDGET } from "./scripts";
import type { LoggerLike } from "./types";

/** Where approval markers appear for auto-approved operations.
 *  Blocked verdicts are always visible regardless of this setting. */
export type DisplayMode = "off" | "marker" | "toast" | "both";
/** Minimum judge risk level that blocks an operation. */
export type BlockRisk = "medium" | "high";
/** Policy for crossed risk thresholds and unusable verdicts. */
export type FallbackMode = "ask" | "block";
/** Model tier used for review routing and escalation. */
export type EscalationLevel = "judge" | "tiny" | "smol";
/** Public script-review entry mode. Distinct from EscalationLevel: `off`
 *  disables script analysis (ordinary judge-first review), `judge` keeps
 *  judge-first script review, `tiny` starts at @tiny, and `small` starts
 *  at the @smol tier (mapped internally only at the routing boundary).
 *  The legacy stored value `smol` normalizes to `small`. */
export type ScriptReviewMode = "off" | "judge" | "tiny" | "small";
export const SCRIPT_REVIEW_VALUES: readonly ScriptReviewMode[] = ["off", "judge", "tiny", "small"];

export interface AutoApproveConfig {
  /** Master switch. false = pass-through to the native bash tool. */
  active: boolean;
  /** Where approval markers appear: off | marker | toast | both. */
  display: DisplayMode;
  /** Judge risk level at or above which an operation is blocked. */
  blockRisk: BlockRisk;
  /** Policy when the risk threshold is crossed or no usable verdict
   *  arrives: "ask" offers a one-time Allow/Deny dialog only in an
   *  interactive UI — showing the final reviewer's summary when one
   *  exists, otherwise the full operation with execution context and a
   *  localized reason (scanner exhaustion goes straight to the local
   *  dialog with no reviewer involved). Denial, cancellation, and any
   *  non-explicit answer block; "block" denies without asking
   *  (fail-closed default). */
  fallback: FallbackMode;
  /** Highest permitted review tier. Default smol preserves full escalation. */
  escalation: EscalationLevel;
  /** Script review entry mode; bounded by the general escalation ceiling.
   *  `off` disables script analysis; `judge` is judge-first script review;
   *  `tiny`/`small` start direct script review at @tiny/@smol. */
  scriptReview: ScriptReviewMode;
  /** Per-assessment window in ms. 0 = no timeout. Default 30s. */
  timeoutMs: number;
  /** Idle lifetime of the persistent judge child, in ms.
   *  0 = keep alive until session end. Default 10 minutes. */
  idleMs: number;
  /** Session-context budget for the judge prompts: how many characters of
   *  conversation excerpts (original task, latest request, recent plan
   *  text) the models see as background for WHY the command runs.
   *  0 = command-only judgement (no conversation context).  Default 3000. */
  contextMaxChars: number;
  /** Per-file character limit for source sent to reviewers, within the
   *  shared 196608-byte budget for up to three executed files per command.
   *  Defaults to 196608. 0 disables content reads but keeps metadata
   *  inspection. Reviewers are told when inspection is incomplete. */
  scriptMaxChars: number;
}

/** Parse a stored script-review value, normalizing the legacy `smol`
 *  spelling to the public `small`. Returns undefined for malformed values. */
function normalizeScriptReview(value: unknown): ScriptReviewMode | undefined {
  if (value === "smol") return "small";
  return (SCRIPT_REVIEW_VALUES as readonly unknown[]).includes(value)
    ? value as ScriptReviewMode
    : undefined;
}

export const DEFAULT_CONFIG: AutoApproveConfig = {
  active: true,
  display: "toast",
  blockRisk: "high",
  fallback: "block",
  escalation: "smol",
  scriptReview: "tiny",
  timeoutMs: 30_000,
  idleMs: 600_000,
  contextMaxChars: 3_000,
  scriptMaxChars: SCRIPT_BYTE_BUDGET,
};

/** Merge user config over defaults; every key falls back to its default
 *  when absent or malformed, so a hand-edited file can never produce an
 *  invalid runtime config. */
export function mergeConfig(user: unknown): AutoApproveConfig {
  if (!user || typeof user !== "object") return { ...DEFAULT_CONFIG };
  const u = user as Record<string, unknown>;
  return {
    active: typeof u.active === "boolean"
      ? u.active
      : typeof u.enabled === "boolean" ? u.enabled : DEFAULT_CONFIG.active,
    display: isDisplayMode(u.display) ? u.display : DEFAULT_CONFIG.display,
    blockRisk: u.blockRisk === "medium" ? "medium" : DEFAULT_CONFIG.blockRisk,
    fallback: u.fallback === "ask" || u.fallback === "block" ? u.fallback : DEFAULT_CONFIG.fallback,
    escalation: u.escalation === "judge" || u.escalation === "tiny" || u.escalation === "smol"
      ? u.escalation : DEFAULT_CONFIG.escalation,
    scriptReview: normalizeScriptReview(u.scriptReview) ?? DEFAULT_CONFIG.scriptReview,
    timeoutMs: typeof u.timeoutMs === "number" && u.timeoutMs >= 0 ? u.timeoutMs : DEFAULT_CONFIG.timeoutMs,
    idleMs: typeof u.idleMs === "number" && u.idleMs >= 0 ? u.idleMs : DEFAULT_CONFIG.idleMs,
    contextMaxChars:
      typeof u.contextMaxChars === "number" && u.contextMaxChars >= 0
        ? u.contextMaxChars
        : DEFAULT_CONFIG.contextMaxChars,
    scriptMaxChars:
      typeof u.scriptMaxChars === "number" && u.scriptMaxChars >= 0
        ? u.scriptMaxChars
        : DEFAULT_CONFIG.scriptMaxChars,
  };
}

/** Package name under which OMP stores this plugin's settings
 *  (omp-plugins.lock.json / plugin-overrides.json). */
const OMP_PLUGIN_NAME = "auto-approve";

function isDisplayMode(value: unknown): value is DisplayMode {
  return value === "off" || value === "marker" || value === "toast" || value === "both";
}

async function writeHostDisplay(display: DisplayMode, lockfile: string): Promise<void> {
  // Use the same lockfile writer as OMP Settings and `omp plugin config set`.
  // These modules are only available inside OMP, not in standalone Bun or pi.
  const [{ PluginManager }, { getPluginsLockfile }] = await Promise.all([
    import("@oh-my-pi/pi-coding-agent/extensibility/plugins"),
    import("@oh-my-pi/pi-utils/dirs"),
  ]);
  if (fs.realpathSync(lockfile) !== fs.realpathSync(getPluginsLockfile())) {
    throw new Error("OMP is using a different plugin settings file");
  }
  await new PluginManager().setPluginSetting(OMP_PLUGIN_NAME, "display", display);
}

/** Setting keys this plugin honors from OMP's plugin-settings stores.
 *  Must stay in sync with the `omp.settings` schema in package.json. */
export const HOST_SETTING_KEYS: readonly string[] = ["active", "display", "blockRisk", "fallback", "escalation", "scriptReview"];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read and parse a JSON file; undefined when absent or unreadable. */
function readJsonFile(file: string): unknown {
  try {
    if (!fs.existsSync(file)) return undefined;
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    return undefined;
  }
}

/** OMP plugins data root (~/.omp/plugins, or $XDG_DATA_HOME/omp/plugins once
 *  the XDG `omp` root exists).  Mirrors the host's plugins-dir resolution.
 *  The optional `home` parameter is for test isolation. */
export function getPluginsDir(home?: string): string {
  const base = home ?? process.env.HOME ?? os.homedir();
  if (process.platform === "linux" || process.platform === "darwin") {
    const xdg = process.env.XDG_DATA_HOME;
    if (xdg) {
      const appRoot = path.join(xdg, "omp");
      if (fs.existsSync(appRoot)) return path.join(appRoot, "plugins");
    }
  }
  return path.join(base, ".omp", "plugins");
}

/** Identity of the stored setting that wins the review switch: its layer
 *  and whether it was written as canonical `active` or legacy `enabled`. */
type ActiveSource = "user.active" | "user.enabled" | "project.active" | "project.enabled";

/** Canonical host settings plus the identity of the winning `active`
 *  source, so a spelling switch at an unchanged value still counts as a
 *  change on refresh. */
interface HostSnapshot {
  settings: Record<string, unknown>;
  activeSource: ActiveSource | undefined;
}

/** Read OMP's plugin settings for this package.
 *  Project overrides (<cwd>/.omp/plugin-overrides.json, then .pi) win over
 *  the user lockfile (<plugins dir>/omp-plugins.lock.json).  The winning
 *  layer is resolved first: a valid `active` there beats a legacy `enabled`
 *  in the same layer, and non-boolean values contribute nothing, so they
 *  cannot override a valid value from a lower layer.  Never throws;
 *  returns {} when the stores are absent or unreadable. */
function readHostSnapshot(cwd: string = process.cwd(), home?: string): HostSnapshot {
  let user: Record<string, unknown> = {};
  const lock = readJsonFile(path.join(getPluginsDir(home), "omp-plugins.lock.json"));
  if (isPlainObject(lock) && isPlainObject(lock.settings) && isPlainObject(lock.settings[OMP_PLUGIN_NAME])) {
    user = lock.settings[OMP_PLUGIN_NAME];
  }
  const project = readProjectPluginSettings(cwd);
  let activeValue: boolean | undefined;
  let activeSource: ActiveSource | undefined;
  const layers: readonly (readonly [Record<string, unknown>, "user" | "project"])[] = project
    ? [[project, "project"], [user, "user"]]
    : [[user, "user"]];
  for (const [record, layer] of layers) {
    if (typeof record.active === "boolean") {
      activeValue = record.active;
      activeSource = `${layer}.active` as ActiveSource;
      break;
    }
    if (typeof record.enabled === "boolean") {
      activeValue = record.enabled;
      activeSource = `${layer}.enabled` as ActiveSource;
      break;
    }
  }
  const settings: Record<string, unknown> = project ? { ...user, ...project } : { ...user };
  delete settings.enabled;
  if (activeValue !== undefined) settings.active = activeValue;
  else delete settings.active;
  return { settings, activeSource };
}

/** Read OMP's plugin settings for this package (canonical form only). */
export function readHostPluginSettings(cwd: string = process.cwd(), home?: string): Record<string, unknown> {
  return readHostSnapshot(cwd, home).settings;
}

function readProjectPluginSettings(cwd: string = process.cwd()): Record<string, unknown> | undefined {
  for (const base of [".omp", ".pi"]) {
    const overrides = readJsonFile(path.join(cwd, base, "plugin-overrides.json"));
    if (!isPlainObject(overrides) || !isPlainObject(overrides.settings)) continue;
    if (isPlainObject(overrides.settings[OMP_PLUGIN_NAME])) {
      return overrides.settings[OMP_PLUGIN_NAME];
    }
  }
}

/** Apply OMP plugin settings over a merged config (host settings win).
 *  Values failing the type/enum check are ignored, so a stale or
 *  mistyped store entry can never break config loading. */
function applyHostSettings(
  config: AutoApproveConfig,
  host: Record<string, unknown>,
  logger?: LoggerLike,
): AutoApproveConfig {
  const applied: string[] = [];
  if (typeof host.active === "boolean") {
    config.active = host.active;
    applied.push("active");
  }
  if (isDisplayMode(host.display)) {
    config.display = host.display;
    applied.push("display");
  }
  if (host.blockRisk === "medium" || host.blockRisk === "high") {
    config.blockRisk = host.blockRisk;
    applied.push("blockRisk");
  }
  if (host.fallback === "ask" || host.fallback === "block") {
    config.fallback = host.fallback;
    applied.push("fallback");
  }
  if (host.escalation === "judge" || host.escalation === "tiny" || host.escalation === "smol") {
    config.escalation = host.escalation;
    applied.push("escalation");
  }
  const scriptReview = normalizeScriptReview(host.scriptReview);
  if (scriptReview !== undefined) {
    config.scriptReview = scriptReview;
    applied.push("scriptReview");
  }
  if (applied.length > 0) logger?.log(`host plugin settings applied: ${applied.join(", ")}`);
  return config;
}

/** Which surfaces show an auto-approval marker for a completed assessment.
 *  Blocked verdicts bypass this mapping entirely (always visible). */
export function displaySurfaces(
  config: Pick<AutoApproveConfig, "display">,
): { marker: boolean; notify: boolean } {
  if (config.display === "off") return { marker: false, notify: false };
  if (config.display === "marker") return { marker: true, notify: false };
  if (config.display === "toast") return { marker: false, notify: true };
  return { marker: true, notify: true };
}

/** Resolve config directory: $HOME/.omp/agent or $HOME/.pi/agent.
 *  Reads the runtime HOME env (falling back to os.homedir()) so a test
 *  that swaps process.env.HOME is isolated from the developer's real
 *  config — os.homedir() is cached at process start and would leak it. */
export function getConfigDir(): string {
  const home = process.env.HOME || os.homedir();
  const ompDir = path.join(home, ".omp", "agent");
  const piDir = path.join(home, ".pi", "agent");
  if (fs.existsSync(ompDir)) return ompDir;
  if (fs.existsSync(piDir)) return piDir;
  return ompDir;
}

/** Keys that may be changed at runtime (written back to disk on persist). */
const PERSISTABLE_KEYS: readonly (keyof AutoApproveConfig)[] = [
  "active", "display", "blockRisk", "fallback", "escalation", "scriptReview",
];

/**
 * Configuration store. File-only settings load once; host settings refresh
 * when config is read, so Settings UI / CLI edits affect the next operation.
 * Runtime mutation and selective write-back let slash commands change only
 * their chosen keys without clobbering user-edited fields.
 */
export class ConfigStore {
  private readonly currentConfig: AutoApproveConfig;
  private hostSnapshot: HostSnapshot;
  readonly configPath: string;
  /** Runtime-changed persistable keys: string-keyed membership table. */
  private dirty: Record<string, true> = {};

  constructor(
    private readonly logger?: LoggerLike,
    configDir?: string,
    private readonly home?: string,
    private readonly cwd?: string,
    private readonly persistHostDisplay = writeHostDisplay,
  ) {
    const dir = configDir ?? getConfigDir();
    this.configPath = path.join(dir, "auto-approve.json");
    this.hostSnapshot = readHostSnapshot(this.cwd, this.home);
    this.currentConfig = applyHostSettings(this.load(), this.hostSnapshot.settings, this.logger);
  }

  /** Apply only changed host keys: unchanged host values must not undo a
   *  more recent slash-command choice or an unrelated runtime setting.
   *  For `active`, a change in the winning source counts even when the
   *  boolean value is unchanged, so a legacy-to-canonical switch (or an
   *  active removal revealing a legacy value) re-applies on refresh. */
  get config(): AutoApproveConfig {
    const snapshot = readHostSnapshot(this.cwd, this.home);
    let merged: AutoApproveConfig | undefined;
    for (const key of HOST_SETTING_KEYS) {
      const changed = key === "active"
        ? snapshot.settings[key] !== this.hostSnapshot.settings[key]
          || snapshot.activeSource !== this.hostSnapshot.activeSource
        : snapshot.settings[key] !== this.hostSnapshot.settings[key];
      if (!changed) continue;
      merged ??= applyHostSettings(this.load(), snapshot.settings, this.logger);
      Object.assign(this.currentConfig, { [key]: merged[key as keyof AutoApproveConfig] });
    }
    this.hostSnapshot = snapshot;
    return this.currentConfig;
  }

  private load(): AutoApproveConfig {
    let raw: unknown;
    try {
      if (fs.existsSync(this.configPath)) {
        raw = JSON.parse(fs.readFileSync(this.configPath, "utf-8"));
        this.logger?.log(`config loaded: ${this.configPath}`);
      } else {
        raw = undefined;
      }
    } catch (e) {
      this.logger?.log(`config load failed, using defaults: ${e instanceof Error ? e.message : String(e)}`);
      raw = undefined;
    }
    return mergeConfig(raw);
  }

  /** Apply a partial change to the in-memory config (immediate effect).
   *  Only persistable keys are remembered; anything else is ignored so a
   *  runtime write can never silently persist a file-only field. */
  update(partial: Partial<AutoApproveConfig>): void {
    const config = this.config;
    for (const key of PERSISTABLE_KEYS) {
      const value = partial[key];
      if (value === undefined) continue;
      this.dirty[key] = true;
      Object.assign(config, { [key]: value });
    }
    this.logger?.log(`config updated: ${Object.keys(this.dirty).join(",")}`);
  }

  /** Save display in whichever user store owns the effective setting.
   *  Read-only project overrides can only be changed for this session. */
  async setDisplay(display: DisplayMode): Promise<"saved" | "project" | "unsaved"> {
    const config = this.config;
    if (isDisplayMode(readProjectPluginSettings(this.cwd)?.display)) {
      config.display = display;
      delete this.dirty.display;
      return "project";
    }
    if (isDisplayMode(this.hostSnapshot.settings.display)) {
      try {
        await this.persistHostDisplay(display, path.join(getPluginsDir(this.home), "omp-plugins.lock.json"));
        if (this.config.display !== display) return "unsaved";
        delete this.dirty.display;
        return "saved";
      } catch (e) {
        this.logger?.log(`host display persist failed: ${e instanceof Error ? e.message : String(e)}`);
        return "unsaved";
      }
    }
    this.update({ display });
    return this.persist() ? "saved" : "unsaved";
  }

  /** Write dirty runtime changes back to the config file, preserving every
   *  other user-authored key. Return false when the write failed. */
  persist(): boolean {
    if (Object.keys(this.dirty).length === 0) return true;
    try {
      let raw: Record<string, unknown> = {};
      if (fs.existsSync(this.configPath)) {
        const parsed: unknown = JSON.parse(fs.readFileSync(this.configPath, "utf-8"));
        if (parsed && typeof parsed === "object") raw = parsed as Record<string, unknown>;
      }
      for (const key of Object.keys(this.dirty)) raw[key] = this.currentConfig[key as keyof AutoApproveConfig];
      // Retire the legacy key only when an intentional active write
      // persists; selective writes of other keys preserve it.
      if (this.dirty.active) delete raw.enabled;
      const dir = path.dirname(this.configPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(raw, null, 2), "utf-8");
      this.dirty = {};
      this.logger?.log(`config persisted: ${this.configPath}`);
      return true;
    } catch (e) {
      this.logger?.log(`config persist failed: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }
}