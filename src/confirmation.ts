/**
 * Auto Approve — the local consent dialog.
 *
 * Presents one blocked operation and parses the answer. ToolGate decides when
 * to ask, handles cancellation and UI errors, and runs the operation.
 *
 * The body mixes trusted text with text the model controls. Trusted rows start
 * with the reserved marker `▸`; subject and summary lines start with `| `. A
 * literal `▸` in an untrusted value is escaped, so such a value cannot produce
 * a row that starts with the marker, even where the host wraps a line and the
 * continuation has no frame. Similar-looking characters are not escaped.
 * Nothing is shortened; OMP pages long dialogs.
 */
import { isAbsolute } from "node:path";
import type { I18n } from "./i18n";
import type { SubjectInfo } from "./judge";
import type { ExtensionCtx } from "./types";

/** What the user decides on: the final reviewer's summary, or the full
 *  operation with the localized, trusted reason it was not cleared. `cwd` is
 *  the effective directory and may be relative to the session directory. */
export type Confirmation =
  | { summary: string }
  | { subject: string; subjectInfo: SubjectInfo; params: unknown; cwd: string | undefined; reason: string };

/** Backslash and `▸`, plus everything that is invisible, reorders text or
 *  breaks a line: controls, format and bidi characters, lone surrogates
 *  (which OMP drops), line separators and default-ignorable characters. */
const UNSAFE = /[\\▸\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

/** Reversible in one pass: a literal `\u001B` becomes `\\u001B`, so it never
 *  reads like an escaped control. Characters in `keep` stay as they are. */
function escapeUnsafe(text: string, keep: string): string {
  return text.replace(UNSAFE, (char) => {
    if (keep.includes(char)) return char;
    if (char === "\\") return "\\\\";
    let escaped = "";
    for (let i = 0; i < char.length; i++) {
      escaped += `\\u${char.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0")}`;
    }
    return escaped;
  });
}

function renderBody(ctx: ExtensionCtx, t: I18n, input: Confirmation): string {
  const rows: string[] = [];
  let escaped = false;
  const show = (text: string, keep = ""): string => {
    const shown = escapeUnsafe(text, keep);
    if (shown !== text) escaped = true;
    return shown;
  };
  const field = (label: string, value: string): void => {
    rows.push(`▸ ${t.format(label)}: ${show(value)}`);
  };
  /** Always the last untrusted value, so the note can cover all of them. */
  const block = (label: string, text: string): void => {
    const framed = show(text, "\n\t").replaceAll("\n", "\n| ");
    if (escaped) rows.push(`▸ ${t.format("confirmEscapeNote")}`);
    rows.push(`▸ ${t.format(label)}:`, `| ${framed}`);
  };

  if ("summary" in input) {
    block("confirmSummaryLabel", input.summary);
  } else {
    const { subject, subjectInfo, cwd, reason } = input;
    const unknown = t.format("confirmUnknownDirectory");
    rows.push(`▸ ${t.format("confirmReasonLabel")}: ${reason}`);
    // Never resolve a relative override here: show what it is relative to.
    if (cwd?.trim() && !isAbsolute(cwd)) field("confirmBaseLabel", ctx.cwd?.trim() ? ctx.cwd : unknown);
    field("confirmCwdLabel", cwd?.trim() ? cwd : unknown);

    const params = (input.params ?? {}) as Record<string, unknown>;
    // JSON keeps the type visible: `true` is a flag, `"true"` is a string.
    const option = (label: string, value: unknown): void => {
      if (value !== undefined) field(label, JSON.stringify(value));
    };
    if (subjectInfo.kind === "eval") {
      if (subjectInfo.language) field("confirmLanguageLabel", subjectInfo.language);
      option("confirmResetLabel", params.reset);
    } else {
      option("confirmPtyLabel", params.pty);
      option("confirmAsyncLabel", params.async);
    }
    option("confirmTimeoutLabel", params.timeout);
    block(subjectInfo.kind === "eval" ? "confirmCodeLabel" : "confirmCommandLabel", subject);
  }
  rows.push(`▸ ${t.format("allowPrompt")}`);
  return rows.join("\n");
}

/** Ask once. Only an explicit approval allows; a dismissed dialog or any other
 *  answer denies, and UI errors propagate to the caller. */
export async function confirmReview(
  ctx: ExtensionCtx,
  t: I18n,
  input: Confirmation,
  signal?: AbortSignal,
): Promise<"allow" | "deny"> {
  // OMP treats the first line as the heading and the rest as pageable detail.
  const title = `▸ ${t.format("confirmTitle")}`;
  const body = renderBody(ctx, t, input);
  // Both dialogs list the approval first, so index 1 highlights the refusal.
  const options = { signal, initialIndex: 1 };
  if (typeof ctx.ui.select === "function") {
    const allow = t.format("confirmAllowChoice");
    const answer = await ctx.ui.select(`${title}\n${body}`, [allow, t.format("confirmDenyChoice")], options);
    // Legacy hosts answer with the option's index.
    return answer === allow || answer === 0 ? "allow" : "deny";
  }
  return (await ctx.ui.confirm(title, body, options)) === true ? "allow" : "deny";
}
