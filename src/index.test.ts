/**
 * index tests: /auto-approve command handler behavior (toggle / on / off /
 * status / display / risk / help), completion arrays in both locales,
 * runtime persistence round-trips, and factory registration.
 */

import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import autoApprove, {
  AutoApprove,
  createAutoApproveCompletionProvider,
  registerAutoApproveCommand,
  showCommandResult,
} from "./index";
import { ConfigStore } from "./config";
import { ModeManager } from "./mode-manager";
import { createI18n } from "./i18n";
import type { I18n } from "./i18n";
import type { NativeJudge } from "./native-judge";
import type { AutocompleteItem, ExtensionAPI, ExtensionCtx, LoggerLike } from "./types";

const quietLogger: LoggerLike = { log: () => {} };
const t = createI18n("en");

/** No native lane: stage 1 runs on the RPC chat judge. */
const chatOnly: NativeJudge = { resolve: async () => undefined };

const tmpDirs: string[] = [];
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-index-"));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface RegisteredCommand {
  name: string;
  description: string;
  getArgumentCompletions: (prefix: string) => AutocompleteItem[] | null;
  handler: (args: unknown, ctx: ExtensionCtx) => void | Promise<void>;
}

function makeCommandPi(): {
  pi: ExtensionAPI;
  command: () => RegisteredCommand;
} {
  let command: RegisteredCommand | null = null;
  const pi = {
    on: () => {},
    sendMessage: () => {},
    registerCommand: (name: string, def: RegisteredCommand) => {
      command = { ...def, name };
    },
    exec: async () => ({ code: 0, stdout: "", stderr: "" }),
    registerTool: () => {},
    zod: {
      object: (spec: unknown) => spec,
      string: () => ({ describe: () => ({}), optional: () => ({}) } as unknown as never),
      number: () => ({ describe: () => ({}), optional: () => ({}) } as unknown as never),
      boolean: () => ({ describe: () => ({}), optional: () => ({}) } as unknown as never),
      enum: (values: readonly string[]) => values,
    },
  } as unknown as ExtensionAPI;
  return {
    pi,
    command: () => {
      if (!command) throw new Error("command not registered");
      return command;
    },
  };
}

interface CmdCtx {
  ctx: ExtensionCtx;
  messages: string[];
}

function makeCommandCtx(): CmdCtx {
  const messages: string[] = [];
  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    ui: {
      confirm: async () => false,
      setStatus: () => {},
      notify: (msg: string) => {
        messages.push(msg);
      },
    },
  } as unknown as ExtensionCtx;
  return { ctx, messages };
}

function makeModeManager(configDir: string): ModeManager {
  return new ModeManager(new ConfigStore(quietLogger, configDir, configDir, configDir));
}

async function runCommand(
  modeManager: ModeManager,
  handler: RegisteredCommand["handler"],
  args: string,
  ctx: ExtensionCtx,
): Promise<void> {
  await handler(args, ctx);
}

// ── command handler: toggling and explicit states ───────────────────

