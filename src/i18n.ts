/**
 * Auto Approve — i18n (en / zh).
 *
 * User-facing strings only.  The judge prompt is intentionally English-only
 * (it is model-facing, not user-facing) and lives in judge.ts.
 * `format(key, ...args)` substitutes `{0}`, `{1}`, … in order; an absent
 * argument leaves the placeholder untouched so parity tests can diff them.
 */

export type I18nLang = "en" | "zh";

interface Dictionary {
  help: string;
  cmdDescription: string;
  statusEnabled: string;
  statusJudgeNative: string;
  statusJudgeChat: string;
  statusDisabled: string;
  switchEnabled: string;
  switchDisabled: string;
  switchDisplay: string;
  switchDisplayProject: string;
  switchDisplayUnsaved: string;
  switchRisk: string;
  notifyApproved: string;
  notifyBlocked: string;
  markerApproved: string;
  reasonFallback: string;
  reasonDeny: string;
  reasonHighRisk: string;
  reasonMediumRisk: string;
  reasonNoVerdict: string;
  reasonJudgeSilent: string;
  reasonNativeFailed: string;
  reasonTerminalReviewUnavailable: string;
  reasonReviewTimedOut: string;
  riskLow: string;
  riskMedium: string;
  riskHigh: string;
  blocked: string;
  deniedJudgeDeclined: string;
  deniedJudgeRisk: string;
  deniedJudgeUnavailable: string;
  deniedNoVerdict: string;
  deniedJudgeSilent: string;
  deniedScriptRisk: string;
  deniedScriptUnavailable: string;
  deniedScriptOverflow: string;
  deniedUserDenied: string;
  deniedDeepConfirmed: string;
  headlessNote: string;
  analyzing: string;
  analyzingEval: string;
  notifyJudgeSilent: string;
  notifyNativeFailed: string;
  cmdOnDescription: string;
  cmdOffDescription: string;
  cmdStatusDescription: string;
  cmdDisplayDescription: string;
  cmdRiskDescription: string;
  cmdDisplayOffDescription: string;
  cmdDisplayMarkerDescription: string;
  cmdDisplayToastDescription: string;
  cmdDisplayBothDescription: string;
  cmdRiskMediumDescription: string;
  cmdRiskHighDescription: string;
  cmdFallbackDescription: string;
  cmdFallbackAskDescription: string;
  cmdFallbackBlockDescription: string;
  fallbackStatus: string;
  fallbackSwitched: string;
  cmdEscalationDescription: string;
  cmdEscalationJudgeDescription: string;
  cmdEscalationTinyDescription: string;
  cmdEscalationSmolDescription: string;
  escalationStatus: string;
  escalationSwitched: string;
  cmdScriptDescription: string;
  cmdScriptOffDescription: string;
  cmdScriptJudgeDescription: string;
  cmdScriptTinyDescription: string;
  cmdScriptSmallDescription: string;
  scriptStatus: string;
  scriptSwitched: string;
  displayStatus: string;
  riskStatus: string;
  confirmTitle: string;
  allowPrompt: string;
  confirmAllowChoice: string;
  confirmDenyChoice: string;
  confirmReasonLabel: string;
  confirmOverflowNotice: string;
  confirmCwdLabel: string;
  confirmBaseLabel: string;
  confirmUnknownDirectory: string;
  confirmLanguageLabel: string;
  confirmPtyLabel: string;
  confirmAsyncLabel: string;
  confirmResetLabel: string;
  confirmTimeoutLabel: string;
  confirmSummaryLabel: string;
  confirmCommandLabel: string;
  confirmCodeLabel: string;
  confirmEscapeNote: string;
  userDenied: string;
  riskUser: string;
  riskDeep: string;
}

