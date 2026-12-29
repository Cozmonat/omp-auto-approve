# Script Review Improvements Implementation Plan

> **ARCHIVED — HISTORICAL ONLY.** No active tasks. The historical checkboxes below are NOT active — do not execute this checklist, and do not treat its limits or policies as current. For current fallback/overflow behavior use [fallback-review-policy.md](fallback-review-policy.md) exclusively. The body below is the original base document, preserved verbatim for history.

**Goal:** Make script analysis execution-aware, preserve escalation evidence safely, and expose consistent `off`, `judge`, `tiny`, and `small` script-review choices.

**Architecture:** Keep detection in `src/scripts.ts`, routing in `src/gate.ts`, and model chains in `src/judge.ts`. Use a bounded shell-aware scanner for command positions, quotes, comments, and interpreter forms; do not add a runtime dependency or a full shell interpreter. Keep the public script-review option separate from the internal escalation tier type.

**Tech Stack:** TypeScript, Bun, existing RPC judge invokers and native judge lane.

**Spec:** Historical record only. The requirements below were the scope of the original document; they are not current authorization or instructions.

## Global Constraints

- Preserve the existing uncommitted fallback changes; do not overwrite unrelated work.
- Public `scriptReview` values are exactly `off`, `judge`, `tiny`, and `small`.
- `off` disables script analysis: do not inspect scripts or add a script section; use the ordinary judge-first command/eval path.
- `judge` keeps judge-first script review and includes collected script contents.
- `tiny` starts script review at `@tiny`; `small` starts at the existing `@smol` tier. `small` maps internally to `smol`; the general `escalation` values remain `judge`, `tiny`, and `smol`.
- Legacy stored `scriptReview: "smol"` values are accepted and normalized to `small`, including host settings. The slash-command completion surface exposes only the four public values.
- Missing or unusable verdicts fail closed. Abort never triggers fallback. Never exceed `escalation`; never auto-approve from an earlier flagged verdict.
- Script contents remain untrusted data. Preserve bounded file reads, file-count/byte limits for executed scripts even when `scriptMaxChars` is `0`, and existing timeout/signal behavior.
- Non-executed path references are not read and never trigger script entry or hard overflow blocks. Only executed/inline scripts are read, within the existing hard limits.
- Use TDD for behavior changes. Run focused tests after each slice, then the full source suite, typecheck, and build before handoff.
- Security-sensitive changes require independent security and architectural review before acceptance or publication.

## Public Contract

| Public value | Script analysis | Review path |
| --- | --- | --- |
| `off` | Disabled; no script inspection or script prompt section | Ordinary judge-first command/eval path |
| `judge` | Enabled; judge-first script review | Judge/native judge with script contents |
| `tiny` | Enabled; direct script review | `@tiny`, capped by `escalation` |
| `small` | Enabled; direct script review | Existing `@smol` tier, capped by `escalation` |

`scriptReview` uses a new `ScriptReviewMode` type. Internal `scriptEntry` remains `tiny` or `smol`; `small` is translated to `smol` only at the routing boundary. Config, host settings, persistence, status, and completion preserve/read back `small`; legacy `smol` input normalizes to `small`. `off` and `judge` both avoid direct script entry, but `off` skips inspection while `judge` retains script context.

## Review Focus

- Incidental path mentions (`echo foo.sh`, `cp a.sh b.sh`, quoted strings, comments) must not select script entry or hard-block on non-executed files.
- Quoted `<<`, lone trailing newlines, wrappers, absolute interpreter paths, command substitutions, and direct `./run.sh` execution must be classified deliberately; unknown executable constructs remain script-like.
- Scanner exhaustion must fail closed with a fixed overflow reason, never classify as non-executed. Add at-bound and over-bound tests.
- Eval uses a conservative allowlist: literals, identifiers, and arithmetic expressions may use judge-first review; calls, attribute access, imports, await/lambda, assignment, semicolons, internal newlines, subprocess/file execution, and unknown constructs remain script-like.
- A flagged earlier tier followed by an unavailable later tier must retain the earlier verdict for denial diagnostics only; confirmation still requires a terminal-tier verdict and execution remains blocked.
- `off`/`judge`/`tiny`/`small` must round-trip through file, host settings, slash commands, status, and completion; legacy `smol` must not reset to `tiny`.

## Task 1: Public script-review option surfaces

**Files:**
- Modify: `package.json`, `src/config.ts`, `src/mode-manager.ts`, `src/index.ts`, `src/i18n.ts`
- Test: `src/config.test.ts`, `src/mode-manager.test.ts`, `src/index.test.ts`, `src/i18n.test.ts`

**Interfaces:**
- Produces: `ScriptReviewMode = "off" | "judge" | "tiny" | "small"` and `SCRIPT_REVIEW_VALUES` in that order.
- Consumes: existing `EscalationLevel` remains unchanged for `escalation` and internal model chains.

