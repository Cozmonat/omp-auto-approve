/**
 * Auto Approve — runtime mode management.
 *
 * Thin validation layer over ConfigStore for the keys a slash command may
 * switch at runtime. Setters validate the
 * value, apply it in memory immediately, and persist only the changed key.
 */

import type { BlockRisk, ConfigStore, DisplayMode, EscalationLevel, FallbackMode } from "./config";

export const DISPLAY_VALUES: readonly DisplayMode[] = ["off", "marker", "toast", "both"];
export const BLOCK_RISK_VALUES: readonly BlockRisk[] = ["medium", "high"];
export const FALLBACK_VALUES: readonly FallbackMode[] = ["ask", "block"];
export const ESCALATION_VALUES: readonly EscalationLevel[] = ["judge", "tiny", "smol"];
/** Script review uses the same model tiers as the general escalation ceiling. */
export const SCRIPT_REVIEW_VALUES: readonly EscalationLevel[] = ESCALATION_VALUES;

export class ModeManager {
  constructor(private readonly configStore: ConfigStore) {}

  isEnabled(): boolean {
    return this.configStore.config.enabled;
  }

  setEnabled(value: boolean): void {
    this.configStore.update({ enabled: value });
    this.configStore.persist();
  }

  getFallback(): FallbackMode {
    return this.configStore.config.fallback;
  }

  setFallback(value: string): void {
    if (!(FALLBACK_VALUES as readonly string[]).includes(value)) {
      throw new Error(`invalid fallback value: ${value} (expected ${FALLBACK_VALUES.join("|")})`);
    }
    this.configStore.update({ fallback: value as FallbackMode });
    this.configStore.persist();
  }

  getEscalation(): EscalationLevel {
    return this.configStore.config.escalation;
  }

  setEscalation(value: string): void {
    if (!(ESCALATION_VALUES as readonly string[]).includes(value)) {
      throw new Error(`invalid escalation value: ${value} (expected ${ESCALATION_VALUES.join("|")})`);
    }
    this.configStore.update({ escalation: value as EscalationLevel });
    this.configStore.persist();
  }

  getScriptReview(): EscalationLevel {
    return this.configStore.config.scriptReview;
  }

  setScriptReview(value: string): void {
    if (!(SCRIPT_REVIEW_VALUES as readonly string[]).includes(value)) {
      throw new Error(`invalid script review value: ${value} (expected ${SCRIPT_REVIEW_VALUES.join("|")})`);
    }
    this.configStore.update({ scriptReview: value as EscalationLevel });
    this.configStore.persist();
  }

  getDisplay(): DisplayMode {
    return this.configStore.config.display;
  }

  setDisplay(value: string): Promise<"saved" | "project" | "unsaved"> {
    if (!(DISPLAY_VALUES as readonly string[]).includes(value)) {
      throw new Error(`invalid display value: ${value} (expected ${DISPLAY_VALUES.join("|")})`);
    }
    return this.configStore.setDisplay(value as DisplayMode);
  }

  getBlockRisk(): BlockRisk {
    return this.configStore.config.blockRisk;
  }

  setBlockRisk(value: string): void {
    if (!(BLOCK_RISK_VALUES as readonly string[]).includes(value)) {
      throw new Error(`invalid block risk: ${value} (expected ${BLOCK_RISK_VALUES.join("|")})`);
    }
    this.configStore.update({ blockRisk: value as BlockRisk });
    this.configStore.persist();
  }
}