describe("/auto-approve handler", () => {
  test("escalation command reports, validates, and persists all three ceilings", async () => {
    const configDir = tmpDir();
    const modeManager = makeModeManager(configDir);
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, modeManager, t, chatOnly);
    for (const level of ["judge", "tiny", "smol"] as const) {
      const { ctx, messages } = makeCommandCtx();
      await command().handler(`escalation ${level}`, ctx);
      expect(new ConfigStore(quietLogger, configDir, configDir, configDir).config.escalation).toBe(level);
      await command().handler("escalation", ctx);
      expect(messages.at(-1)).toContain(level);
    }
    const { ctx, messages } = makeCommandCtx();
    await command().handler("escalation unlimited", ctx);
    expect(messages[0]).toContain("/auto-approve");
    expect(new ConfigStore(quietLogger, configDir, configDir, configDir).config.escalation).toBe("smol");
  });

  test("script command reports, validates, and persists script entry modes", async () => {
    const configDir = tmpDir();
    const modeManager = makeModeManager(configDir);
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, modeManager, t, chatOnly);
    const initial = makeCommandCtx();
    await command().handler("script", initial.ctx);
    expect(initial.messages[0]).toContain("script entry mode: tiny");
    for (const level of ["off", "judge", "tiny", "small"] as const) {
      const { ctx, messages } = makeCommandCtx();
      await command().handler(`script ${level}`, ctx);
      expect(new ConfigStore(quietLogger, configDir, configDir, configDir).config.scriptReview).toBe(level);
      await command().handler("script", ctx);
      expect(messages.at(-1)).toContain(`script entry mode: ${level}`);
    }
    // Legacy stored "smol" is not a public slash-command value.
    const legacy = makeCommandCtx();
    await command().handler("script smol", legacy.ctx);
    expect(legacy.messages[0]).toContain("/auto-approve");
    expect(legacy.messages[0]).toContain("script <off|judge|tiny|small>");
    expect(new ConfigStore(quietLogger, configDir, configDir, configDir).config.scriptReview).toBe("small");
    const { ctx, messages } = makeCommandCtx();
    await command().handler("script unlimited", ctx);
    expect(messages[0]).toContain("/auto-approve");
    expect(messages[0]).toContain("script <off|judge|tiny|small>");
    expect(new ConfigStore(quietLogger, configDir, configDir, configDir).config.scriptReview).toBe("small");
    const status = makeCommandCtx();
    await command().handler("status", status.ctx);
    expect(status.messages[0]).toContain("script entry small");
  });

  test("no argument toggles active and persists the switch", async () => {
    const configDir = tmpDir();
    const modeManager = makeModeManager(configDir);
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, modeManager, t, chatOnly);
    const cmd = command();
    expect(cmd.name).toBe("auto-approve");

    const { ctx, messages } = makeCommandCtx();
    await runCommand(modeManager, cmd.handler, "", ctx);
    expect(messages).toEqual(["auto-approve disabled."]);
    expect(fs.readFileSync(path.join(configDir, "auto-approve.json"), "utf-8")).toContain('"active": false');

    // A fresh store in the same directory sees the persisted state.
    const reloaded = new ConfigStore(quietLogger, configDir, configDir, configDir);
    expect(reloaded.config.active).toBe(false);

    // Second no-arg call toggles back on.
    const second = makeCommandCtx();
    await runCommand(modeManager, cmd.handler, "", second.ctx);
    expect(second.messages).toEqual(["auto-approve enabled."]);
    const reloaded2 = new ConfigStore(quietLogger, configDir, configDir, configDir);
    expect(reloaded2.config.active).toBe(true);
  });

  test("no argument toggles a legacy enabled file to active and retires the old key", async () => {
    const configDir = tmpDir();
    fs.writeFileSync(
      path.join(configDir, "auto-approve.json"),
      JSON.stringify({ enabled: false, display: "marker" }),
    );
    const modeManager = makeModeManager(configDir);
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, modeManager, t, chatOnly);
    const cmd = command();
    expect(modeManager.isEnabled()).toBe(false);

    let { ctx, messages } = makeCommandCtx();
    await runCommand(modeManager, cmd.handler, "", ctx);
    expect(messages).toEqual(["auto-approve enabled."]);
    expect(JSON.parse(fs.readFileSync(path.join(configDir, "auto-approve.json"), "utf-8"))).toEqual({
      display: "marker",
      active: true,
    });

    ({ ctx, messages } = makeCommandCtx());
    await runCommand(modeManager, cmd.handler, "", ctx);
    expect(messages).toEqual(["auto-approve disabled."]);
    expect(JSON.parse(fs.readFileSync(path.join(configDir, "auto-approve.json"), "utf-8"))).toEqual({
      display: "marker",
      active: false,
    });
  });

  test("on / off set explicitly", async () => {
    const modeManager = makeModeManager(tmpDir());
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, modeManager, t, chatOnly);
    const cmd = command();

    modeManager.setEnabled(false);
    let { ctx, messages } = makeCommandCtx();
    await runCommand(modeManager, cmd.handler, "on", ctx);
    expect(messages).toEqual(["auto-approve enabled."]);
    expect(modeManager.isEnabled()).toBe(true);

    ({ ctx, messages } = makeCommandCtx());
    await runCommand(modeManager, cmd.handler, "off", ctx);
    expect(messages).toEqual(["auto-approve disabled."]);
    expect(modeManager.isEnabled()).toBe(false);
  });

  test("display <mode> validates, switches, and persists", async () => {
    const configDir = tmpDir();
    const modeManager = makeModeManager(configDir);
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, modeManager, t, chatOnly);
    const cmd = command();

    let { ctx, messages } = makeCommandCtx();
    await runCommand(modeManager, cmd.handler, "display marker", ctx);
    expect(messages).toEqual(["display set to marker."]);
    expect(fs.readFileSync(path.join(configDir, "auto-approve.json"), "utf-8")).toContain('"display": "marker"');
    expect(new ConfigStore(quietLogger, configDir, configDir, configDir).config.display).toBe("marker");

    // An unknown display value does not throw — it shows the help.
    ({ ctx, messages } = makeCommandCtx());
    await runCommand(modeManager, cmd.handler, "display loud", ctx);
    expect(messages[0]).toContain("usage: /auto-approve");
    expect(messages[0]).toContain("display <off|marker|toast|both>");

    ({ ctx, messages } = makeCommandCtx());
    await runCommand(modeManager, cmd.handler, "display toast", ctx);
    expect(messages).toEqual(["display set to toast."]);
    expect(new ConfigStore(quietLogger, configDir, configDir, configDir).config.display).toBe("toast");
  });

  test("display changes reach the OMP user setting that wins on restart", async () => {
    const configDir = tmpDir();
    const pluginsDir = path.join(configDir, ".omp", "plugins");
    const lockfile = path.join(pluginsDir, "omp-plugins.lock.json");
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(lockfile, JSON.stringify({ settings: { "auto-approve": { display: "both", active: false } } }));
    const store = new ConfigStore(quietLogger, configDir, configDir, configDir, async (display) => {
      const config = JSON.parse(fs.readFileSync(lockfile, "utf-8"));
      config.settings["auto-approve"].display = display;
      fs.writeFileSync(lockfile, JSON.stringify(config));
    });
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, new ModeManager(store), t, chatOnly);
    const { ctx, messages } = makeCommandCtx();

    await command().handler("display marker", ctx);

    expect(messages).toEqual(["display set to marker."]);
    const reloaded = new ConfigStore(quietLogger, configDir, configDir, configDir);
    expect(reloaded.config.display).toBe("marker");
    expect(reloaded.config.active).toBe(false);
    expect(fs.existsSync(store.configPath)).toBe(false);
  });

  test("display is session-only under a project override", async () => {
    const configDir = tmpDir();
    const projectDir = path.join(configDir, ".omp");
    fs.mkdirSync(projectDir);
    fs.writeFileSync(path.join(projectDir, "plugin-overrides.json"), JSON.stringify({
      settings: { "auto-approve": { display: "both" } },
    }));
    const manager = makeModeManager(configDir);
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, manager, t, chatOnly);
    const { ctx, messages } = makeCommandCtx();

    await command().handler("display off", ctx);

    expect(messages).toEqual(["display set to off for this session; the project override is unchanged."]);
    expect(manager.getDisplay()).toBe("off");
    expect(makeModeManager(configDir).getDisplay()).toBe("both");
    expect(fs.existsSync(path.join(configDir, "auto-approve.json"))).toBe(false);
  });

  test("display reports an OMP write failure without claiming a save", async () => {
    const configDir = tmpDir();
    const pluginsDir = path.join(configDir, ".omp", "plugins");
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, "omp-plugins.lock.json"), JSON.stringify({
      settings: { "auto-approve": { display: "both" } },
    }));
    const store = new ConfigStore(quietLogger, configDir, configDir, configDir, async () => {
      throw new Error("host settings are read-only");
    });
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, new ModeManager(store), t, chatOnly);
    const { ctx, messages } = makeCommandCtx();

    await command().handler("display off", ctx);

    expect(messages).toEqual(["could not save display mode off."]);
    expect(store.config.display).toBe("both");
    expect(fs.existsSync(store.configPath)).toBe(false);
  });

  test("risk <level> validates, switches, and persists", async () => {
    const configDir = tmpDir();
    const modeManager = makeModeManager(configDir);
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, modeManager, t, chatOnly);
    const cmd = command();

    let { ctx, messages } = makeCommandCtx();
    await runCommand(modeManager, cmd.handler, "risk medium", ctx);
    expect(messages).toEqual(["block risk set to medium."]);
    expect(fs.readFileSync(path.join(configDir, "auto-approve.json"), "utf-8")).toContain('"blockRisk": "medium"');
    expect(new ConfigStore(quietLogger, configDir, configDir, configDir).config.blockRisk).toBe("medium");

    ({ ctx, messages } = makeCommandCtx());
    await runCommand(modeManager, cmd.handler, "risk extreme", ctx);
    expect(messages[0]).toContain("usage: /auto-approve");
  });

  test("unknown arguments show the help, never throw", async () => {
    const modeManager = makeModeManager(tmpDir());
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, modeManager, t, chatOnly);
    const cmd = command();

    const { ctx, messages } = makeCommandCtx();
    await runCommand(modeManager, cmd.handler, "bogus", ctx);
    expect(messages[0]).toContain("usage: /auto-approve");
  });

  test("fallback <mode> validates, switches, and persists", async () => {
    const configDir = tmpDir();
    const modeManager = makeModeManager(configDir);
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, modeManager, t, chatOnly);
    const cmd = command();

    let { ctx, messages } = makeCommandCtx();
    await runCommand(modeManager, cmd.handler, "fallback ask", ctx);
    expect(messages).toEqual([t.format("fallbackSwitched", "ask")]);
    expect(fs.readFileSync(path.join(configDir, "auto-approve.json"), "utf-8")).toContain('"fallback": "ask"');
    expect(new ConfigStore(quietLogger, configDir, configDir, configDir).config.fallback).toBe("ask");

    ({ ctx, messages } = makeCommandCtx());
    await runCommand(modeManager, cmd.handler, "fallback yolo", ctx);
    expect(messages[0]).toContain("usage: /auto-approve");
  });

  test("bare fallback reports the current policy", async () => {
    const modeManager = makeModeManager(tmpDir());
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, modeManager, t, chatOnly);
    const cmd = command();

    let { ctx, messages } = makeCommandCtx();
    await runCommand(modeManager, cmd.handler, "fallback", ctx);
    expect(messages).toEqual([t.format("fallbackStatus", "block")]); // default

    modeManager.setFallback("ask");
    ({ ctx, messages } = makeCommandCtx());
    await runCommand(modeManager, cmd.handler, "fallback", ctx);
    expect(messages).toEqual([t.format("fallbackStatus", "ask")]);
  });

  test("bare display reports the current display mode", async () => {
    const modeManager = makeModeManager(tmpDir());
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, modeManager, t, chatOnly);
    const cmd = command();

    let { ctx, messages } = makeCommandCtx();
    await runCommand(modeManager, cmd.handler, "display", ctx);
    expect(messages).toEqual(["display mode: toast"]);

    await modeManager.setDisplay("marker");
    ({ ctx, messages } = makeCommandCtx());
    await runCommand(modeManager, cmd.handler, "display", ctx);
    expect(messages).toEqual(["display mode: marker"]);
  });

  test("bare risk reports the current block risk level", async () => {
    const modeManager = makeModeManager(tmpDir());
    const { pi, command } = makeCommandPi();
    registerAutoApproveCommand(pi, modeManager, t, chatOnly);
    const cmd = command();

    let { ctx, messages } = makeCommandCtx();
    await runCommand(modeManager, cmd.handler, "risk", ctx);
    expect(messages).toEqual(["block risk: high"]); // default

    modeManager.setBlockRisk("medium");
    ({ ctx, messages } = makeCommandCtx());
    await runCommand(modeManager, cmd.handler, "risk", ctx);
    expect(messages).toEqual(["block risk: medium"]);
  });

});

