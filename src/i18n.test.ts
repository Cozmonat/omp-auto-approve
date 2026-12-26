/**
 * i18n tests: every user-facing string exists in both locales with the
 * same {n} placeholder shape, so formatting can never break on one locale.
 */

import { describe, expect, test } from "bun:test";
import { createI18n } from "./i18n";
import type { I18nLang } from "./i18n";

function keySet(lang: I18nLang): Set<string> {
  const i18n = createI18n(lang);
  // Reflect the dictionary via a format pass over the known keys is not
  // possible from the outside; the module exports its key list for this.
  return new Set(i18n.keys());
}

describe("locale parity", () => {
  test("en and zh expose the identical key set", () => {
    const en = keySet("en");
    const zh = keySet("zh");
    const missingInZh = [...en].filter((k) => !zh.has(k));
    const missingInEn = [...zh].filter((k) => !en.has(k));
    expect(missingInZh).toEqual([]);
    expect(missingInEn).toEqual([]);
  });

  test("matching keys use the same {n} placeholders", () => {
    const en = createI18n("en");
    const zh = createI18n("zh");
    for (const key of en.keys()) {
      const enPlaceholders = (en.format(key).match(/\{\d+\}/g) ?? []).sort().join(",");
      const zhPlaceholders = (zh.format(key).match(/\{\d+\}/g) ?? []).sort().join(",");
      expect(zhPlaceholders).toBe(enPlaceholders);
    }
  });

  test("format substitutes numbered placeholders in order", () => {
    const en = createI18n("en");
    expect(en.format("notifyApproved", "low risk", ": reads only local files")).toBe(
      "✅ Auto-approved — low risk: reads only local files",
    );
    expect(en.format("notifyApproved", "deep review", "")).toBe("✅ Auto-approved — deep review");
  });

  test("script review denial strings retain their placeholders in both locales", () => {
    for (const lang of ["en", "zh"] as const) {
      const i18n = createI18n(lang);
      expect(i18n.format("deniedScriptRisk", "@tiny", "")).toContain("@tiny");
      expect(i18n.format("deniedScriptOverflow", "too large")).toContain("too large");
      expect(i18n.format("deniedScriptUnavailable")).toContain(lang === "en" ? "Script review" : "脚本复核");
    }
  });

  test("script review help lists the public values and keeps escalation values unchanged", () => {
    const en = createI18n("en");
    expect(en.format("help")).toContain("script <off|judge|tiny|small>");
    expect(en.format("help")).toContain("escalation <judge|tiny|smol>");
    expect(en.format("cmdDescription")).toContain("script <off|judge|tiny|small>");
    expect(en.format("cmdDescription")).toContain("escalation <judge|tiny|smol>");
    expect(en.format("cmdScriptDescription")).toBe(
      "set script entry mode (off|judge|tiny|small); escalation caps it",
    );
    const zh = createI18n("zh");
    expect(zh.format("help")).toContain("script <off|judge|tiny|small>");
    expect(zh.format("help")).toContain("escalation <judge|tiny|smol>");
    expect(zh.format("cmdDescription")).toContain("script <off|judge|tiny|small>");
    expect(zh.format("cmdDescription")).toContain("escalation <judge|tiny|smol>");
    expect(zh.format("cmdScriptDescription")).toBe(
      "设置脚本入口模式 (off|judge|tiny|small);受 escalation 上限约束",
    );
  });

  test("script review completion descriptions cover off and small and drop smol", () => {
    const en = createI18n("en");
    expect(en.format("cmdScriptOffDescription")).toBe("no script analysis; ordinary judge-first review");
    expect(en.format("cmdScriptSmallDescription")).toBe("start detected scripts at small (@smol)");
    expect(en.format("cmdScriptSmolDescription")).toBe("cmdScriptSmolDescription");
    const zh = createI18n("zh");
    expect(zh.format("cmdScriptOffDescription")).toBe("不进行脚本分析,使用普通的裁判优先审查");
    expect(zh.format("cmdScriptSmallDescription")).toBe("检测到的脚本从 small 开始(@smol)");
    expect(zh.format("cmdScriptSmolDescription")).toBe("cmdScriptSmolDescription");
  });

  test("script status and switch messages render every public value", () => {
    for (const lang of ["en", "zh"] as const) {
      const i18n = createI18n(lang);
      for (const value of ["off", "judge", "tiny", "small"]) {
        expect(i18n.format("scriptStatus", value)).toContain(value);
        expect(i18n.format("scriptSwitched", value)).toContain(value);
      }
    }
  });

  test("unknown keys return the key itself (never crash)", () => {
    const i18n = createI18n("en");
    expect(i18n.format("definitely_not_a_key")).toBe("definitely_not_a_key");
  });
});