- [ ] Add the public type, defaults, file/host parsing, legacy `smol` normalization, settings schema, mode-manager validation, completion, handler, status, and EN/ZH strings.
- [ ] Update existing tests that pin `smol` public values in `src/config.test.ts`, `src/mode-manager.test.ts`, and `src/index.test.ts`; preserve legacy `smol` input compatibility tests. Leave `src/gate.test.ts` untouched in this slice; Task 2 owns those migrations.
- [ ] Add tests for all four values, legacy `smol` normalization, malformed values, persistence/reload, schema parity, completion values/descriptions, and handler status/help.
- [ ] Run `bun test src/config.test.ts src/mode-manager.test.ts src/index.test.ts src/i18n.test.ts`; expected: all focused tests pass.

## Task 2: Integrated script detection, routing, and escalation

**Files:**
- Modify: `src/scripts.ts`, `src/judge.ts`, `src/gate.ts`
- Test: `src/scripts.test.ts`, `src/judge.test.ts`, `src/gate.test.ts`
- Depends on: Task 1 for `ScriptReviewMode`; this slice owns all callers of the changed escalation result.

**Interfaces:**
- Consumes: `ScriptReviewMode` from Task 1 and existing `EscalationLevel`/`DeepAnalysis` types.
- Produces: `InspectScriptsResult` with `detected`, `contents`, optional `overflow`, and detection source metadata; `DeepAnalysisResult = { final: DeepAnalysis | null; evidence: DeepAnalysis | null; abort?: JudgeAbortOutcome }`.
- `final` is the terminal assessment, including a terminal assessment with `verdict: null` for an unparseable response. `evidence` is the last usable flagged verdict for denial diagnostics only. `abort` is present only for an abort-category outcome from an invoked model; that outcome stops the chain with `final` and `evidence` null. A request-signal abort without a model abort-category outcome returns `{ final: null, evidence: null }` without `abort`.