// ── completions: both locales ────────────────────────────────────────

describe("completion provider", () => {
  test("empty prefix lists root items alphabetically (en)", () => {
    const items = createAutoApproveCompletionProvider(createI18n("en"))("");
    expect(items?.map((i) => i.value)).toEqual(["display", "escalation", "fallback", "off", "on", "risk", "script", "status"]);
    expect(items?.[0]?.description).toBe("set where approval markers appear (off|marker|toast|both)");
  });

  test("empty prefix lists root items alphabetically (zh)", () => {
    const items = createAutoApproveCompletionProvider(createI18n("zh"))("");
    expect(items?.map((i) => i.value)).toEqual(["display", "escalation", "fallback", "off", "on", "risk", "script", "status"]);
    expect(items?.find((i) => i.value === "on")?.description).toBe("启用 auto-approve");
  });

  for (const [language, rootDescription, descriptions] of [
    ["en", "set the highest review tier (judge|tiny|smol)", ["judge only", "escalate up to tiny", "escalate up to smol"]],
    ["zh", "设置最高复核层级 (judge|tiny|smol)", ["仅使用 judge", "最多升级至 tiny", "最多升级至 smol"]],
  ] as const) {
    test(`escalation completions expose every ceiling (${language})`, () => {
      const provider = createAutoApproveCompletionProvider(createI18n(language));
      expect(provider("")?.find((item) => item.value === "escalation")?.description).toBe(rootDescription);
      expect(provider("escalation ")?.map((item) => item.value)).toEqual(["escalation judge", "escalation tiny", "escalation smol"]);
      expect(provider("escalation ")?.map((item) => item.description)).toEqual([...descriptions]);
      expect(provider("escalation t")?.map((item) => item.value)).toEqual(["escalation tiny"]);
      expect(provider("escalation nope")).toBeNull();
    });
  }

  for (const [language, rootDescription, descriptions] of [
    ["en", "set script entry mode (off|judge|tiny|small); escalation caps it", ["no script analysis; ordinary judge-first review", "judge-first for detected scripts", "start detected scripts at tiny (default)", "start detected scripts at small (@smol)"]],
    ["zh", "设置脚本入口模式 (off|judge|tiny|small);受 escalation 上限约束", ["不进行脚本分析,使用普通的裁判优先审查", "检测到的脚本使用裁判优先流程", "检测到的脚本从 tiny 开始(默认)", "检测到的脚本从 small 开始(@smol)"]],
  ] as const) {
    test(`script completions expose every entry mode (${language})`, () => {
      const provider = createAutoApproveCompletionProvider(createI18n(language));
      expect(provider("")?.find((item) => item.value === "script")?.description).toBe(rootDescription);
      expect(provider("script ")?.map((item) => item.value)).toEqual(["script off", "script judge", "script tiny", "script small"]);
      expect(provider("script ")?.map((item) => item.description)).toEqual([...descriptions]);
      expect(provider("script t")?.map((item) => item.value)).toEqual(["script tiny"]);
      expect(provider("script s")?.map((item) => item.value)).toEqual(["script small"]);
      expect(provider("script o")?.map((item) => item.value)).toEqual(["script off"]);
      expect(provider("script smol")).toBeNull();
      expect(provider("script nope")).toBeNull();
    });
  }

  test("root prefix filters by value prefix", () => {
    const provider = createAutoApproveCompletionProvider(t);
    expect(provider("on")?.map((i) => i.value)).toEqual(["on"]);
    expect(provider("off")?.map((i) => i.value)).toEqual(["off"]);
    expect(provider("zzz")).toBeNull();
  });

  test("display <prefix> lists the four display values", () => {
    const provider = createAutoApproveCompletionProvider(t);
    expect(provider("display ")?.map((i) => i.value)).toEqual([
      "display off",
      "display marker",
      "display toast",
      "display both",
    ]);
    expect(provider("display ma")?.map((i) => i.value)).toEqual(["display marker"]);
    expect(provider("display t")?.map((i) => i.value)).toEqual(["display toast"]);
    expect(provider("display nope")).toBeNull();
  });

  test("risk <prefix> lists the two risk levels", () => {
    const provider = createAutoApproveCompletionProvider(t);
    expect(provider("risk ")?.map((i) => i.value)).toEqual(["risk medium", "risk high"]);
    expect(provider("risk h")?.map((i) => i.value)).toEqual(["risk high"]);
  });

  test("fallback <prefix> lists the two fallback policies", () => {
    const provider = createAutoApproveCompletionProvider(t);
    expect(provider("fallback ")?.map((i) => i.value)).toEqual(["fallback ask", "fallback block"]);
    expect(provider("fallback a")?.map((i) => i.value)).toEqual(["fallback ask"]);
    expect(provider("fallback nope")).toBeNull();
  });

  test("fallback descriptions state ask-once/no-UI and block-without-prompt", () => {
    const ask = createI18n("en").format("cmdFallbackAskDescription").toLowerCase();
    const block = createI18n("en").format("cmdFallbackBlockDescription").toLowerCase();
    expect(ask).toContain("allow once");
    expect(ask).toContain("no ui");
    expect(block).toContain("block");
    expect(block).not.toContain("prompt");
  });

  test("two-word prefixes that are not display/risk return null", () => {
    const provider = createAutoApproveCompletionProvider(t);
    expect(provider("on extra")).toBeNull();
    expect(provider("status extra")).toBeNull();
  });
});