const EN: Dictionary = {
  help: [
    "auto-approve — judge-model auto-approval for bash and eval",
    "",
    "usage: /auto-approve [on|off|status|display <off|marker|toast|both>|risk <medium|high>|fallback <ask|block>|escalation <judge|tiny|smol>|script <off|judge|tiny|small>]",
    "",
    "  (no argument)         toggle review and show current settings",
    "  on | off              enable / disable (persisted)",
    "  status                show current settings",
    "  display                show where auto-approval is shown",
    "  display <off|marker|toast|both>  where auto-approval is shown (persisted)",
    "  risk                   show the block risk level",
    "  risk <medium|high>    block risk level (persisted)",
    "  fallback <ask|block>  ask you or block when an operation is not cleared (persisted)",
    "  escalation            show the highest permitted review tier",
    "  escalation <judge|tiny|smol>  set the review ceiling (persisted)",
    "  script                show script entry mode",
    "  script <off|judge|tiny|small>  set script entry mode (persisted)",
  ].join("\n"),
  cmdDescription: "Auto-approve operations; configure display, risk, fallback, escalation <judge|tiny|smol>, script <off|judge|tiny|small>",
  statusEnabled: "auto-approve: ON (display {0}, blocks risk {1} and above, fallback {2}, judge {3}, escalation {4}, script entry {5})",
  statusJudgeNative: "native System One",
  statusJudgeChat: "@judge chat",
  statusDisabled: "auto-approve: OFF (bash/eval pass through natively)",
  switchEnabled: "auto-approve enabled.",
  switchDisabled: "auto-approve disabled.",
  switchDisplay: "display set to {0}.",
  switchDisplayProject: "display set to {0} for this session; the project override is unchanged.",
  switchDisplayUnsaved: "could not save display mode {0}.",
  switchRisk: "block risk set to {0}.",
  notifyApproved: "✅ Auto-approved — {0}{1}",
  notifyBlocked: "❌ Auto-approve blocked: {0}",
  notifyJudgeSilent: "⚠️ Judge produced no output (verdict from {0})",
  notifyNativeFailed: "⚠️ Native judge failed (verdict from {0})",
  markerApproved: "auto-approve: approved — {0}{1}",
  reasonFallback: "judge unavailable",
  reasonDeny: "judge declined",
  reasonHighRisk: "high risk",
  reasonMediumRisk: "medium risk",
  reasonNoVerdict: "no usable verdict",
  reasonJudgeSilent: "judge produced no output",
  reasonNativeFailed: "native judge failed",
  reasonTerminalReviewUnavailable: "final review unavailable",
  reasonReviewTimedOut: "review timed out",
  riskLow: "low risk",
  riskMedium: "medium risk",
  riskHigh: "high risk",
  blocked: "auto-approve: {0} — the command was not executed",
  deniedJudgeDeclined: "The judge model reviewed this command and declined it{0}. Nothing was executed. Do not retry the same command; use a safer alternative.",
  deniedJudgeRisk: "The judge model rated this command {0}{1}. Nothing was executed. Do not retry the same command; use a safer alternative.",
  deniedJudgeUnavailable: "The judge model could not be consulted ({0}), so this command was blocked by the fail-closed default. Nothing was executed; the command was not assessed as dangerous. Retry once the judge is available, or use a clearly safe command.",
  deniedNoVerdict: "The judge model responded but did not produce a usable risk verdict, so this command was blocked by the fail-closed default. Nothing was executed. Retry the assessment, or use a clearly safe command.",
  deniedJudgeSilent: "The judge model produced no output at all ({0}), so this command was blocked by the fail-closed default. Nothing was executed. This usually means the judge model or its provider cannot complete a chat response — for example, a native System One / typesafe judge model reached through the chat lane because this host does not expose OMP's native judgment modules. Update OMP so the native judge is used directly, or point the `judge` role in your OMP config (models.yml / config.yml) at a chat-lane entry (e.g. an openai-completions provider), then retry.",
  deniedScriptRisk: "Script review ({0}) flagged this command{1}. Nothing was executed. Do not retry the same command; use a safer alternative.",
  deniedScriptUnavailable: "Script review did not produce a usable risk verdict, so this command was blocked by the fail-closed default. Nothing was executed.",
  deniedScriptOverflow: "This command was blocked before script review: {0} Nothing was executed.",
  deniedUserDenied: "You declined this command in the review dialog. Nothing was executed. Do not re-run the same command without a new reason justifying it.",
  deniedDeepConfirmed: " Further review ({0}) also flagged it{1}.",
  headlessNote: " This session is headless (no user interface), so no confirmation dialog was shown.",
  analyzing: "👀 Reviewing command…",
  analyzingEval: "👀 Reviewing code…",
  cmdOnDescription: "enable auto-approve",
  cmdOffDescription: "disable auto-approve",
  cmdStatusDescription: "show current settings",
  cmdDisplayDescription: "set where approval markers appear (off|marker|toast|both)",
  cmdRiskDescription: "set the block risk level (medium|high)",
  cmdDisplayOffDescription: "no markers at all",
  cmdDisplayMarkerDescription: "status-row markers only",
  cmdDisplayToastDescription: "chat toast only",
  cmdDisplayBothDescription: "status-row markers and chat toast",
  cmdRiskMediumDescription: "block medium and high risk",
  cmdRiskHighDescription: "block high risk only",
  cmdFallbackDescription: "set the policy when an operation is not cleared (ask|block)",
  cmdFallbackAskDescription: "ask you to allow once or deny; blocks when there is no UI",
  cmdFallbackBlockDescription: "block operations that are not cleared (default)",
  fallbackStatus: "fallback policy: {0}",
  fallbackSwitched: "fallback policy set to {0}.",
  cmdEscalationDescription: "set the highest review tier (judge|tiny|smol)",
  cmdEscalationJudgeDescription: "judge only",
  cmdEscalationTinyDescription: "escalate up to tiny",
  cmdEscalationSmolDescription: "escalate up to smol",
  escalationStatus: "escalation ceiling: {0}",
  escalationSwitched: "escalation ceiling set to {0}.",
  cmdScriptDescription: "set script entry mode (off|judge|tiny|small); escalation caps it",
  cmdScriptOffDescription: "no script analysis; ordinary judge-first review",
  cmdScriptJudgeDescription: "judge-first for detected scripts",
  cmdScriptTinyDescription: "start detected scripts at tiny (default)",
  cmdScriptSmallDescription: "start detected scripts at small (@smol)",
  scriptStatus: "script entry mode: {0}",
  scriptSwitched: "script entry mode set to {0}.",
  displayStatus: "display mode: {0}",
  riskStatus: "block risk: {0}",
  confirmTitle: "⚠️ Review before execution",
  allowPrompt: "Allow execution?",
  confirmAllowChoice: "✅ Allow once",
  confirmDenyChoice: "❌ Deny",
  confirmReasonLabel: "Reason",
  confirmOverflowNotice: "Scanner limit exceeded. This command is too long or too complex to scan, and NO AI review took place.",
  confirmCwdLabel: "Working directory",
  confirmBaseLabel: "Session directory",
  confirmUnknownDirectory: "unknown",
  confirmLanguageLabel: "Language",
  confirmPtyLabel: "Interactive terminal (pty)",
  confirmAsyncLabel: "Run in background (async)",
  confirmResetLabel: "Reset session state (reset)",
  confirmTimeoutLabel: "Timeout",
  confirmSummaryLabel: "Reviewer's summary",
  confirmCommandLabel: "Command",
  confirmCodeLabel: "Code",
  confirmEscapeNote: "Shown escaped: \\\\ is one backslash, \\uXXXX is a hidden or reserved character",
  userDenied: "user denied",
  riskUser: "user",
  riskDeep: "deep review",
};