- [ ] Add a bounded scanner for quotes, comments, command boundaries, interpreter positions, heredocs, pipes, wrappers, absolute interpreter paths, command substitutions, and direct `./run.sh` execution. Do not treat arbitrary path tokens as executed scripts. Unknown executable constructs remain script-like; do not execute, expand, or follow shell syntax.
- [ ] Use a fixed scanner budget. At the bound, classify normally; if scanning cannot complete within the bound, return a fixed overflow reason and block before review. Never return non-executed after exhaustion.
- [ ] Extend `InspectScriptsResult` with execution metadata. `detected` means executed/inline script review or an uncertain executable construct; `contents` contains only executed script files. Non-executed references are not read and never trigger script entry or hard overflow blocks.
- [ ] Apply the existing 3-file/100000-byte hard limits to executed scripts even when `scriptMaxChars` is `0`. At `0`, do not read contents but still inspect metadata and enforce count/byte limits. Update the option comment and tests that currently pin the opposite behavior.
- [ ] Route `off` to ordinary judge-first review without calling `inspectScripts` or adding a script section. Route `judge` through judge-first script review with script contents. Route `tiny`/`small` to direct script review only when `detected` is true; otherwise use ordinary judge-first review. Map `small` to internal `smol` and preserve all ceilings.
- [ ] Use the existing `logger` in `src/gate.ts` to record fixed, metadata-only diagnostics for script-like requests: the applicable source category (`executed file`, `inline`, `uncertain construct`, or `eval-script`), the requested public `scriptReview` setting, and the effective first tier (`@judge`, `@tiny`, or `@smol`). Derive the category from existing script metadata/eval classification; do not add another scan. Log an explicit warning when `scriptReview: "tiny"` or `"small"` is capped by `escalation: "judge"`, or when `scriptReview: "small"` is capped by `escalation: "tiny"`. Never include payloads, filenames/paths, or content; do not add UI/toast output, extra reviews, or scans for `off`.
- [ ] Make eval routing conditional using the conservative allowlist above. Simple expressions use judge-first review; script-like execution constructs and unknown executable constructs remain script review. Add explicit tests for simple arithmetic, subprocess/file execution, script references, and multiline code.
- [ ] Change `runDeepAnalysis` to return `DeepAnalysisResult`. `final` controls allow/block decisions and confirmation; `evidence` is used only for denial diagnostics/details and never for approval or confirmation.
- [ ] Stop immediately on an allow decision. If a later tier is unavailable or unparseable, retain the earlier flagged verdict in `evidence` and set `final` to `null` when no terminal assessment exists; if the terminal response is unparseable, retain its assessment in `final` with `verdict: null`. If no candidate answers, both are `null`.
- [ ] On an abort-category outcome from an invoked model, return `{ final: null, evidence: null, abort: { kind: "error", reason: outcome.reason, category: "abort" } }`, never escalate, and never execute or open a dialog. If an earlier judge-first verdict was flagged before a later tier aborts, discard it as terminal evidence too; the aborted chain cannot feed confirmation or diagnostics. Preserve abort handling and never use fallback evidence to authorize execution. A request-signal abort without a model abort-category outcome returns `{ final: null, evidence: null }` without `abort`.
- [ ] When a terminal response is missing/unparseable and the chain retained flagged evidence, add a diagnostic-only earlier-evidence log containing only that evidence's model ID and parsed `risk`/`recommend` enums. Never log raw response text or summaries; this logging must not change `final`, confirmation, or the existing denial-details contract.
- [ ] Keep existing script skip-note diagnostics path-free: in `src/scripts.ts`, log only fixed skip-note categories, never paths (including the current `result.entry.note — ${token}` form), filenames, payloads, or content.
- [ ] Migrate every `runDeepAnalysis` caller in `src/gate.ts`, including `reviewDetails` and denial details. Never pass `evidence` to `decide`, `confirmDialog`, or a delegation path. Update existing assertions that pin the old return shape or earlier-verdict confirmation behavior.
- [ ] Add tests for flagged `@tiny` followed by dead/unparseable `@smol`, unavailable `@tiny` followed by `@smol`, all-unusable chains, and abort during `@smol`. Assert terminal-tier confirmation, denial evidence, no execution, and no dialog where applicable.
- [ ] Add regression tests for incidental mentions, quotes/comments, trailing newlines, heredocs, pipes, wrappers/absolute paths, command substitutions, direct script execution, eval simple/script-like cases, `off`, `judge`, `tiny`, `small`, non-executed overflow behavior, `scriptMaxChars: 0` with executed files, scanner bounds, and asymmetric caps such as `small` with `escalation: "tiny"`.
- [ ] Extend `src/gate.test.ts` with a capturing `LoggerLike` to assert the fixed source categories (`executed file`, `inline`, `uncertain construct`, and `eval-script`), requested public setting, and effective first tier on script-like requests. Cover `tiny`/`small` capped by `judge` and `small` capped by `tiny` with explicit warnings, contrasted with ordinary requests under the same settings and uncapped script-like requests that produce no warning; assert diagnostics contain no payloads, filenames/paths, or content and skip-note diagnostics contain no paths. Keep the existing `off` no-scan/no-review case.
- [ ] Add a `src/gate.test.ts` case for a missing/unparseable terminal response with retained flagged evidence: assert the earlier-evidence diagnostic contains only the evidence model ID and parsed `risk`/`recommend` enums, never raw text/summaries, and that final/confirmation/denial-details behavior is unchanged.
- [ ] Add inert-string incident regressions in `src/gate.test.ts`: `git add` and `git commit` subjects with multiple `.ts` pathspecs, including an oversized file, remain ordinary judge-first requests with no script entry, no file read/overflow, and no cap warning; a JavaScript `commit.draft` snippet containing filenames remains script-like (`eval-script`) but never opens those files. Use only inert strings; do not execute git/eval or change repository state.
- [ ] Run `bun test src/scripts.test.ts src/judge.test.ts src/gate.test.ts`; expected: all focused tests pass.

## Task 3: Documentation and final consistency

**Files:**
- Modify: `README.md`
- Depends on: Task 2.

- [ ] Document `off`, `judge`, `tiny`, and `small`, the `small` → `@smol` mapping, legacy `smol` compatibility, execution-aware detection, eval routing, and preserved escalation evidence. Explicitly state that `off` skips inspection while `judge` supplies collected script contents, and that public `small` maps to `@smol` while legacy `smol` remains accepted.
- [ ] Add a README entry for the planned diagnostics task: fixed source categories, requested public setting/effective first tier, cap warnings, metadata-only earlier-evidence logging, and path-free skip notes. State that logs never contain payloads, filenames/paths, raw response text, or content, and that the diagnostics add no UI/toast, extra reviews, or scans for `off`; earlier-evidence logging does not change final/confirmation or denial-details behavior.
- [ ] Keep `escalation` documentation and examples unchanged (`judge`, `tiny`, `smol`).
- [ ] Replace stale README claims about all eval calls being scripted input, `scriptReview: "smol"`, `scriptMaxChars: 0` disabling reads/limits, and lexical detection/hard blocks for `cat foo.ts`.
- [ ] Preserve or clarify the accurate statement that confirmation shows only the final reviewer's summary and an earlier reviewer's summary is not substituted.
- [ ] Check README claims against the final code and update any stale wording.

## Verification and handoff

- [ ] Run focused tests for every changed slice after its final edit.
- [ ] Run `bun test src`, `bun run typecheck`, and `bun run build` on the integrated revision.
- [ ] Obtain independent security and architectural reviews of the exact final candidate, including fail-closed behavior, abort handling, file limits, and public configuration compatibility.
- [ ] Report focused/full checks, review verdicts, and any unrun checks. Do not commit or push unless separately requested and authorized.