// ── factory registration ─────────────────────────────────────────────

function makeZodStub() {
  const field = { describe: () => field, optional: () => field };
  return {
    object: (spec: unknown) => spec,
    string: () => field,
    number: () => field,
    boolean: () => field,
    enum: (values: readonly string[]) => values,
  };
}

describe("AutoApprove factory", () => {
  test("register() exposes the bash and eval shadows and the lifecycle hooks", async () => {
    type StartHandler = (
      event: { systemPrompt: string | string[] },
      ctx: ExtensionCtx,
    ) => void | { systemPrompt: string | string[] } | Promise<void | { systemPrompt: string | string[] }>;
    const configDir = tmpDir();
    const tools: Array<{ name: string; approval?: string; description: string }> = [];
    type ShutdownHandler = () => Promise<void>;
    const shutdownHandlers: ShutdownHandler[] = [];
    const startHandlers: StartHandler[] = [];
    const pi = {
      on: (...[event, handler]: ["session_shutdown", ShutdownHandler] | ["before_agent_start", StartHandler]) => {
        if (event === "session_shutdown") shutdownHandlers.push(handler);
        if (event === "before_agent_start") startHandlers.push(handler);
      },
      sendMessage: () => {},
      registerCommand: () => {},
      exec: async () => ({ code: 0, stdout: "", stderr: "" }),
      registerTool: (tool: { name: string; approval?: string; description: string }) => tools.push(tool),
      zod: makeZodStub(),
    } as unknown as ExtensionAPI;

    // No host binary: host resolution fails and the plugin must still
    // register (subprocess review is then unavailable and the configured
    // fallback applies when no reviewer clears an operation).
    const plugin = new AutoApprove(pi, {
      logger: quietLogger,
      i18n: t,
      configDir,
      home: configDir,
      cwd: configDir,
      hostRuntime: { execPath: path.join(configDir, "no-such-host"), argv1: undefined },
      childFactory: () => {
        throw new Error("no child in this test");
      },
    });
    plugin.register();

    expect(tools.map((x) => x.name)).toEqual(["bash", "eval"]);
    expect(tools[0]?.approval).toBe("exec");

    expect(startHandlers).toHaveLength(1);
    const start = startHandlers[0]!;
    const { ctx } = makeCommandCtx();
    const hostSections = ["Host system instructions", "Host session instructions"];
    const hostText = hostSections.join("\n\n");
    const arrayResult = await start({ systemPrompt: hostSections }, ctx);
    const guidance = Array.isArray(arrayResult?.systemPrompt) ? arrayResult.systemPrompt.at(-1) ?? "" : "";
    expect(guidance).toContain("stdout, stderr (including errors), and eval return values");
    expect(guidance).toContain("redact sensitive values before they reach tool results");
    expect(guidance.split("Before running a call,")).toHaveLength(2);
    // Assessment failures need a one-time interactive Allow and are
    // not unsafety verdicts; scanner overflow follows the same policy.
    expect(guidance).toContain("explicit one-time user approval in interactive ask mode");
    expect(guidance).toContain("Shell scanner overflow uses the same policy without AI review.");
    expect(guidance).toContain("Headless sessions cannot obtain an approval dialog, so a denial there is final.");
    expect(hostSections).toEqual(["Host system instructions", "Host session instructions"]);
    expect(arrayResult?.systemPrompt).toEqual([...hostSections, guidance]);
    expect((await start({ systemPrompt: hostText }, ctx))?.systemPrompt).toBe(`${hostText}\n\n${guidance}`);

    plugin.modeManager.setEnabled(false);
    expect(await start({ systemPrompt: hostSections }, ctx)).toBeUndefined();
    expect(await start({ systemPrompt: hostText }, ctx)).toBeUndefined();

    // The shutdown hook disposes the judge invoker without throwing.
    await shutdownHandlers[0]?.();
  });

  test("the default export constructs and registers", () => {
    const configDir = tmpDir();
    const pi = {
      on: () => {},
      sendMessage: () => {},
      registerCommand: () => {},
      exec: async () => ({ code: 0, stdout: "", stderr: "" }),
      registerTool: () => {},
      zod: makeZodStub(),
    } as unknown as ExtensionAPI;
    // The default export is not injectable (host paths); it must still
    // construct with the real HOME isolated to the temp dir.
    const realHome = process.env.HOME;
    process.env.HOME = configDir;
    try {
      autoApprove(pi);
    } finally {
      if (realHome === undefined) delete process.env.HOME;
      else process.env.HOME = realHome;
    }
  });
});

// ── showCommandResult: notify prefers setStatus fallback ─────────────

describe("showCommandResult", () => {
  test("uses ui.notify when present", () => {
    const notifications: string[] = [];
    const ctx = {
      hasUI: true,
      ui: {
        confirm: async () => false,
        setStatus: () => {},
        notify: (msg: string) => notifications.push(msg),
      },
    } as unknown as ExtensionCtx;
    showCommandResult(ctx, "hello");
    expect(notifications).toEqual(["hello"]);
  });

  test("falls back to a status row that is cleared after the schedule", () => {
    const statuses: Array<[string, string | undefined]> = [];
    const ctx = {
      hasUI: true,
      ui: {
        confirm: async () => false,
        setStatus: (id: string, text: string | undefined) => statuses.push([id, text]),
      },
    } as unknown as ExtensionCtx;
    showCommandResult(ctx, "hello", (callback) => callback());
    expect(statuses[0]?.[1]).toBe("hello");
    expect(statuses.at(-1)?.[1]).toBeUndefined();
  });
});