/**
 * Config tests: defaults, enum parsing, host-settings precedence
 * (project overrides > user lockfile > config file > defaults), selective
 * persist (only runtime-touched keys are written back), and the display
 * surface mapping.
 */

import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ConfigStore,
  DEFAULT_CONFIG,
  displaySurfaces,
  getConfigDir,
  HOST_SETTING_KEYS,
  readHostPluginSettings,
  SCRIPT_REVIEW_VALUES,
} from "./config";

/** Temp HOME with an .omp/agent dir; returns { home, agent, cwd, cleanup }. */
function isolatedHome(): { home: string; agent: string; cwd: string; cleanup: () => void } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "auto-approve-cfg-"));
  const agent = path.join(home, ".omp", "agent");
  fs.mkdirSync(agent, { recursive: true });
  const cwd = path.join(home, "proj");
  fs.mkdirSync(cwd, { recursive: true });
  return { home, agent, cwd, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) };
}

describe("defaults", () => {
  test("a store with no config file and no host settings yields defaults", () => {
    const env = isolatedHome();
    try {
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config).toEqual(DEFAULT_CONFIG);
    } finally {
      env.cleanup();
    }
  });

  test("script review defaults to tiny with a 196_608-character scriptMaxChars budget", () => {
    const env = isolatedHome();
    try {
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.scriptReview).toBe("tiny");
      expect(store.config.scriptMaxChars).toBe(196_608);
    } finally {
      env.cleanup();
    }
  });

});

describe("file parsing", () => {
  for (const [input, expected] of [
    ["judge", "judge"], ["tiny", "tiny"], ["smol", "smol"],
    ["invalid", "smol"], [null, "smol"], [undefined, "smol"],
  ] as const) {
    test(`escalation file value ${String(input)} resolves to ${expected}`, () => {
      const env = isolatedHome();
      try {
        fs.writeFileSync(path.join(env.agent, "auto-approve.json"), JSON.stringify({ escalation: input }));
        expect(new ConfigStore(undefined, env.agent, env.home, env.cwd).config.escalation).toBe(expected);
      } finally {
        env.cleanup();
      }
    });
  }

  test("scriptReview file values load, legacy smol normalizes to small, and malformed values use tiny", () => {
    const env = isolatedHome();
    try {
      for (const [input, expected] of [
        ["off", "off"], ["judge", "judge"], ["tiny", "tiny"], ["small", "small"],
        ["smol", "small"],
        ["invalid", "tiny"], ["SMOL", "tiny"], [123, "tiny"], [null, "tiny"], [undefined, "tiny"],
      ] as const) {
        fs.writeFileSync(path.join(env.agent, "auto-approve.json"), JSON.stringify({ scriptReview: input }));
        expect(new ConfigStore(undefined, env.agent, env.home, env.cwd).config.scriptReview).toBe(expected);
      }
    } finally {
      env.cleanup();
    }
  });

  test("valid enum values load; invalid values fall back to defaults", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ display: "toast", blockRisk: "medium", timeoutMs: 1200 }),
      );
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.display).toBe("toast");
      expect(store.config.blockRisk).toBe("medium");
      expect(store.config.timeoutMs).toBe(1200);
    } finally {
      env.cleanup();
    }
  });

  test("garbage enum values keep the defaults", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ display: "verbose", blockRisk: "critical", timeoutMs: -5 }),
      );
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.display).toBe("toast");
      expect(store.config.blockRisk).toBe("high");
      expect(store.config.timeoutMs).toBe(DEFAULT_CONFIG.timeoutMs);
    } finally {
      env.cleanup();
    }
  });

  test("active=false, unlimited timeout, and context budget load from the file", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ active: false, timeoutMs: 0, contextMaxChars: 1200 }),
      );
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.active).toBe(false);
      expect(store.config.timeoutMs).toBe(0);
      expect(store.config.contextMaxChars).toBe(1200);
    } finally {
      env.cleanup();
    }
  });

  test("legacy JSON enabled resolves to active only when active is absent or non-boolean", () => {
    const env = isolatedHome();
    try {
      for (const [input, expected] of [
        [{ enabled: false }, false],
        [{ enabled: true }, true],
        [{ active: false, enabled: true }, false],
        [{ active: true, enabled: false }, true],
        [{ active: "yes", enabled: false }, false],
        [{ active: 0, enabled: true }, true],
        [{ enabled: "false" }, true],
        [{ active: "yes", enabled: "no" }, true],
      ] as const) {
        fs.writeFileSync(path.join(env.agent, "auto-approve.json"), JSON.stringify(input));
        expect(new ConfigStore(undefined, env.agent, env.home, env.cwd).config.active).toBe(expected);
      }
    } finally {
      env.cleanup();
    }
  });

  test("reading a legacy JSON enabled value does not rewrite the file", () => {
    const env = isolatedHome();
    try {
      const original = JSON.stringify({ enabled: false, display: "marker" });
      fs.writeFileSync(path.join(env.agent, "auto-approve.json"), original);
      expect(new ConfigStore(undefined, env.agent, env.home, env.cwd).config.active).toBe(false);
      expect(fs.readFileSync(path.join(env.agent, "auto-approve.json"), "utf-8")).toBe(original);
    } finally {
      env.cleanup();
    }
  });

  test("contextMaxChars=0 loads (command-only judgement); malformed values keep the default", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ contextMaxChars: 0 }),
      );
      const off = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(off.config.contextMaxChars).toBe(0);
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ contextMaxChars: -100 }),
      );
      const negative = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(negative.config.contextMaxChars).toBe(DEFAULT_CONFIG.contextMaxChars);
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ contextMaxChars: 500 }),
      );
      const custom = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(custom.config.contextMaxChars).toBe(500);
    } finally {
      env.cleanup();
    }
  });

  test("scriptMaxChars=0 loads (content reads disabled); malformed values keep the default", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ scriptMaxChars: 0 }),
      );
      const off = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(off.config.scriptMaxChars).toBe(0);
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ scriptMaxChars: -100 }),
      );
      const negative = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(negative.config.scriptMaxChars).toBe(DEFAULT_CONFIG.scriptMaxChars);
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ scriptMaxChars: 8000 }),
      );
      const custom = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(custom.config.scriptMaxChars).toBe(8000);
    } finally {
      env.cleanup();
    }
  });
});

