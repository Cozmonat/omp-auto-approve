/**
 * ModeManager tests: runtime switches validate their enums, apply in memory
 * immediately, and persist only the changed key to the config file.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ConfigStore } from "./config";
import { ModeManager, SCRIPT_REVIEW_VALUES } from "./mode-manager";

describe("ModeManager", () => {
  let tmp: string;
  let store: ConfigStore;
  let manager: ModeManager;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "auto-approve-mode-"));
    store = new ConfigStore(undefined, path.join(tmp, "agent"), tmp, tmp);
    manager = new ModeManager(store);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test("getters reflect the loaded config", () => {
    expect(manager.isEnabled()).toBe(true);
    expect(manager.getBlockRisk()).toBe("high");
    expect(manager.getFallback()).toBe("block");
    expect(manager.getScriptReview()).toBe("tiny");
  });

  test("setEnabled applies and persists only the active key", () => {
    manager.setEnabled(false);
    expect(manager.isEnabled()).toBe(false);
    const onDisk = JSON.parse(fs.readFileSync(store.configPath, "utf-8"));
    expect(onDisk.active).toBe(false);
    expect(onDisk.display).toBeUndefined(); // untouched key not written
  });

  test("setEnabled retires a legacy enabled key and round-trips both directions", () => {
    fs.mkdirSync(path.join(tmp, "agent"), { recursive: true });
    fs.writeFileSync(store.configPath, JSON.stringify({ enabled: false, display: "marker" }));
    manager.setEnabled(true);
    expect(manager.isEnabled()).toBe(true);
    expect(JSON.parse(fs.readFileSync(store.configPath, "utf-8"))).toEqual({
      display: "marker",
      active: true,
    });
    manager.setEnabled(false);
    expect(manager.isEnabled()).toBe(false);
    expect(JSON.parse(fs.readFileSync(store.configPath, "utf-8"))).toEqual({
      display: "marker",
      active: false,
    });
  });

  test("setDisplay applies and persists", async () => {
    await manager.setDisplay("marker");
    expect(manager.getDisplay()).toBe("marker");
    expect(new ConfigStore(undefined, path.join(tmp, "agent"), tmp, tmp).config.display).toBe("marker");
  });

  test("setBlockRisk applies and persists", () => {
    manager.setBlockRisk("medium");
    expect(manager.getBlockRisk()).toBe("medium");
    const onDisk = JSON.parse(fs.readFileSync(store.configPath, "utf-8"));
    expect(onDisk.blockRisk).toBe("medium");
  });

  test("setFallback applies and persists", () => {
    manager.setFallback("ask");
    expect(manager.getFallback()).toBe("ask");
    const onDisk = JSON.parse(fs.readFileSync(store.configPath, "utf-8"));
    expect(onDisk.fallback).toBe("ask");
  });

  test("escalation switches validate and persist only the selected key through reloads", () => {
    for (const level of ["judge", "tiny", "smol"] as const) {
      manager.setEscalation(level);
      expect(manager.getEscalation()).toBe(level);
      expect(JSON.parse(fs.readFileSync(store.configPath, "utf-8"))).toEqual({ escalation: level });
      const reloaded = new ModeManager(new ConfigStore(undefined, path.join(tmp, "agent"), tmp, tmp));
      expect(reloaded.getEscalation()).toBe(level);
    }
    expect(() => manager.setEscalation("unlimited")).toThrow();
    expect(new ConfigStore(undefined, path.join(tmp, "agent"), tmp, tmp).config.escalation).toBe("smol");
  });

  test("script review switches validate and persist only the selected key through reloads", () => {
    expect([...SCRIPT_REVIEW_VALUES]).toEqual(["off", "judge", "tiny", "small"]);
    for (const level of ["off", "judge", "tiny", "small"] as const) {
      manager.setScriptReview(level);
      expect(manager.getScriptReview()).toBe(level);
      expect(JSON.parse(fs.readFileSync(store.configPath, "utf-8"))).toEqual({ scriptReview: level });
      const reloaded = new ModeManager(new ConfigStore(undefined, path.join(tmp, "agent"), tmp, tmp));
      expect(reloaded.getScriptReview()).toBe(level);
    }
    expect(() => manager.setScriptReview("unlimited")).toThrow();
    expect(JSON.parse(fs.readFileSync(store.configPath, "utf-8"))).toEqual({ scriptReview: "small" });
  });

  test("legacy smol is not a public script review value and is rejected without touching state or disk", () => {
    expect(() => manager.setScriptReview("smol")).toThrow();
    expect(() => manager.setScriptReview("SMALL")).toThrow();
    expect(manager.getScriptReview()).toBe("tiny");
    expect(fs.existsSync(store.configPath)).toBe(false);
  });

  test("script review persistence preserves an explicit script budget", () => {
    fs.mkdirSync(path.join(tmp, "agent"), { recursive: true });
    fs.writeFileSync(store.configPath, JSON.stringify({ scriptMaxChars: 0 }));
    const reloaded = new ModeManager(new ConfigStore(undefined, path.join(tmp, "agent"), tmp, tmp));
    reloaded.setScriptReview("small");
    expect(JSON.parse(fs.readFileSync(store.configPath, "utf-8"))).toEqual({
      scriptMaxChars: 0,
      scriptReview: "small",
    });
  });

  test("invalid enum values are rejected before touching state or disk", () => {
    expect(() => manager.setDisplay("loud")).toThrow();
    expect(() => manager.setBlockRisk("critical" as never)).toThrow();
    expect(() => manager.setFallback("loud")).toThrow();
    expect(() => manager.setScriptReview("loud")).toThrow();
    expect(manager.getDisplay()).toBe("toast");
    expect(manager.getBlockRisk()).toBe("high");
    expect(manager.getFallback()).toBe("block");
    expect(manager.getScriptReview()).toBe("tiny");
    expect(fs.existsSync(store.configPath)).toBe(false); // nothing persisted
  });

  test("successive switches preserve both changed keys", async () => {
    manager.setEnabled(false);
    await manager.setDisplay("off");
    const onDisk = JSON.parse(fs.readFileSync(store.configPath, "utf-8"));
    expect(onDisk).toEqual({ active: false, display: "off" });
  });

  test("persisted values survive a reload", () => {
    manager.setEnabled(false);
    manager.setBlockRisk("medium");
    store.persist();
    const reloaded = new ModeManager(new ConfigStore(undefined, path.join(tmp, "agent"), tmp, tmp));
    expect(reloaded.isEnabled()).toBe(false);
    expect(reloaded.getBlockRisk()).toBe("medium");
  });
});