const ZH: Dictionary = {
  help: [
    "auto-approve — 使用裁判模型自动审批 bash 命令与 eval 代码",
    "",
    "用法: /auto-approve [on|off|status|display <off|marker|toast|both>|risk <medium|high>|fallback <ask|block>|escalation <judge|tiny|smol>|script <off|judge|tiny|small>]",
    "",
    "  (不带参数)           切换审查并显示当前配置",
    "  on | off             启用 / 停用(会持久化)",
    "  status               显示当前配置",
    "  display                显示自动审批的展示位置",
    "  display <off|marker|toast|both>  自动审批的展示位置(会持久化)",
    "  risk                   显示拦截的风险等级",
    "  risk <medium|high>   拦截的风险等级(会持久化)",
    "  fallback <ask|block> 操作未获放行时询问您或拦截(会持久化)",
    "  escalation           显示允许的最高复核层级",
    "  escalation <judge|tiny|smol>  设置复核上限(会持久化)",
    "  script                显示脚本入口模式",
    "  script <off|judge|tiny|small>  设置脚本入口模式(会持久化)",
  ].join("\n"),
  cmdDescription: "自动审批操作；配置 display、risk、fallback、escalation <judge|tiny|smol>、script <off|judge|tiny|small>",
  statusEnabled: "auto-approve: 已启用(展示 {0},拦截风险 {1} 及以上,fallback {2},裁判 {3},复核上限 {4},脚本入口 {5})",
  statusJudgeNative: "原生 System One",
  statusJudgeChat: "@judge 聊天",
  statusDisabled: "auto-approve: 已停用(bash/eval 原生通过)",
  switchEnabled: "已启用 auto-approve。",
  switchDisabled: "已停用 auto-approve。",
  switchDisplay: "展示方式已设为 {0}。",
  switchDisplayProject: "本次会话的展示方式已设为 {0}；项目配置未更改。",
  switchDisplayUnsaved: "无法保存展示方式 {0}。",
  switchRisk: "拦截风险等级已设为 {0}。",
  notifyApproved: "✅ 自动批准 — {0}{1}",
  notifyBlocked: "❌ auto-approve 已拦截: {0}",
  notifyJudgeSilent: "⚠️ 裁判未产生任何输出(判定来自 {0})",
  notifyNativeFailed: "⚠️ 原生裁判失败(判定来自 {0})",
  markerApproved: "auto-approve: 已批准 — {0}{1}",
  reasonFallback: "裁判不可用",
  reasonDeny: "裁判拒绝",
  reasonHighRisk: "高风险",
  reasonMediumRisk: "中风险",
  reasonNoVerdict: "无可用的风险判定",
  reasonJudgeSilent: "裁判未产生任何输出",
  reasonNativeFailed: "原生裁判失败",
  reasonTerminalReviewUnavailable: "最终复核不可用",
  reasonReviewTimedOut: "审查超时",
  riskLow: "低风险",
  riskMedium: "中风险",
  riskHigh: "高风险",
  blocked: "auto-approve: {0} — 该命令未执行",
  deniedJudgeDeclined: "裁判模型审查了该命令并拒绝了它{0}。未执行任何内容。不要重试相同命令;请改用更安全的替代方案。",
  deniedJudgeRisk: "裁判模型将该命令评为{0}{1}。未执行任何内容。不要重试相同命令;请改用更安全的替代方案。",
  deniedJudgeUnavailable: "无法咨询裁判模型({0}),因此按 fail-closed 默认策略拦截了该命令。未执行任何内容;该命令未被评估为危险。请在裁判可用后重试,或改用明显安全的命令。",
  deniedNoVerdict: "裁判模型有响应,但未给出可用的风险判定,因此按 fail-closed 默认策略拦截了该命令。未执行任何内容。请重试评估,或改用明显安全的命令。",
  deniedJudgeSilent: "裁判模型完全没有产生任何输出({0}),因此按 fail-closed 默认策略拦截了该命令。未执行任何内容。这通常意味着裁判模型或其提供商无法完成一次聊天响应——例如原生 System One / typesafe 裁判模型经由聊天通道调用,因为当前宿主未提供 OMP 的原生判定模块。请更新 OMP 以直接使用原生裁判,或将 OMP 配置(models.yml / config.yml)中的 `judge` 角色指向聊天通道条目(如 openai-completions 提供商),然后重试。",
  deniedScriptRisk: "脚本复核({0})判定该命令有风险{1}。未执行任何内容。不要重试相同命令;请改用更安全的替代方案。",
  deniedScriptUnavailable: "脚本复核未产生可用的风险判定,因此按 fail-closed 默认策略拦截了该命令。未执行任何内容。",
  deniedScriptOverflow: "此命令在脚本复核前被拦截: {0} 未执行任何内容。",
  deniedUserDenied: "您在确认对话框中拒绝了该命令。未执行任何内容。除非有新的依据,不要重新运行相同命令。",
  deniedDeepConfirmed: "进一步复核({0})同样判定其有风险{1}。",
  headlessNote: "此会话为无界面(headless)会话,未弹出确认对话框。",
  analyzing: "👀 正在审查命令…",
  analyzingEval: "👀 正在审查代码…",
  cmdOnDescription: "启用 auto-approve",
  cmdOffDescription: "停用 auto-approve",
  cmdStatusDescription: "显示当前配置",
  cmdDisplayDescription: "设置展示位置 (off|marker|toast|both)",
  cmdRiskDescription: "设置拦截的风险等级 (medium|high)",
  cmdDisplayOffDescription: "不展示任何标记",
  cmdDisplayMarkerDescription: "仅状态栏标记",
  cmdDisplayToastDescription: "仅聊天提示",
  cmdDisplayBothDescription: "状态栏标记与聊天提示",
  cmdRiskMediumDescription: "拦截中、高风险",
  cmdRiskHighDescription: "仅拦截高风险",
  cmdFallbackDescription: "设置操作未获放行时的策略 (ask|block)",
  cmdFallbackAskDescription: "询问您仅允许这一次还是拒绝;无界面时直接拦截",
  cmdFallbackBlockDescription: "拦截未获放行的操作(默认)",
  fallbackStatus: "回退策略: {0}",
  fallbackSwitched: "回退策略已设为 {0}。",
  cmdEscalationDescription: "设置最高复核层级 (judge|tiny|smol)",
  cmdEscalationJudgeDescription: "仅使用 judge",
  cmdEscalationTinyDescription: "最多升级至 tiny",
  cmdEscalationSmolDescription: "最多升级至 smol",
  escalationStatus: "复核上限: {0}",
  escalationSwitched: "复核上限已设为 {0}。",
  cmdScriptDescription: "设置脚本入口模式 (off|judge|tiny|small);受 escalation 上限约束",
  cmdScriptOffDescription: "不进行脚本分析,使用普通的裁判优先审查",
  cmdScriptJudgeDescription: "检测到的脚本使用裁判优先流程",
  cmdScriptTinyDescription: "检测到的脚本从 tiny 开始(默认)",
  cmdScriptSmallDescription: "检测到的脚本从 small 开始(@smol)",
  scriptStatus: "脚本入口模式: {0}",
  scriptSwitched: "脚本入口模式已设为 {0}。",
  displayStatus: "展示方式: {0}",
  riskStatus: "拦截风险等级: {0}",
  confirmTitle: "⚠️ 执行前审查",
  allowPrompt: "是否允许执行？",
  confirmAllowChoice: "✅ 仅允许这一次",
  confirmDenyChoice: "❌ 拒绝",
  confirmReasonLabel: "原因",
  confirmOverflowNotice: "已超出扫描器限制。该命令过长或过于复杂,无法完成扫描,且未进行任何 AI 审查。",
  confirmCwdLabel: "工作目录",
  confirmBaseLabel: "会话目录",
  confirmUnknownDirectory: "未知",
  confirmLanguageLabel: "语言",
  confirmPtyLabel: "交互式终端 (pty)",
  confirmAsyncLabel: "后台运行 (async)",
  confirmResetLabel: "重置会话状态 (reset)",
  confirmTimeoutLabel: "超时",
  confirmSummaryLabel: "复核摘要",
  confirmCommandLabel: "命令",
  confirmCodeLabel: "代码",
  confirmEscapeNote: "以转义形式显示: \\\\ 表示一个反斜杠,\\uXXXX 表示隐藏字符或保留字符",
  userDenied: "用户拒绝",
  riskUser: "用户",
  riskDeep: "深度审查",
};

const DICTIONARIES: Record<I18nLang, Dictionary> = { en: EN, zh: ZH };

export class I18n {
  readonly lang: I18nLang;
  private readonly dict: Dictionary;

  constructor(lang: I18nLang) {
    this.lang = lang;
    this.dict = DICTIONARIES[lang];
  }

  /** All keys in this locale (used by the parity test). */
  keys(): string[] {
    return Object.keys(this.dict);
  }

  /** Format a localized string, substituting {0}, {1}, … with the args.
   *  Missing args leave the placeholder in place; unknown keys pass
   *  through untouched. */
  format(key: string, ...args: string[]): string {
    const template = key in this.dict ? this.dict[key as keyof Dictionary] : key;
    return template.replace(/\{(\d+)\}/g, (match, n) => {
      const value = args[Number(n)];
      return value === undefined ? match : value;
    });
  }
}

/** Detect the UI locale from LC_ALL / LANG (zh* → zh, everything else → en). */
export function detectLang(): I18nLang {
  const env = process.env.LC_ALL || process.env.LANG || "";
  return env.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function createI18n(lang?: I18nLang): I18n {
  return new I18n(lang ?? detectLang());
}