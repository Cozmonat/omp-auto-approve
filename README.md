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

1. **Ordinary commands.** Commands and eval calls that are not routed to script review retain the judge-first flow. The judge receives the full command or eval code, working directory, conversation excerpts, and—when script inspection runs and collects executed script files—their script section. A below-threshold allow runs immediately; a deny or risk at/above `blockRisk` escalates through permitted tiers. `escalation: "judge"` uses only the initial judge; `"tiny"` allows an independent tiny review; `"smol"` allows tiny and then smol (the default). If the primary judge review is unavailable, errors, times out, returns empty output, or returns an unparseable reply, review continues automatically through the next permitted tier; the first usable verdict is used.
2. **Script review.** Detection is execution-aware: only scripts a command actually executes (interpreter file arguments, inline interpreter code, heredocs/herestrings and pipes feeding an interpreter, direct script execution, wrappers around those forms, and command substitutions) or unknown executable constructs are scripted input. Bare path mentions—such as `echo foo.sh`, `cp a.sh b.sh`, or `cat foo.ts`, quoted strings, and comments—are non-executed references: they are never read, never trigger script entry, and never hard-block on limits. `scriptReview` is one of `off`, `judge`, `tiny`, or `small`:
   - `scriptReview: "off"` disables script analysis: it skips script inspection and script prompt sections entirely and uses the ordinary judge-first command/eval path.
   - `scriptReview: "judge"` keeps judge-first script review, with collected executed-script contents included in the prompt.
   - `scriptReview: "tiny"` (default) starts direct script review at `@tiny`; a flagged or unusable tiny result may continue to `@smol` when permitted.
   - `scriptReview: "small"` starts direct script review at the existing `@smol` tier. The public value `small` maps to internal `smol` only at routing; it remains `small` in configuration, status, persistence, and command completion.
   The effective entry tier is capped by `escalation` (`judge < tiny < smol`): for example, `small` with `escalation: "tiny"` starts at `@tiny`, and `tiny` or `small` with `escalation: "judge"` uses judge-first script review instead of a direct tier. A stored legacy value `scriptReview: "smol"` is still accepted and normalized to `small`.
   Eval routing is conditional, not all-scripted: simple single-line eval—literals, plain identifiers, and arithmetic/comparison/logical expressions—uses judge-first review. Script-like eval—calls, attribute access, imports, `await`/lambda, assignment, semicolons, internal newlines, subprocess/file execution, and unknown executable constructs—follows the `scriptReview` routing above.
3. **Block or ask.** At the selected ceiling, flagged operations use `fallback: "block"` (default) or `"ask"`. Ask is available only in an interactive UI when the final (terminal-tier) reviewer returns a flagged verdict with a risk summary; confirmation shows only that final reviewer's summary, not the raw command/code and not an earlier reviewer's summary. Otherwise the operation is blocked.

Deep-analysis chains keep the terminal assessment (`final`) separate from earlier flagged verdicts (`evidence`). Only `final` controls allow/block decisions and confirmation. An earlier flagged verdict is retained as `evidence` only for denial diagnostics/details when no usable terminal assessment exists (a later tier was unavailable or its reply was unparseable); it never authorizes approval, confirmation, or delegation. If no permitted tier answers, both are absent and the operation fails closed. An abort discards the whole chain—including any earlier flagged evidence—never executes, and never opens a dialog.

