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

The extension uses OMP's `@judge` model role for the initial assessment and `@tiny` / `@smol` for additional review. Configure these roles in your OMP model settings (`~/.omp/agent/models.yml` or `config.yml`). There is no separate model setting in this plugin.

**Important:** `approvalMode: yolo` disables the host's approval prompts. This extension reviews only `bash` and `eval`; other tools are not protected by it. Choose your host approval settings accordingly.

## How approval works

1. **Initial assessment.** The judge reviews the full command or eval code, its working directory, relevant conversation excerpts, and detected script files.
2. **Automatic approval.** An allow verdict below the configured risk threshold runs immediately.
3. **Tiered review.** A deny verdict or a risk rating at or above the threshold escalates through the permitted tiers. `escalation: "judge"` uses only the initial judge; `"tiny"` allows an independent tiny review; `"smol"` allows tiny and then smol (the default). A below-threshold verdict without a deny recommendation at any tier runs the operation automatically.
4. **Block or ask.** At the selected ceiling, an operation that remains flagged reaches the configured block-or-ask policy. It is blocked by default. With `fallback: "ask"`, an interactive session can show the final reviewer's risk summary and let you allow it once or deny it. If the final reviewer cannot produce a usable verdict, or its flagged verdict lacks a summary, the operation is blocked without a dialog; an earlier reviewer's summary is not substituted.

The full command or eval code is submitted at every review stage, without a plugin-imposed subject length limit. An operation that cannot be assessed is blocked, not silently approved. Actual native judgment failures and silent chat judges fall back through the permitted review tiers: none with `"judge"`, only tiny with `"tiny"`, or tiny then smol with `"smol"`. Other chat errors and unparseable initial judge replies fail closed. The selected ceiling is never exceeded, including on assessment failure.

Additional reviews add model latency only to flagged operations; smol is skipped when tiny clears the operation. Each tier independently receives the operation and context, not the previous reviewer's reasoning. After approval, execution is delegated to OMP's built-in tool, preserving its normal shell, output, cancellation, and eval behavior.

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

Subagents and sessions without a UI honor the same configured escalation ceiling. An operation cleared at any permitted tier can run automatically. Operations that remain flagged or cannot be assessed after exhausting permitted review are blocked; `fallback: "ask"` never opens a dialog in a headless session.

## Modes and runtime switching

Use these commands without restarting OMP. Changes persist, and command arguments autocomplete.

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