describe("displaySurfaces", () => {
  test("off hides every surface", () => {
    expect(displaySurfaces({ display: "off" })).toEqual({ marker: false, notify: false });
  });
  test("marker shows only the in-tool marker", () => {
    expect(displaySurfaces({ display: "marker" })).toEqual({ marker: true, notify: false });
  });
  test("toast shows only the assessment toast", () => {
    expect(displaySurfaces({ display: "toast" })).toEqual({ marker: false, notify: true });
  });
  test("both shows the marker and the assessment toast", () => {
    expect(displaySurfaces({ display: "both" })).toEqual({ marker: true, notify: true });
  });
});

describe("host plugin settings", () => {
  test("escalation host precedence and live changes preserve runtime choices until the host value changes", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(path.join(env.agent, "auto-approve.json"), JSON.stringify({ escalation: "judge" }));
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      const hostFile = path.join(pluginsDir, "omp-plugins.lock.json");
      fs.writeFileSync(hostFile, JSON.stringify({ settings: { "auto-approve": { escalation: "tiny" } } }));
      const projectDir = path.join(env.cwd, ".omp");
      fs.mkdirSync(projectDir, { recursive: true });
      const overrideFile = path.join(projectDir, "plugin-overrides.json");
      fs.writeFileSync(overrideFile, JSON.stringify({ settings: { "auto-approve": { escalation: "smol" } } }));
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.escalation).toBe("smol");
      store.update({ escalation: "judge" });
      store.persist();
      expect(store.config.escalation).toBe("judge");
      fs.writeFileSync(overrideFile, JSON.stringify({ settings: { "auto-approve": { escalation: "tiny" } } }));
      expect(store.config.escalation).toBe("tiny");
      fs.unlinkSync(overrideFile);
      fs.writeFileSync(hostFile, JSON.stringify({ settings: { "auto-approve": { escalation: "smol" } } }));
      expect(store.config.escalation).toBe("smol");
      fs.unlinkSync(hostFile);
      expect(store.config.escalation).toBe("judge");
    } finally {
      env.cleanup();
    }
  });

  test("scriptReview host settings: every public value wins, legacy smol normalizes, malformed falls back", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(path.join(env.agent, "auto-approve.json"), JSON.stringify({ scriptReview: "tiny" }));
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      const hostFile = path.join(pluginsDir, "omp-plugins.lock.json");
      for (const [hostValue, expected] of [
        ["off", "off"], ["judge", "judge"], ["tiny", "tiny"], ["small", "small"],
        ["smol", "small"], ["invalid", "tiny"], [null, "tiny"], [123, "tiny"],
      ] as const) {
        fs.writeFileSync(hostFile, JSON.stringify({ settings: { "auto-approve": { scriptReview: hostValue } } }));
        expect(new ConfigStore(undefined, env.agent, env.home, env.cwd).config.scriptReview).toBe(expected);
      }
      // A project override uses the same normalization as the user lockfile.
      const projectDir = path.join(env.cwd, ".omp");
      fs.mkdirSync(projectDir, { recursive: true });
      fs.writeFileSync(
        path.join(projectDir, "plugin-overrides.json"),
        JSON.stringify({ settings: { "auto-approve": { scriptReview: "smol" } } }),
      );
      expect(new ConfigStore(undefined, env.agent, env.home, env.cwd).config.scriptReview).toBe("small");
    } finally {
      env.cleanup();
    }
  });

  test("scriptReview host settings win over the file without replacing explicit budgets", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ scriptReview: "judge", scriptMaxChars: 0 }),
      );
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      const hostFile = path.join(pluginsDir, "omp-plugins.lock.json");
      fs.writeFileSync(hostFile, JSON.stringify({ settings: { "auto-approve": { scriptReview: "smol" } } }));
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.scriptReview).toBe("small");
      expect(store.config.scriptMaxChars).toBe(0);
      store.update({ scriptReview: "tiny" });
      store.persist();
      const onDisk = JSON.parse(fs.readFileSync(store.configPath, "utf-8"));
      expect(onDisk.scriptReview).toBe("tiny");
      expect(onDisk.scriptMaxChars).toBe(0);
      fs.unlinkSync(hostFile);
      const reloaded = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(reloaded.config.scriptReview).toBe("tiny");
      expect(reloaded.config.scriptMaxChars).toBe(0);
    } finally {
      env.cleanup();
    }
  });

  test("project overrides win over the user lockfile, which wins over the config file", () => {
    const env = isolatedHome();
    try {
      // Config file says display=marker.
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ display: "marker" }),
      );
      // User lockfile says display=both, active=false.
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      fs.writeFileSync(
        path.join(pluginsDir, "omp-plugins.lock.json"),
        JSON.stringify({ settings: { "auto-approve": { display: "both", active: false } } }),
      );
      // Project override wins: display=off.
      const proj = path.join(env.cwd, ".omp");
      fs.mkdirSync(proj, { recursive: true });
      fs.writeFileSync(
        path.join(proj, "plugin-overrides.json"),
        JSON.stringify({ settings: { "auto-approve": { display: "off" } } }),
      );

      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.display).toBe("off");
      // Lockfile value still applies where the project override is silent.
      expect(store.config.active).toBe(false);

      // readHostPluginSettings returns the merged store view (override on top).
      const host = readHostPluginSettings(env.cwd, env.home);
      expect(host.display).toBe("off");
      expect(host.active).toBe(false);
    } finally {
      env.cleanup();
    }
  });

  test("host settings win over the config file for the three schema keys", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ display: "marker", blockRisk: "medium", active: true }),
      );
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      fs.writeFileSync(
        path.join(pluginsDir, "omp-plugins.lock.json"),
        JSON.stringify({
          settings: { "auto-approve": { display: "toast", blockRisk: "medium", active: false } },
        }),
      );
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.display).toBe("toast");
      expect(store.config.active).toBe(false);
      expect(store.config.blockRisk).toBe("medium");
    } finally {
      env.cleanup();
    }
  });

  test("legacy host enabled resolves per layer, with valid active winning in that layer", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(path.join(env.agent, "auto-approve.json"), JSON.stringify({ active: false }));
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      const hostFile = path.join(pluginsDir, "omp-plugins.lock.json");
      const projectDir = path.join(env.cwd, ".omp");
      fs.mkdirSync(projectDir, { recursive: true });
      const overrideFile = path.join(projectDir, "plugin-overrides.json");
      const writeUser = (settings: unknown) =>
        fs.writeFileSync(hostFile, JSON.stringify({ settings: { "auto-approve": settings } }));
      const writeProject = (settings: unknown) =>
        fs.writeFileSync(overrideFile, JSON.stringify({ settings: { "auto-approve": settings } }));
      const loadActive = () => new ConfigStore(undefined, env.agent, env.home, env.cwd).config.active;

      writeUser({ enabled: true });
      expect(loadActive()).toBe(true); // legacy host beats the JSON file
      writeUser({ active: true, enabled: false });
      expect(loadActive()).toBe(true); // valid active wins in the same layer
      writeUser({ active: false, enabled: true });
      expect(loadActive()).toBe(false);
      writeUser({ active: "yes", enabled: false });
      expect(loadActive()).toBe(false); // invalid active falls back to legacy

      writeUser({ active: true });
      writeProject({ enabled: false });
      expect(loadActive()).toBe(false); // project legacy beats user active
      writeProject({ active: true, enabled: false });
      expect(loadActive()).toBe(true); // project active beats its legacy and user
      writeUser({ active: false });
      writeProject({ active: "yes" });
      expect(loadActive()).toBe(false); // invalid project active cannot override user
      writeProject({ active: "yes", enabled: true });
      expect(loadActive()).toBe(true); // project legacy applies within its layer
      writeUser({ active: "yes", enabled: "no" });
      writeProject({ active: 0, enabled: null });
      expect(loadActive()).toBe(false); // invalid host values fall through to the JSON file

      fs.unlinkSync(overrideFile);
      writeUser({ enabled: true });
      expect(readHostPluginSettings(env.cwd, env.home)).toEqual({ active: true });
    } finally {
      env.cleanup();
    }
  });

  test("a top-level lockfile enabled flag is not a plugin preference", () => {
    const env = isolatedHome();
    try {
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      fs.writeFileSync(
        path.join(pluginsDir, "omp-plugins.lock.json"),
        JSON.stringify({ enabled: false, settings: { "auto-approve": {} } }),
      );
      expect(new ConfigStore(undefined, env.agent, env.home, env.cwd).config.active).toBe(true);
      expect(readHostPluginSettings(env.cwd, env.home)).toEqual({});
    } finally {
      env.cleanup();
    }
  });

  test("live host active changes follow legacy and canonical spellings and removals", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(path.join(env.agent, "auto-approve.json"), JSON.stringify({ active: true }));
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      const hostFile = path.join(pluginsDir, "omp-plugins.lock.json");
      const projectDir = path.join(env.cwd, ".omp");
      fs.mkdirSync(projectDir, { recursive: true });
      const overrideFile = path.join(projectDir, "plugin-overrides.json");
      const writeUser = (settings: unknown) =>
        fs.writeFileSync(hostFile, JSON.stringify({ settings: { "auto-approve": settings } }));
      const writeProject = (settings: unknown) =>
        fs.writeFileSync(overrideFile, JSON.stringify({ settings: { "auto-approve": settings } }));

      writeUser({ enabled: false });
      writeProject({ active: true });
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.active).toBe(true);
      writeProject({ enabled: false });
      expect(store.config.active).toBe(false);
      writeProject({ active: true, enabled: false });
      expect(store.config.active).toBe(true);
      fs.unlinkSync(overrideFile);
      expect(store.config.active).toBe(false); // user legacy revealed
      writeUser({ active: "yes" });
      expect(store.config.active).toBe(true); // invalid dropped, JSON revealed
      writeUser({ enabled: false });
      expect(store.config.active).toBe(false);
      writeUser({ active: false, enabled: true });
      expect(store.config.active).toBe(false); // active wins in the same layer
      fs.unlinkSync(hostFile);
      expect(store.config.active).toBe(true); // JSON revealed
    } finally {
      env.cleanup();
    }
  });

  test("live host active re-applies when legacy becomes canonical at the same value", () => {
    const env = isolatedHome();
    try {
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      const hostFile = path.join(pluginsDir, "omp-plugins.lock.json");
      const writeUser = (settings: unknown) =>
        fs.writeFileSync(hostFile, JSON.stringify({ settings: { "auto-approve": settings } }));

      writeUser({ enabled: true });
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.active).toBe(true);
      store.update({ active: false }); // slash off
      expect(store.config.active).toBe(false);
      writeUser({ enabled: true, active: true }); // canonical alongside legacy, same value
      expect(store.config.active).toBe(true);

      writeUser({ enabled: false });
      expect(store.config.active).toBe(false);
      store.update({ active: true }); // slash on
      expect(store.config.active).toBe(true);
      writeUser({ enabled: false, active: false }); // canonical alongside legacy, same value
      expect(store.config.active).toBe(false);
    } finally {
      env.cleanup();
    }
  });

  test("active removal re-applies the revealed legacy value at the same boolean", () => {
    const env = isolatedHome();
    try {
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      const hostFile = path.join(pluginsDir, "omp-plugins.lock.json");
      const projectDir = path.join(env.cwd, ".omp");
      fs.mkdirSync(projectDir, { recursive: true });
      const overrideFile = path.join(projectDir, "plugin-overrides.json");
      const writeUser = (settings: unknown) =>
        fs.writeFileSync(hostFile, JSON.stringify({ settings: { "auto-approve": settings } }));
      const writeProject = (settings: unknown) =>
        fs.writeFileSync(overrideFile, JSON.stringify({ settings: { "auto-approve": settings } }));

      writeUser({ enabled: true });
      writeProject({ active: true });
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.active).toBe(true);
      store.update({ active: false }); // slash off
      fs.unlinkSync(overrideFile); // user legacy revealed at the same value
      expect(store.config.active).toBe(true);

      writeUser({ enabled: true, active: true });
      store.update({ active: false }); // slash off again
      writeUser({ enabled: true }); // canonical removed, legacy revealed
      expect(store.config.active).toBe(true);
    } finally {
      env.cleanup();
    }
  });

  test("unrelated, shadowed, and ignored-legacy host edits do not undo a slash choice", () => {
    const env = isolatedHome();
    try {
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      const hostFile = path.join(pluginsDir, "omp-plugins.lock.json");
      const projectDir = path.join(env.cwd, ".omp");
      fs.mkdirSync(projectDir, { recursive: true });
      const overrideFile = path.join(projectDir, "plugin-overrides.json");
      const writeUser = (settings: unknown) =>
        fs.writeFileSync(hostFile, JSON.stringify({ settings: { "auto-approve": settings } }));
      const writeProject = (settings: unknown) =>
        fs.writeFileSync(overrideFile, JSON.stringify({ settings: { "auto-approve": settings } }));

      writeUser({ active: true });
      writeProject({ active: false });
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.active).toBe(false);
      store.update({ active: true }); // slash on
      writeProject({ active: false, display: "both" }); // unrelated edit
      expect(store.config.active).toBe(true);
      expect(store.config.display).toBe("both");
      writeUser({ active: false }); // shadowed lower-layer edit
      expect(store.config.active).toBe(true);
      writeProject({ active: true, enabled: false });
      expect(store.config.active).toBe(true);
      store.update({ active: false }); // slash off
      writeProject({ active: true, enabled: true }); // ignored legacy mutation, active present
      expect(store.config.active).toBe(false);
    } finally {
      env.cleanup();
    }
  });

  test("live host changes preserve unrelated runtime choices and never rewrite the config file", () => {
    const env = isolatedHome();
    try {
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      const hostFile = path.join(pluginsDir, "omp-plugins.lock.json");
      fs.writeFileSync(hostFile, JSON.stringify({ settings: { "auto-approve": { display: "both" } } }));
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      store.update({ display: "marker" });
      store.persist();
      const saved = fs.readFileSync(store.configPath, "utf-8");
      expect(store.config.display).toBe("marker");

      fs.writeFileSync(hostFile, JSON.stringify({
        settings: { "auto-approve": { display: "both", blockRisk: "medium" } },
      }));
      expect(store.config.blockRisk).toBe("medium");
      expect(store.config.display).toBe("marker");

      fs.writeFileSync(hostFile, JSON.stringify({ settings: { "auto-approve": { display: "toast" } } }));
      expect(store.config.display).toBe("toast");
      expect(store.config.blockRisk).toBe("high");
      expect(fs.readFileSync(store.configPath, "utf-8")).toBe(saved);
    } finally {
      env.cleanup();
    }
  });

  test("removing a live project override reveals the user setting, then the file setting", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(path.join(env.agent, "auto-approve.json"), JSON.stringify({ display: "off" }));
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      const hostFile = path.join(pluginsDir, "omp-plugins.lock.json");
      fs.writeFileSync(hostFile, JSON.stringify({ settings: { "auto-approve": { display: "toast" } } }));
      const projectDir = path.join(env.cwd, ".omp");
      fs.mkdirSync(projectDir);
      const overrideFile = path.join(projectDir, "plugin-overrides.json");
      fs.writeFileSync(overrideFile, JSON.stringify({ settings: { "auto-approve": { display: "marker" } } }));
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.display).toBe("marker");
      fs.unlinkSync(overrideFile);
      expect(store.config.display).toBe("toast");
      fs.unlinkSync(hostFile);
      expect(store.config.display).toBe("off");
    } finally {
      env.cleanup();
    }
  });

  test("malformed host stores are ignored, never fatal", () => {
    const env = isolatedHome();
    try {
      const pluginsDir = path.join(env.home, ".omp", "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      fs.writeFileSync(path.join(pluginsDir, "omp-plugins.lock.json"), "{not json");
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config.display).toBe("toast");
    } finally {
      env.cleanup();
    }
  });
});