The full command or eval code is submitted untruncated at every review stage — there is no subject length limit for review itself. The exception for the subject itself is shell scanning: when script analysis is enabled (`scriptReview` other than `off`), a bash command that exceeds, or cannot be fully scanned within, the 100000-character scanner budget is rejected before any review; eval code is not shell-scanned. Executed files have separate hard limits when script inspection runs (see [Context limits and overflow](#context-limits-and-overflow)). Each tier independently receives the operation, working directory, conversation excerpts, and script section—not the previous reviewer's reasoning. For ordinary judge-first commands, an unavailable, errored, timed-out, empty, or unparseable primary judge review automatically continues through the existing escalation chain — no additional tier with `escalation: "judge"`, tiny with `"tiny"`, or tiny then smol with `"smol"` — and the first usable verdict is used. If no permitted tier returns a usable verdict, the operation fails closed. An abort does not trigger fallback. The selected ceiling is never exceeded, including on assessment failure.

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

Subagents and sessions without a UI honor the same escalation and script-review settings. An operation cleared at any permitted tier can run automatically. Operations that remain flagged or cannot be assessed after exhausting permitted review are blocked; `fallback: "ask"` never opens a dialog in a headless session.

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
/auto-approve fallback block    # block operations still flagged after review (default)
/auto-approve fallback ask      # offer allow-once/deny when a UI and summary are available
```

Approval feedback follows the selected display mode. Native or silent primary-judge failures retain lane diagnostics on that approval surface; other fallback outcomes use the normal approval feedback without a lane warning: `marker` shows transient status-row entries (a reviewing status, then an auto-clearing approval marker) and no approval toasts, and `toast` shows assessment toasts without status-row markers. Markers never ride the tool's update stream or its result, so the delegated command's output and every denial's reason reach the agent intact — including in hosts that render only the first streamed tool update. Blocked results still produce a warning toast in UI sessions, even with `display: "off"`. Slash-command confirmations are also always shown. Turning the extension off bypasses all model review; it does not make commands safer.

While active, Auto Approve appends safe-call guidance to the agent's system prompt before each request, preserving the host's existing instructions. It encourages inspection before mutation, explicit targets, and bounded, reversible changes, and forbids evading a denial through another tool or weakening the classifier. Assessment failures are distinguished from unsafe-operation verdicts. Runtime on/off changes affect guidance starting with the next request; disabling does not retract instructions from an already-running request. Guidance is advisory, not a guarantee of approval or safety.

Before execution, the agent is advised to minimize and redact what a call returns, and reviewers are advised to assess what stdout, stderr (including errors), and eval return values could expose to the agent model, even for local read-only calls. Prefer targeted queries and local aggregation over raw output. Auto Approve does not filter or redact tool results at runtime.

## Configuration

Optional settings live in `~/.omp/agent/auto-approve.json`. Missing values use the defaults below. Runtime commands update only the selected setting.

| Key | Default | Purpose |
|---|---|---|
| `active` | `true` | Review bash and eval. `false` passes through to the built-in tools without review. |
| `display` | `"toast"` | Approval feedback: `"off"`, `"marker"`, `"toast"`, or `"both"`. Blocked results are always visible. |
| `blockRisk` | `"high"` | Minimum risk rating that triggers escalation at each review tier: `"medium"` or `"high"`. |
| `fallback` | `"block"` | At the review ceiling: `"block"` denies; `"ask"` offers confirmation only when the final (terminal-tier) reviewer returns a flagged verdict with a risk summary and an interactive UI is available. Confirmation shows only that final reviewer's summary. |
| `escalation` | `"smol"` | Highest permitted review tier: `"judge"` (judge only), `"tiny"` (judge → tiny), or `"smol"` (judge → tiny → smol). Also caps automatic fallback when the primary judge review is unavailable or unusable, and caps script entry. |
| `scriptReview` | `"tiny"` | Script-review mode: `"off"` (skip script inspection; ordinary judge-first review), `"judge"` (judge-first script review with collected script contents), `"tiny"` (start at `@tiny`), or `"small"` (start at `@smol`, mapped only at routing). The effective entry is capped by `escalation` (`judge`, `tiny`, or `smol`); a stored legacy `"smol"` normalizes to `"small"`. |
| `timeoutMs` | `30000` | Timeout in milliseconds for each model attempt. `0` disables the timeout. |
| `idleMs` | `600000` | Idle time in milliseconds before review subprocesses are stopped. `0` keeps them alive until the session ends. |
| `contextMaxChars` | `3000` | Total character budget for conversation excerpts. `0` omits conversation context. |
| `scriptMaxChars` | `100000` | Per-file character budget; the default reads full files within the hard byte cap. `0` disables content reads only: executed scripts are still metadata-inspected, and the hard 3-file and 100000-byte-per-file limits still apply. |

`active`, `display`, `blockRisk`, `fallback`, `escalation`, and `scriptReview` are also available in the OMP Settings UI and through `omp plugin config get|set`. Saved host-setting changes take effect on the next tool call or settings read; no extension reload is needed. Project overrides take precedence over user host settings, which take precedence over the JSON file. The OMP Settings UI also has a separate top-level Enabled control for whether OMP loads the plugin; `active` only controls bash/eval review. Use `/auto-approve on|off` to change `active`, subject to the host precedence above. Existing per-plugin `enabled` booleans remain readable, but within a given source a valid `active` value wins over `enabled`. If OMP already stores a user-level `display` setting, `/auto-approve display <mode>` updates that setting; otherwise it saves to the JSON file. Where the project overrides `display`, the slash command changes it only for the current session. Other slash-command choices take effect immediately, but on restart host settings take precedence over values saved to the JSON file.

### Context limits and overflow

`subjectMaxChars` is retired and has no effect; an existing stored value may remain as an unknown user key when other settings are persisted. The review includes the original task, latest user request, and recent agent plan, subject to `contextMaxChars`. Excerpts are credential-redacted and marked as untrusted, not additional authorization. The full command or eval subject is sent untruncated at every review stage, with no subject length limit for review itself. When script inspection runs, two separate size-based pre-review rejections apply (see the table below): the bash shell-scanner limit on the shell input itself, and the hard limits on executed files (count and per-file bytes).

| Context | Default bound | Overflow behavior |
|---|---|---|
| Conversation excerpts | `contextMaxChars: 3000` total characters. Caps: latest user 1200, original user 600, preceding correction 600; newest assistant gets the remainder. | Truncation markers count within each excerpt cap; omitted messages are counted in the prompt. `0` omits conversation context. |
| Command/eval subject | No length limit for review itself. Bash only: 100000-character script-scanner budget when script analysis is enabled. | Full subject goes untruncated to every reviewer. A bash command over the scanner budget, or one that cannot be scanned within it, is rejected before any review; eval is not shell-scanned. Provider context-length errors follow the permitted-tier/fail-closed rules; they never silently approve. |
| Referenced script files | Only executed/inline scripts are read: up to 3 distinct executed paths, resolved relative to the execution working directory, unless a recognized wrapper with a literal directory change (`env -C`, `sudo -D`, or `--chdir`) sets a different base for its program; unknown or dynamic directory changes are not guessed. Explicit local Node preloads are checked as executed paths under the same limits as the main script; `scriptMaxChars: 100000` characters per file by default; hard refusal above `100000` bytes per file. Non-executed references are never read and do not count toward the limit. | Smaller explicit budgets truncate source with a marker; the marker is additional. `0` disables content reads but retains metadata inspection and the 3-file/100000-byte hard limits. `>3` executed distinct paths or an executed file `>100000` bytes blocks before any model call or execution; `fallback: ask` is not a bypass. With `scriptReview: "off"`, script inspection does not run at all. |
| Script scanner | Fixed `100000`-character budget when script inspection runs. | Commands at exactly the bound are classified normally. A command longer than the bound, or one that cannot be scanned within it, fails closed with a fixed overflow reason and blocks before any model call or execution; it is never classified as non-executed. |

With the default script budget and script inspection enabled, non-binary executed files within the hard byte ceiling are sent in full. The same bounded script section is supplied to each review stage. Files are snapshotted before execution; if the command modifies them, the executed content may differ. Increasing conversation or script budgets can increase latency, cost, and context-limit failures.

### Execution-aware script detection and data exposure

Detection is execution-aware rather than lexical: a bounded, single-pass scanner finds scripts a command actually executes—interpreter file arguments, inline interpreter code, heredocs/herestrings and pipes feeding an interpreter, direct script execution such as `./run.sh`, wrappers around those forms, absolute interpreter paths, and command substitutions—plus unknown or otherwise uncertain executable constructs, which remain script-like for routing under the applicable `scriptReview`/`escalation` ceiling rather than being rejected automatically. The scanner is a bounded, best-effort, single-pass heuristic, not a shell parser or interpreter: it does not execute, expand, or follow shell syntax. Scanner budget exhaustion is different: when script inspection runs, an unscannable command hard-blocks before review (see the context table); with `scriptReview: "off"`, no scan runs. Recognized extensions cover shell, Python, JavaScript/TypeScript, Ruby, Perl, PHP, Lua, and PowerShell. Bare mentions such as `echo foo.sh`, `cp a.sh b.sh`, or `cat foo.ts`, quoted strings, comments, and heredoc bodies are non-executed references: they are never read, never trigger script entry, and never hard-block on the file-count or byte limits. Only executed/inline scripts are collected, within the hard limits above; scanner exhaustion fails closed as described in the context table.

Pipe-to-shell forms are routed as scripted input, but there are no remote fetches: URL tails are not read as local files. Leaf symlinks are treated as unavailable rather than followed. Missing, unreadable, binary, and other non-hard-limit read failures are reported to the model rather than silently treated as empty.

Script contents, commands, eval code, and conversation excerpts are sent to your configured model providers; by default this can include full files up to the hard limit. Conversation excerpts are credential-redacted, but that does not make commands or scripts safe to send. See [Script-review diagnostics](#script-review-diagnostics) for what the script-review log lines record.

### Script-review diagnostics

Check `~/.omp/logs/auto-approve.log` when a script-like request takes an unexpected route. Each entry names where the script-like content came from — `executed file`, `inline`, `uncertain construct`, or `eval-script` — alongside the `scriptReview` setting you chose and the first reviewer actually used (`@judge`, `@tiny`, or `@smol`) after your `escalation` ceiling is applied. A warning appears when that ceiling lowers the entry you picked, such as `tiny` or `small` falling back to `@judge`, or `small` falling back to `@tiny`. With `scriptReview: "off"`, no entry is written and nothing is scanned.

These lines record only those settings and tiers — never the command or eval code, file names, file contents, or a reviewer's reply. If a later review cannot be used and an earlier flagged result is kept for the record, the log notes only which model gave it and its risk and recommendation. An earlier flagged result never approves or confirms a run; only the final review decides.

## Safety and limitations

- **An approval gate, not a sandbox.** Model assessments can be wrong. Test representative commands with your chosen models before relying on unattended approvals.
- **Only bash and eval are covered.** File-editing, browser, MCP, and other execution surfaces are outside this extension.
- **Flagged does not mean permanently blocked.** Permitted reviewers can automatically approve an operation, even with `fallback: "block"`; `escalation: "judge"` disables additional review, not the initial judge's ability to auto-approve.
- **Model input can contain hostile instructions.** Commands, scripts, and conversation excerpts are untrusted data, but prompt-injection defenses are not a guarantee.
- **Assessment failures block execution.** After exhausting permitted review, unavailable models, timeouts, and unusable verdicts do not grant permission.

## Host support

OMP is the supported host. Native judgment models are used directly when OMP exposes its judgment integration; otherwise the extension uses chat-based assessment through an OMP subprocess. `/auto-approve status` shows which backend is selected.

The extension must be able to resolve the OMP executable for subprocess-based reviews. If it cannot, those assessments fail closed, but `/auto-approve` remains available.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `judge unavailable` | Make sure OMP is installed and its executable is available to the running session. |
| `judge unavailable (spawn)` | Read the error in the tool result. Check that the configured `judge` role resolves to an available provider/model. |
| `no usable verdict` | Permitted fallback tiers are tried automatically; if none returns a usable verdict, the operation is blocked. Use a chat judge that can follow the structured response format. |
| `native judge failed` | Check the judgment provider's availability and credentials. Fallback automatically tries only tiers permitted by `escalation`; `"judge"` permits no fallback tier. |
| `judge produced no output` | A judgment-only model may have been used without native integration. Permitted fallback tiers are tried automatically; if none returns a usable verdict, the operation is blocked. Update OMP or configure a chat-capable judge. |
| Model timeout | Increase `timeoutMs` or choose a faster model. |
| Provider context-length error | Reduce input budgets or use a model with a larger context window. |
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