/auto-approve fallback          # show the current fallback policy
/auto-approve fallback block    # block operations still flagged after review (default)
/auto-approve fallback ask      # offer allow-once/deny when a UI and summary are available
```

Approval feedback, including judge-fallback diagnostics, follows the selected display mode: `marker` shows transient status-row entries (a reviewing status, then an auto-clearing approval marker) and no approval toasts, and `toast` shows assessment toasts without status-row markers. Markers never ride the tool's update stream or its result, so the delegated command's output and every denial's reason reach the agent intact — including in hosts that render only the first streamed tool update. Blocked results still produce a warning toast in UI sessions, even with `display: "off"`. Slash-command confirmations are also always shown. Turning the extension off bypasses all model review; it does not make commands safer.

While enabled, Auto Approve appends safe-call guidance to the agent's system prompt before each request, preserving the host's existing instructions. It encourages inspection before mutation, explicit targets, and bounded, reversible changes, and forbids evading a denial through another tool or weakening the classifier. Assessment failures are distinguished from unsafe-operation verdicts. Runtime on/off changes affect guidance starting with the next request; disabling does not retract instructions from an already-running request. Guidance is advisory, not a guarantee of approval or safety.

## Configuration

Optional settings live in `~/.omp/agent/auto-approve.json`. Missing values use the defaults below. Runtime commands update only the selected setting.

| Key | Default | Purpose |
|---|---|---|
| `enabled` | `true` | Enable review of bash and eval. `false` passes through to the built-in tools. |
| `display` | `"toast"` | Approval feedback: `"off"`, `"marker"`, `"toast"`, or `"both"`. Blocked results are always visible. |
| `blockRisk` | `"high"` | Minimum risk rating that triggers escalation at each review tier: `"medium"` or `"high"`. |
| `fallback` | `"block"` | At the review ceiling: `"block"` denies; `"ask"` offers confirmation only when the final reviewer returns a flagged verdict with a risk summary and an interactive UI is available. |
| `escalation` | `"smol"` | Highest permitted review tier: `"judge"` (judge only), `"tiny"` (judge → tiny), or `"smol"` (judge → tiny → smol). Also caps initial judge-failure fallback. |
| `timeoutMs` | `30000` | Timeout in milliseconds for each model attempt. `0` disables the timeout. |
| `idleMs` | `600000` | Idle time in milliseconds before review subprocesses are stopped. `0` keeps them alive until the session ends. |
| `contextMaxChars` | `3000` | Total character budget for conversation excerpts. `0` omits conversation context. |
| `scriptMaxChars` | `4000` | Per-file character budget for referenced scripts. `0` disables script-file reads. |

`enabled`, `display`, `blockRisk`, `fallback`, and `escalation` are also available in the OMP Settings UI and through `omp plugin config get|set`. Saved host-setting changes take effect on the next tool call or settings read; no extension reload is needed. Project overrides take precedence over user host settings, which take precedence over the JSON file. If OMP already stores a user-level `display` setting, `/auto-approve display <mode>` updates that setting; otherwise it saves to the JSON file. Where the project overrides `display`, the slash command changes it only for the current session. Other slash-command choices take effect immediately, but on restart host settings take precedence over values saved to the JSON file.

`subjectMaxChars` is retired and has no effect. An existing stored value may remain as an unknown user key when other settings are persisted. Conversation and referenced-script budgets are unchanged.

### What the models see

The review includes the original task, latest user request, and recent agent plan, subject to `contextMaxChars`. These excerpts are credential-redacted and marked as untrusted input, not additional authorization.

For bash commands, the extension reviews inline scripts and reads up to three detected script files relative to the execution directory. Common shell, Python, JavaScript/TypeScript, and other script extensions are recognized. Each file is capped at `scriptMaxChars`; missing, unreadable, binary, or oversized files are reported to the model. Remote URLs are not fetched, and script paths containing spaces are not detected, even when quoted.

Choose conversation and referenced-script budgets that fit your review models' context windows alongside the full command or code. Increasing these budgets can increase latency, cost, and context-limit failures.

## Safety and limitations

- **An approval gate, not a sandbox.** Model assessments can be wrong. Test representative commands with your chosen models before relying on unattended approvals.
- **Only bash and eval are covered.** File-editing tools, browser tools, MCP tools, and other execution surfaces are outside this extension's scope.
- **Flagged does not mean permanently blocked.** Permitted reviewers can automatically approve an operation in any session, even with `fallback: "block"`. `escalation: "judge"` disables additional review, not the initial judge's ability to auto-approve.
- **Confirmation shows a model-generated summary**, not the raw command or code. It is available only when the full input was assessed and the final permitted reviewer provides a flagged verdict with a risk summary.
- **Model input can contain hostile instructions.** Commands, scripts, and conversation excerpts are treated as untrusted data, but prompt-injection defenses are not a guarantee.
- **Review data goes to your configured model providers.** Commands, code, conversation excerpts, and script contents may contain sensitive information. Credential redaction of conversation excerpts does not replace reviewing what you send to a provider.
- **Assessment failures block execution.** Unavailable models, timeouts, and unusable verdicts do not grant permission.

## Host support

OMP is the supported host. Native judgment models are used directly when OMP exposes its judgment integration; otherwise the extension uses chat-based assessment through an OMP subprocess. `/auto-approve status` shows which backend is selected.

The extension must be able to resolve the OMP executable for subprocess-based reviews. If it cannot, those assessments fail closed, but `/auto-approve` remains available.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `judge unavailable` | Make sure OMP is installed and its executable is available to the running session. |
| `judge unavailable (spawn)` | Read the error in the tool result. Check that the configured `judge` role resolves to an available provider/model. |
| `no usable verdict` | Use a chat judge that can follow the structured response format. |
| `native judge failed` | Check the judgment provider's availability and credentials. Fallback uses only tiers permitted by `escalation`; `"judge"` disables fallback. |
| `judge produced no output` | A judgment-only model may have been used without native integration. Update OMP or configure a chat-capable judge. |
| Model timeout | Increase `timeoutMs` or choose a faster model. |
| Provider context-length error | Reduce input budgets or use a model with a larger context window. |
| Routine commands repeatedly trigger review | Check the judge model's risk ratings and your `blockRisk` setting. Risk ratings vary between models. |
| Command output shows only a reviewing/approval marker line | The host freezes streamed tool updates. Upgrade the extension: markers now use the status row and never touch the tool stream, so output is preserved in every host. |

Diagnostic logs are written to `~/.omp/logs/auto-approve.log`. The rotating log records identifiers and verdicts rather than raw commands, with failure details redacted.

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