describe("selective persist", () => {
  test("update+persist writes only the touched keys and preserves sibling keys", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ contextMaxChars: 1200, display: "marker", blockRisk: "high" }),
      );
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      store.update({ display: "off" });
      store.persist();

      const onDisk = JSON.parse(fs.readFileSync(path.join(env.agent, "auto-approve.json"), "utf-8"));
      expect(onDisk.display).toBe("off");
      expect(onDisk.contextMaxChars).toBe(1200); // untouched user key preserved
      expect(onDisk.blockRisk).toBe("high"); // untouched enum key preserved
      expect(store.config.display).toBe("off");
    } finally {
      env.cleanup();
    }
  });

  test("retired subject limit is ignored and preserved as unknown user data", () => {
    const env = isolatedHome();
    try {
      const file = path.join(env.agent, "auto-approve.json");
      fs.writeFileSync(file, JSON.stringify({ subjectMaxChars: 1 }));
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      expect(store.config).not.toHaveProperty("subjectMaxChars");
      store.update({ display: "off" });
      store.persist();
      const onDisk = JSON.parse(fs.readFileSync(file, "utf-8"));
      expect(onDisk.subjectMaxChars).toBe(1);
      expect(onDisk.display).toBe("off");
    } finally {
      env.cleanup();
    }
  });

  test("persisting active retires legacy enabled but preserves unrelated keys", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(
        path.join(env.agent, "auto-approve.json"),
        JSON.stringify({ enabled: true, display: "marker", custom: "keep" }),
      );
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      store.update({ active: false });
      store.persist();
      expect(JSON.parse(fs.readFileSync(store.configPath, "utf-8"))).toEqual({
        display: "marker",
        custom: "keep",
        active: false,
      });
    } finally {
      env.cleanup();
    }
  });

  test("persisting an unrelated key preserves a legacy enabled value", () => {
    const env = isolatedHome();
    try {
      fs.writeFileSync(path.join(env.agent, "auto-approve.json"), JSON.stringify({ enabled: false }));
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      store.update({ display: "off" });
      store.persist();
      expect(JSON.parse(fs.readFileSync(store.configPath, "utf-8"))).toEqual({
        enabled: false,
        display: "off",
      });
    } finally {
      env.cleanup();
    }
  });

  test("persist with no dirty keys does not rewrite the file", () => {
    const env = isolatedHome();
    try {
      const file = path.join(env.agent, "auto-approve.json");
      const original = JSON.stringify({ timeoutMs: 123 }, null, 2);
      fs.writeFileSync(file, original);
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      store.persist();
      expect(fs.readFileSync(file, "utf-8")).toBe(original);
    } finally {
      env.cleanup();
    }
  });

  test("only the runtime keys are persistable", () => {
    const env = isolatedHome();
    try {
      const store = new ConfigStore(undefined, env.agent, env.home, env.cwd);
      store.update({ timeoutMs: 1234 }); // not persistable
      expect(store.config.timeoutMs).toBe(DEFAULT_CONFIG.timeoutMs); // non-persistable keys are not applied at runtime
      store.update({ active: false });
      store.persist();
      const onDisk = JSON.parse(fs.readFileSync(path.join(env.agent, "auto-approve.json"), "utf-8"));
      expect(onDisk.active).toBe(false);
      expect(onDisk.timeoutMs, "file keeps its value when the runtime-only write is ignored").toBeUndefined();
    } finally {
      env.cleanup();
    }
  });
});

