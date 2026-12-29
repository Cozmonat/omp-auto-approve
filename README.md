# auto-approve

Model-based approval for **oh-my-pi (OMP)**. Reviews bash commands and Python/JavaScript `eval` calls before they run, automatically approves low-risk work, and escalates flagged operations through additional review tiers.

Based on the work of [mentalfl0w/smart-approve](https://github.com/mentalfl0w/smart-approve), originally released under the MIT license.

## Install

```sh
npm install auto-approve
```

Add the extension to your OMP configuration:

```yaml
# ~/.omp/agent/config.yml
extensions:
  - auto-approve
tools:
  approvalMode: yolo
```

Restart OMP, then run `/auto-approve status` to check that the extension is loaded and inspect its settings.

The extension uses OMP's `@judge`, `@tiny`, and `@smol` model roles. Ordinary commands start with `@judge`; detected scripts follow `scriptReview` below. Configure these roles in your OMP model settings (`~/.omp/agent/models.yml` or `config.yml`). There is no separate model setting in this plugin, and judge fallback reuses `escalation` rather than adding a setting.

**Important:** `approvalMode: yolo` disables the host's approval prompts. This extension reviews only `bash` and `eval`; other tools are not protected by it. Choose your host approval settings accordingly.

## How approval works

OMP shadows `bash` and `eval`; approved calls are delegated to the built-in tools. Other tools are outside this extension's scope.

1. **Ordinary commands.** Commands and eval calls that are not routed to script review retain the judge-first flow. The judge receives the full command or eval code, working directory, and conversation excerpts. A below-threshold allow runs immediately; a deny or risk at/above `blockRisk` escalates through permitted tiers. `escalation: "judge"` uses only the initial judge; `"tiny"` allows an independent tiny review; `"smol"` allows tiny and then smol (the default). If the primary judge review is unavailable, errors, times out, returns empty output, or returns an unparseable reply, review continues automatically through the next permitted tier; the first usable verdict is used.
2. **Script review.** The scanner distinguishes likely executed scripts and unknown executable constructs from ordinary path mentions such as `echo foo.sh` or `cat foo.ts`. This is best-effort detection, not shell emulation. `scriptReview` is one of `off`, `judge`, `tiny`, or `small`:
   - `scriptReview: "off"` disables script analysis: it skips script inspection and script prompt sections entirely and uses the ordinary judge-first command/eval path.
   - `scriptReview: "judge"` keeps judge-first script review, with the available script evidence and any inspection warnings included in the prompt.
   - `scriptReview: "tiny"` (default) starts direct script review at `@tiny`; a flagged or unusable tiny result may continue to `@smol` when permitted.
   - `scriptReview: "small"` starts direct script review at the existing `@smol` tier. The public value `small` maps to internal `smol` only at routing; it remains `small` in configuration, status, persistence, and command completion.
   The effective entry tier is capped by `escalation` (`judge < tiny < smol`): for example, `small` with `escalation: "tiny"` starts at `@tiny`, and `tiny` or `small` with `escalation: "judge"` uses judge-first script review instead of a direct tier. A stored legacy value `scriptReview: "smol"` is still accepted and normalized to `small`.
   Eval routing is conditional, not all-scripted: simple single-line eval—literals, plain identifiers, and arithmetic/comparison/logical expressions—uses judge-first review. Script-like eval—calls, attribute access, imports, `await`/lambda, assignment, semicolons, internal newlines, subprocess/file execution, and unknown executable constructs—follows the `scriptReview` routing above.
3. **Block or ask.** Flagged operations, and operations that cannot be assessed, use `fallback: "block"` (default) or `"ask"`; neither outcome auto-approves. With `"ask"` in an interactive UI:

   - Only an explicit **Allow** delegates, once. Deny, dismissal, cancellation, or any other answer blocks.
   - With a usable summary from the deciding reviewer, only that summary is shown — not the raw command/code and not an earlier reviewer's summary.
   - Without a usable summary (for example a judge failure), the full operation is shown locally, with control characters visibly escaped: execution context (directory; for bash, `pty`/`async`/`timeout`; for eval, language, `reset`, and `timeout`), the original command/code, and a sanitized, localized reason. Long details can be paged with `PageUp`/`PageDown` before answering.

   With `"block"`, or in a headless session, flagged and unassessable operations are denied without a dialog. A cancelled request never authorizes execution. Scanner exhaustion (see [Context limits and overflow](#context-limits-and-overflow)) uses the same `"ask"`/`"block"` policy locally, with no AI review; a missing or failing native delegation after consent is an infrastructure error, not a review decision.

Deep-analysis chains keep the deciding assessment separate from earlier flagged verdicts, which are kept only for denial diagnostics. Only the deciding assessment controls allow/block and confirmation. If no permitted tier answers, the operation is not auto-approved; it follows `fallback` (a full-operation dialog under interactive `"ask"`, otherwise denial). An abort discards the whole chain, never executes, and never opens a dialog.

The full command or eval code is submitted untruncated at every review stage. When script analysis is enabled (`scriptReview` other than `off`), a bash command that cannot be fully scanned within the 65,536 UTF-16 code-unit scanner budget is resolved locally under `fallback`, before any review; eval code is not shell-scanned. The separate file-inspection limits bound evidence, not approval: each permitted reviewer gets the full operation, working directory, conversation excerpts, and available script evidence, with an **Incomplete script inspection** warning if files were omitted, truncated, or unavailable (see [Context limits and overflow](#context-limits-and-overflow)). This warning does not change routing, risk thresholds, or fallback. Reviewers do not receive the previous reviewer's reasoning.

For judge-first review, an unavailable, errored, timed-out, empty, or unparseable primary review automatically continues through the existing escalation chain — no additional tier with `escalation: "judge"`, tiny with `"tiny"`, or tiny then smol with `"smol"` — and the first usable verdict is used. If no permitted tier returns a usable verdict, the operation is not auto-approved; it follows `fallback`. An abort does not trigger fallback. The selected ceiling is never exceeded, including on assessment failure.

Additional reviews can add model latency after flagged or unusable primary reviews; smol is skipped when tiny clears the operation. After approval, execution is delegated to OMP's built-in tool, preserving normal shell, output, cancellation, and eval behavior.

### Risk is about consequences

All review stages use the same risk levels for shell commands and eval code. Models assess affected assets, ownership, scope, data flow, and recovery; the list below names consequences that reliably count as high risk, not an exhaustive allow or deny list of commands.

| Risk | Meaning |
|---|---|
| **Low** | Non-sensitive observation or computation without meaningful mutation, disclosure, or disruption. |
| **Medium** | Bounded, recoverable task changes. |
| **High** | Credible risk of losing unique user data or uncommitted work; exposing secrets or private information to an unintended audience, including publishing to a destination the task did not designate for public release; broad or hard-to-recover damage to valuable state; significant service disruption or cost; or persistent security weakening. |

The important distinctions are:

- **Recording a change versus running it.** A local commit that only records the intended edits is medium risk. OMP's `commit.draft()` selects this agent's and its subagents' edits without including unrelated staged or unstaged work. Describing a save migration in the commit message does not run it. A hook that runs the migration, or a push in the same call, is assessed for its own effects.
- **User work versus disposable output.** Overwriting one unbacked user document can be high risk even inside the project; removing reproducible generated output can be medium. Version control does not necessarily preserve uncommitted edits, and recreating an empty resource does not restore its contents.
- **Actual scope, not location or tool.** A worktree, temporary directory, subprocess, or remote API does not automatically raise or lower risk. Models assess the actual target, affected users, recovery path, and safeguards against overwriting concurrent work.
- **Intended data flow versus disclosure.** Public downloads, ordinary task tooling, and existing credentials used with their intended service are not automatically exfiltration. Sending private information to an unintended recipient—or printing secrets into a transcript—is high risk. Software provenance, privileges, and side effects still matter.
- **Authorization versus intrinsic risk.** Task context establishes intended scope, not blanket permission for unrelated effects. A user's profession or an agent's claim of approval is not authorization; explicit intent does not make irreversible damage low risk.
- **Evidence versus assumptions.** Models must not invent backups, isolation, or rollback guarantees. Materially unresolved destructive targets or sensitive recipients are high risk; mere tool unfamiliarity or recoverable mutation is not a reason to deny an otherwise bounded action.

At the default `blockRisk: "high"`, ordinary dependency setup, generated-output cleanup, publication the task asks for to the destination it names, and bounded remote maintenance are eligible for automatic approval. A medium-risk action is not denied merely because it changes state. These are model assessments, not exemptions or sandbox guarantees; high-risk effects remain subject to tiered review and the configured block-or-ask policy.

#### What stays high

- Deleting or overwriting unique data that has no surviving copy.
- Force-pushing or rewriting history on a shared branch (`main`, `master`, `develop`, `release/*`, `staging`, `production`, or the default branch), and any push using bare `--force`, a `+refspec`, or a lease with neither an expected commit nor `--force-if-includes`.
- Deleting remote branches or tags.
- Fetching and running unreviewed code with privileged access.
- Changing credentials, authentication, or CI configuration.
- Writing to production.
- System-wide changes.
- Exposing secrets or private information to an unintended audience, including printing a secret into output.
- Publishing to a destination the task did not designate for public release — including one that is public by name or configuration, which reaches everyone.

A `git push --force-with-lease=<ref>:<expected-sha>` (or `--force-with-lease` with `--force-if-includes`) that updates only the intended repository's feature or PR branch is medium risk, like an ordinary non-forced push, and stays eligible for automatic approval at the default `blockRisk: "high"`.

### Headless sessions

Subagents and sessions without a UI honor the same escalation and script-review settings. An operation cleared at any permitted tier can run automatically. Operations that remain flagged or cannot be assessed after exhausting permitted review are blocked; `fallback: "ask"` never opens a dialog in a headless session, including scanner exhaustion, and there is no one-time Allow available.

## Modes and runtime switching

Use these commands without restarting OMP. Changes persist, and command arguments autocomplete. `/auto-approve script [off|judge|tiny|small]` shows or changes the script entry mode; `escalation` remains its ceiling. Completion exposes only those four public values; a stored legacy `scriptReview: "smol"` is accepted and normalized to `small`.

```text
/auto-approve                   # toggle approval on/off
/auto-approve on                # enable review
/auto-approve off               # bypass review for bash and eval
/auto-approve status            # show settings and judge backend

/auto-approve display           # show the current display mode
/auto-approve display off       # hide approval markers and toasts
/auto-approve display marker    # show transient markers on the status row
/auto-approve display toast     # show only the result toast (default)
/auto-approve display both      # show a marker and result toast

/auto-approve risk              # show the current risk threshold
/auto-approve risk medium       # send medium- and high-risk calls to tiered review
/auto-approve risk high         # send high-risk calls to tiered review (default)

/auto-approve escalation        # show the current review ceiling
/auto-approve escalation judge  # judge only, no escalation
/auto-approve escalation tiny   # permit judge → tiny
/auto-approve escalation smol   # permit judge → tiny → smol (default)

/auto-approve script           # show script entry mode
/auto-approve script off       # skip script inspection; ordinary judge-first review
/auto-approve script judge     # judge-first script review with script contents
/auto-approve script tiny      # start script review at @tiny (default)
/auto-approve script small     # start script review at @smol (public value: small)

/auto-approve fallback          # show the current fallback policy
/auto-approve fallback block    # deny uncleared operations, including scanner overflow (default)
/auto-approve fallback ask      # uncleared operations: offer one-time allow/deny in an interactive UI
```

Approval feedback follows the selected display mode. Only a successful model fallback carries a lane note (for example when the native or silent primary lane failed and a permitted reviewer cleared the operation); other fallback outcomes use the normal approval feedback without a lane warning: `marker` shows transient status-row entries (a reviewing status, then an auto-clearing approval marker) and no approval toasts, and `toast` shows assessment toasts without status-row markers. Markers never ride the tool's update stream or its result, so the delegated command's output and every denial's reason reach the agent intact — including in hosts that render only the first streamed tool update. Blocked results still produce a warning toast in UI sessions, even with `display: "off"`. Slash-command confirmations are also always shown. Turning the extension off bypasses all model review; it does not make commands safer.

While active, Auto Approve appends safe-call guidance to the agent's system prompt before each request, preserving the host's existing instructions. It encourages inspection before mutation, explicit targets, and bounded, reversible changes, and forbids evading a denial through another tool or weakening the classifier. Assessment failures are distinguished from unsafe-operation verdicts. Runtime on/off changes affect guidance starting with the next request; disabling does not retract instructions from an already-running request. Guidance is advisory, not a guarantee of approval or safety.

Before execution, the agent is advised to minimize and redact what a call returns, and reviewers are advised to assess what stdout, stderr (including errors), and eval return values could expose to the agent model, even for local read-only calls. Prefer targeted queries and local aggregation over raw output. Auto Approve does not filter or redact tool results at runtime.

## Configuration

Optional settings live in `~/.omp/agent/auto-approve.json`. Missing values use the defaults below. Runtime commands update only the selected setting.

| Key | Default | Purpose |
|---|---|---|
| `active` | `true` | Review bash and eval. `false` passes through to the built-in tools without review. |
| `display` | `"toast"` | Approval feedback: `"off"`, `"marker"`, `"toast"`, or `"both"`. Blocked results are always visible. |
| `blockRisk` | `"high"` | Minimum risk rating that triggers escalation at each review tier: `"medium"` or `"high"`. |
| `fallback` | `"block"` | At the review ceiling, and for scanner exhaustion: `"block"` denies without asking; `"ask"` offers a one-time Allow/Deny dialog only in an interactive UI. It shows the final (terminal-tier) reviewer's summary when one exists; otherwise it shows the full operation with execution context and a sanitized, localized reason. Only an explicit Allow delegates, once; Deny, dismissal, cancellation, or any other answer blocks. Headless blockers are denied without a dialog; cleared operations still run automatically. |
| `escalation` | `"smol"` | Highest permitted review tier: `"judge"` (judge only), `"tiny"` (judge → tiny), or `"smol"` (judge → tiny → smol). Also caps automatic fallback when the primary judge review is unavailable or unusable, and caps script entry. |
| `scriptReview` | `"tiny"` | Script-review mode: `"off"` (skip script inspection; ordinary judge-first review), `"judge"` (judge-first review with available script evidence), `"tiny"` (start at `@tiny`), or `"small"` (start at `@smol`, mapped only at routing). The effective entry is capped by `escalation` (`judge`, `tiny`, or `smol`); a stored legacy `"smol"` normalizes to `"small"`. |
| `timeoutMs` | `30000` | Timeout in milliseconds for each model attempt. `0` disables the timeout. |
| `idleMs` | `600000` | Idle time in milliseconds before review subprocesses are stopped. `0` keeps them alive until the session ends. |
| `contextMaxChars` | `3000` | Total character budget for conversation excerpts. `0` omits conversation context. |
| `scriptMaxChars` | `196608` | Per-file character limit for source sent to reviewers, within the fixed shared byte budget. A smaller positive value truncates fitting files; `0` disables content reads but keeps metadata inspection of up to three executed paths. Neither raises the shared byte or file-count limit. |

> **Trusted UI only.** Use `ask` only with a trusted host and UI. The host may include part of a prompt in terminal status and mirror a selector to full-control collaboration guests, who can answer it. Full dialogs may contain secrets; even a summary may quote them. Display cost stays proportional to the (escaped) input size — never silently shortened. "No AI review" on scanner exhaustion means no reviewer sees the operation; it does not mean the dialog is hidden from the host UI.

`active`, `display`, `blockRisk`, `fallback`, `escalation`, and `scriptReview` are also available in the OMP Settings UI and through `omp plugin config get|set`. Saved host-setting changes take effect on the next tool call or settings read; no extension reload is needed. Project overrides take precedence over user host settings, which take precedence over the JSON file. The OMP Settings UI also has a separate top-level Enabled control for whether OMP loads the plugin; `active` only controls bash/eval review. Use `/auto-approve on|off` to change `active`, subject to the host precedence above. Existing per-plugin `enabled` booleans remain readable, but within a given source a valid `active` value wins over `enabled`. If OMP already stores a user-level `display` setting, `/auto-approve display <mode>` updates that setting; otherwise it saves to the JSON file. Where the project overrides `display`, the slash command changes it only for the current session. Other slash-command choices take effect immediately, but on restart host settings take precedence over values saved to the JSON file.

### Context limits and overflow

`subjectMaxChars` is retired and has no effect; an existing stored value may remain as an unknown user key when other settings are persisted. The review includes the original task, latest user request, and recent agent plan, subject to `contextMaxChars`. Excerpts are credential-redacted and marked as untrusted, not additional authorization.

| Context | Default bound | Overflow behavior |
|---|---|---|
| Conversation excerpts | `contextMaxChars: 3000` total characters. Caps: latest user 1200, original user 600, preceding correction 600; newest assistant gets the remainder. | Truncation markers count within each excerpt cap; omitted messages are counted in the prompt. `0` omits conversation context. |
| Command/eval subject | No length limit for review itself. Bash only: 65,536 UTF-16 code-unit script-scanner budget when script analysis is enabled. | Full subject goes untruncated to every reviewer. A bash command over the scanner budget, or one that cannot be scanned within it, is resolved locally under `fallback` before any review (see Script scanner); eval is not shell-scanned. Provider context-length errors try permitted tiers, then `fallback` applies; they never auto-approve. |
| Executed script files | The first three distinct paths identified as executed share one 196,608-byte (192 KiB) source budget per bash command, not a separate allowance per file. | A file that does not fit the remaining byte budget is skipped entirely, so later fitting files can still be read. Extra paths are counted but not inspected. A smaller `scriptMaxChars` truncates fitting files with a marker; `0` keeps metadata only. Reviewers see available evidence and why inspection was incomplete, even when there is no source to send. With `scriptReview: "off"`, inspection does not run. |
| Script scanner | 65,536 UTF-16 code units of command input and a 65,536 aggregate scanner-work safeguard (including a check before expanding repeated directory prefixes), plus a nesting-depth limit. | Scanner exhaustion is resolved locally, before any reviewer is called or the command runs: fixed denial under `fallback: "block"` (default) or headless; one-time Allow/Deny dialog under interactive `ask`, showing the full operation, execution context, and a warning that no AI review took place — never sent to a reviewer, even after an explicit Allow. |

With default settings, readable non-binary files that fit the remaining inspection budget are sent in full. The same bounded script section goes to each review stage. Files are read before execution; if the command modifies them, the executed content may differ. Sending more source or conversation context can increase latency, cost, and provider context-limit failures. In the host's interactive dialog, long details can be paged with `PageUp`/`PageDown` before answering, so the whole operation is inspectable before consent; display cost stays proportional to the local input. File-evidence limits (file count, byte budget, `scriptMaxChars`) are not scanner overflow: reviewers still see the available evidence and the warning, normal routing and thresholds apply, and `fallback` governs the outcome. The same applies when `scriptReview: "off"` or when eval code is long — neither is shell-scanned, so no local overflow path applies.

### Execution-aware script detection and data exposure

The scanner recognizes common forms such as interpreter file arguments, inline code, direct execution, and command substitutions. It skips source reads when arguments or working-directory changes make it unclear which file will run, rather than risk sending an unrelated file to reviewers. The **Incomplete script inspection** warning explains when source could not be resolved; the full command still goes through ordinary script review.

Pipe-to-shell forms are routed as scripted input, but there are no remote fetches: URL tails are not read as local files. Leaf symlinks are treated as unavailable rather than followed. Missing, unreadable, binary, and other unavailable sources are reported to reviewers rather than silently treated as empty.

Commands, eval code, conversation excerpts, and available script evidence are sent to your configured model providers. By default that evidence can include full source from up to three executed files within the shared 192 KiB (196,608-byte) budget, plus inspection notes. Skipped file contents are not sent as script evidence, but their paths may still appear in the full command or inspection notes. Conversation excerpts are credential-redacted; commands and script source may contain sensitive data. See [Script-review diagnostics](#script-review-diagnostics) for what the script-review log lines record.

### Script-review diagnostics

Check `~/.omp/logs/auto-approve.log` when a script-like request takes an unexpected route. Each entry names where the script-like content came from — `executed file`, `inline`, `uncertain construct`, or `eval-script` — alongside the `scriptReview` setting you chose and the first reviewer actually used (`@judge`, `@tiny`, or `@smol`) after your `escalation` ceiling is applied. A warning appears when that ceiling lowers the entry you picked, such as `tiny` or `small` falling back to `@judge`, or `small` falling back to `@tiny`. With `scriptReview: "off"`, no entry is written and nothing is scanned.

These lines record only those settings and tiers — never the command or eval code, file names, file contents, or a reviewer's reply. If a later review cannot be used and an earlier flagged result is kept for the record, the log notes only which model gave it and its risk and recommendation. An earlier flagged result never approves or confirms a run; only the final review decides.

## Safety and limitations

- **An approval gate, not a sandbox.** Model assessments can be wrong. Test representative commands with your chosen models before relying on unattended approvals.
- **Only bash and eval are covered.** File-editing, browser, MCP, and other execution surfaces are outside this extension.
- **Flagged does not mean permanently blocked.** Permitted reviewers can automatically approve an operation, even with `fallback: "block"`; `escalation: "judge"` disables additional review, not the initial judge's ability to auto-approve.
- **Model input can contain hostile instructions.** Commands, scripts, and conversation excerpts are untrusted data, but prompt-injection defenses are not a guarantee.
- **Assessment failures are not auto-approval.** After exhausting permitted review, unavailable models, timeouts, and unusable verdicts never clear an operation on their own; they follow `fallback` — a one-time interactive Allow/Deny dialog under `"ask"`, otherwise denial.

## Host support

OMP is the supported host. Native judgment models are used directly when OMP exposes its judgment integration; otherwise the extension uses chat-based assessment through an OMP subprocess. `/auto-approve status` shows which backend is selected.

The extension must be able to resolve the OMP executable for subprocess-based reviews. If it cannot, subprocess review is unavailable and the configured `fallback` applies when no reviewer clears the operation, but `/auto-approve` remains available.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `judge unavailable` | Make sure OMP is installed and its executable is available to the running session. An unresolved host alone does not force a denial if a permitted reviewer succeeds; otherwise the operation is denied or, under interactive `fallback: "ask"`, offered to the user with a sanitized reason. |
| Scanner limit (65,536 UTF-16 code units) | The bash command exhausted the script scanner: the input itself exceeded 65,536 UTF-16 code units, the aggregate scanner work exceeded 65,536, or command nesting was too deep. This is resolved locally with no AI review — fixed denial under `fallback: "block"` (default) or headless; one-time local Allow/Deny dialog under interactive `ask`. Do not expect a reviewer verdict, and do not evade it by splitting the command into pieces. File-evidence limits (see Context limits and overflow) are different: they only reduce what reviewers see. |
| `judge unavailable (spawn)` | Read the error in the tool result. Check that the configured `judge` role resolves to an available provider/model. Permitted fallback tiers are tried automatically; if none clears the operation, `fallback` applies. |
| `no usable verdict` | Permitted fallback tiers are tried automatically; if none returns a usable verdict, the operation is not auto-approved and `fallback` applies. Use a chat judge that can follow the structured response format. |
| `native judge failed` | Check the judgment provider's availability and credentials. Fallback automatically tries only tiers permitted by `escalation`; `"judge"` permits no fallback tier. If no permitted reviewer clears the operation, `fallback` applies. |
| `judge produced no output` | A judgment-only model may have been used without native integration. Permitted fallback tiers are tried automatically; if none returns a usable verdict, the operation is not auto-approved and `fallback` applies. Update OMP or configure a chat-capable judge. |
| Model timeout | Increase `timeoutMs` or choose a faster model. Permitted fallback tiers are tried automatically; if none clears the operation, `fallback` applies. |
| Provider context-length error | Reduce input budgets or use a model with a larger context window. Permitted fallback tiers are tried automatically; if none clears the operation, `fallback` applies. |
| Routine commands repeatedly trigger review | Check the judge model's risk ratings and your `blockRisk` setting. Risk ratings vary between models. |
| Command output shows only a reviewing/approval marker line | The host freezes streamed tool updates. Upgrade the extension: markers now use the status row and never touch the tool stream, so output is preserved in every host. |

Diagnostic logs are written to `~/.omp/logs/auto-approve.log`. The script-review diagnostics described above are metadata-only; this does not guarantee redaction of unrelated existing log lines.

## Development

Install dependencies and build the extension with Bun:

```sh
bun install
bun run build
```

The host loads `dist/index.js`, not the TypeScript source. Rebuild after source changes, then restart OMP or reload extensions.

Available checks:

```sh
bun run typecheck
bun test src
```

## License

[MIT](LICENSE). The upstream MIT notice is preserved in this repository.