describe("config dir resolution", () => {
  test("prefers ~/.omp/agent over ~/.pi/agent under the runtime HOME env", () => {
    const env = isolatedHome();
    const piAgent = path.join(env.home, ".pi", "agent");
    fs.mkdirSync(piAgent, { recursive: true });
    try {
      const saved = process.env.HOME;
      process.env.HOME = env.home;
      try {
        expect(getConfigDir()).toBe(env.agent);
      } finally {
        if (saved === undefined) delete process.env.HOME;
        else process.env.HOME = saved;
      }
    } finally {
      env.cleanup();
    }
  });

  test("falls back to the .pi dir when only it exists", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "auto-approve-pi-"));
    const piAgent = path.join(home, ".pi", "agent");
    fs.mkdirSync(piAgent, { recursive: true });
    const saved = process.env.HOME;
    process.env.HOME = home;
    try {
      expect(getConfigDir()).toBe(piAgent);
    } finally {
      if (saved === undefined) delete process.env.HOME;
      else process.env.HOME = saved;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("package.json settings schema parity", () => {
  test("omp.settings keys and defaults match the runtime config", () => {
    const file = new URL("../package.json", import.meta.url);
    const manifest: { omp?: { settings?: Record<string, { default?: unknown; type?: string; values?: unknown[] }> } } =
      JSON.parse(fs.readFileSync(fileURLToPath(file), "utf-8"));
    const settings = manifest.omp?.settings;
    expect(settings).toBeDefined();
    if (!settings) return;
    const schemaKeys = Object.keys(settings).sort();
    expect(schemaKeys).toEqual([...HOST_SETTING_KEYS].sort());
    for (const key of Object.keys(settings)) {
      const spec = settings[key as "active"];
      const runtimeDefault = DEFAULT_CONFIG[key as keyof typeof DEFAULT_CONFIG];
      expect(spec?.default).toBe(runtimeDefault);
    }
    // Enum specs must list exactly the values the merge accepts.
    expect(settings.display?.values).toEqual(["off", "marker", "toast", "both"]);
    expect(settings.blockRisk?.values).toEqual(["medium", "high"]);
    expect(settings.fallback?.values).toEqual(["ask", "block"]);
    expect(settings.escalation?.values).toEqual(["judge", "tiny", "smol"]);
    expect(settings.scriptReview?.values).toEqual(["off", "judge", "tiny", "small"]);
    expect(settings.scriptReview?.values).toEqual([...SCRIPT_REVIEW_VALUES]);
    expect(settings.scriptReview?.type).toBe("enum");
    expect(settings.active?.type).toBe("boolean");
  });
});