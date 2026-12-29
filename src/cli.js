#!/usr/bin/env node
/**
 * Non-interactive CLI for TP-Link TL-7DR7270 local management.
 * Reuses RouterClient / MockStore; never prints router passwords.
 */
import fs from "node:fs";
import path from "node:path";
import { loadConfig, passwordSafeSummary, ROOT } from "./config.js";
import { MockStore } from "./mock-store.js";
import { RouterClient, WEEK_KEYS, normalizeMac } from "./router-client.js";

const CLI = "node src/cli.js";
const MOCK_STATE_PATH = path.join(ROOT, ".mock-cli-state.json");
const APP_MODES = new Set(["unlimited", "limit", "forbid"]);
const BOOL_FLAGS = new Set([
  "help",
  "json",
  "mock",
  "yes",
  "dry-run",
  "unlimited",
  "stdin",
]);

function parseArgv(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (tok === "-h") {
      flags.help = true;
      continue;
    }
    if (!tok.startsWith("--")) {
      positional.push(tok);
      continue;
    }
    const body = tok.slice(2);
    const eq = body.indexOf("=");
    let key;
    let value;
    if (eq >= 0) {
      key = body.slice(0, eq);
      value = body.slice(eq + 1);
    } else {
      key = body;
      const next = argv[i + 1];
      if (BOOL_FLAGS.has(key)) {
        value = true;
      } else if (next !== undefined && !next.startsWith("-")) {
        value = next;
        i += 1;
      } else {
        value = true;
      }
    }
    flags[key] = value;
  }
  return { flags, positional };
}

function flagStr(flags, key) {
  const v = flags[key];
  if (v === undefined || v === true) return "";
  return String(v).trim();
}

function hasFlag(flags, key) {
  return Object.prototype.hasOwnProperty.call(flags, key);
}

class CliError extends Error {
  constructor(message, example, exitCode = 1) {
    super(message);
    this.example = example;
    this.exitCode = exitCode;
  }
}

function fail(message, example) {
  throw new CliError(message, example);
}

function printHelp(text) {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

function helpRoot() {
  return `TP-Link TL-7DR7270 本地管理 CLI（无交互，适合编码代理）

用法:
  ${CLI} <resource> [verb] [flags]
  npm run cli -- <resource> [verb] [flags]

资源（用各资源的 --help 查看子命令，不会一次倒出全部手册）:
  status       当前模式与连通性
  device       设备列表 / 单台详情
  usage        今日用量
  policy       策略查询、时长与应用控制
  time-rule    允许上网时段

全局 flags:
  --help       显示帮助
  --json       机器可读 JSON
  --mock       强制 mock（无 config.json 时也会自动 mock）
  --yes        真正执行写操作（写操作默认不执行）
  --dry-run    预览写操作，不写入

密码只从本地 config.json 读取，任何输出都不会包含密码。
云端请始终加 --mock（或不要创建 config.json）。

Examples:
  ${CLI} --help
  ${CLI} status --mock
  ${CLI} device --help
  ${CLI} device list --mock --json
  ${CLI} policy duration --help
`;
}

function helpStatus() {
  return `status — 查看运行模式与后端连通性

Usage:
  ${CLI} status [--mock] [--json]

不会输出密码。live 模式会尝试 ping 路由器；云端请加 --mock。

Examples:
  ${CLI} status --mock
  ${CLI} status --mock --json
`;
}

function helpDevice() {
  return `device — 下挂设备

Usage:
  ${CLI} device list [--mock] [--json]
  ${CLI} device get --mac <MAC> [--mock] [--json]

Examples:
  ${CLI} device list --mock
  ${CLI} device get --mac AA-BB-CC-11-22-33 --mock --json
  ${CLI} device list --help
`;
}

function helpDeviceList() {
  return `device list — 列出下挂设备

Usage:
  ${CLI} device list [--mock] [--json]

成功输出含每台设备的 mac。

Examples:
  ${CLI} device list --mock
  ${CLI} device list --mock --json
`;
}

function helpDeviceGet() {
  return `device get — 按 MAC 查看一台设备

Usage:
  ${CLI} device get --mac <MAC> [--mock] [--json]

必填: --mac

Examples:
  ${CLI} device get --mac AA-BB-CC-11-22-33 --mock
  ${CLI} device get --mac AA-BB-CC-11-22-33 --mock --json
`;
}

function helpUsage() {
  return `usage — 今日在线时长

Usage:
  ${CLI} usage get --mac <MAC> [--mock] [--json]

必填: --mac
成功输出含 mac 与 online_minutes。

Examples:
  ${CLI} usage get --mac AA-BB-CC-11-22-33 --mock
  ${CLI} usage get --mac AA-BB-CC-11-22-33 --mock --json
`;
}

function helpUsageGet() {
  return helpUsage();
}

function helpPolicy() {
  return `policy — 设备上网策略

Usage:
  ${CLI} policy get --mac <MAC> [--mock] [--json]
  ${CLI} policy duration set --mac <MAC> (--minutes <N> | --unlimited) [--yes|--dry-run]
  ${CLI} policy apps set --mac <MAC> [game/video flags] [--yes|--dry-run]

写操作默认不执行，需要 --yes；可用 --dry-run 预览。

Examples:
  ${CLI} policy get --mac AA-BB-CC-11-22-33 --mock
  ${CLI} policy duration --help
  ${CLI} policy apps --help
`;
}

function helpPolicyGet() {
  return `policy get — 查看设备时长、应用控制与时段

Usage:
  ${CLI} policy get --mac <MAC> [--mock] [--json]

必填: --mac
成功输出含 mac、daily_minutes、规则相关 key。

Examples:
  ${CLI} policy get --mac AA-BB-CC-11-22-33 --mock
  ${CLI} policy get --mac AA-BB-CC-11-22-33 --mock --json
`;
}

function helpPolicyDuration() {
  return `policy duration — 每日允许上网时长

Usage:
  ${CLI} policy duration set --mac <MAC> (--minutes <N> | --unlimited) [--yes|--dry-run] [--json] [--mock]

写操作默认不执行。先 --dry-run，确认后再加 --yes。
已是目标状态时输出 already done，不重复写入。

Examples:
  ${CLI} policy duration set --mac AA-BB-CC-11-22-33 --minutes 90 --mock --dry-run
  ${CLI} policy duration set --mac AA-BB-CC-11-22-33 --minutes 90 --mock --yes
  ${CLI} policy duration set --mac AA-BB-CC-11-22-33 --unlimited --mock --yes
`;
}

function helpPolicyDurationSet() {
  return helpPolicyDuration();
}

function helpPolicyApps() {
  return `policy apps — 游戏 / 视频直播控制

Usage:
  ${CLI} policy apps set --mac <MAC> \\
    [--game-mode unlimited|limit|forbid] [--game-minutes <N>] \\
    [--video-mode unlimited|limit|forbid] [--video-minutes <N>] \\
    [--yes|--dry-run] [--json] [--mock] [--stdin]

至少提供 game 或 video 一侧。mode=limit 时必须给对应分钟数。
可用 --stdin 传入 JSON（字段与网页 API 相同：mac/game/video）。

Examples:
  ${CLI} policy apps set --mac AA-BB-CC-11-22-33 --game-mode limit --game-minutes 45 --mock --dry-run
  ${CLI} policy apps set --mac AA-BB-CC-11-22-33 --video-mode forbid --mock --yes
`;
}

function helpPolicyAppsSet() {
  return helpPolicyApps();
}

function helpTimeRule() {
  return `time-rule — 允许上网时段

Usage:
  ${CLI} time-rule list [--mac <MAC>] [--mock] [--json]
  ${CLI} time-rule create --mac <MAC> --name <NAME> --start <HH:MM> --end <HH:MM> --days <list> [--yes|--dry-run]
  ${CLI} time-rule update --key <KEY> [fields...] [--yes|--dry-run]
  ${CLI} time-rule delete --key <KEY> [--yes|--dry-run]

--days 为逗号分隔的 mon,tue,wed,thu,fri,sat,sun。
写操作默认不执行。成功结果含规则 key 与 mac。

Examples:
  ${CLI} time-rule list --mock
  ${CLI} time-rule list --mac AA-BB-CC-11-22-33 --mock --json
  ${CLI} time-rule create --help
`;
}

function helpTimeRuleList() {
  return `time-rule list — 列出时段规则

Usage:
  ${CLI} time-rule list [--mac <MAC>] [--mock] [--json]

成功输出含每条规则的 key 与 mac。

Examples:
  ${CLI} time-rule list --mock
  ${CLI} time-rule list --mac AA-BB-CC-11-22-33 --mock --json
`;
}

function helpTimeRuleCreate() {
  return `time-rule create — 新增允许上网时段

Usage:
  ${CLI} time-rule create --mac <MAC> --name <NAME> --start <HH:MM> --end <HH:MM> --days <list> [--yes|--dry-run] [--json] [--mock] [--stdin]

必填: --mac --name --start --end --days
若已有相同 mac/名称/时段/星期的规则，输出 already done 并返回已有 key。

Examples:
  ${CLI} time-rule create --mac AA-BB-CC-11-22-33 --name 工作日晚上 --start 21:00 --end 07:00 --days mon,tue,wed,thu,fri --mock --dry-run
  ${CLI} time-rule create --mac 11-22-33-44-55-66 --name 书房夜间 --start 22:00 --end 07:00 --days mon,tue,wed,thu,fri --mock --yes
`;
}

function helpTimeRuleUpdate() {
  return `time-rule update — 修改已有时段

Usage:
  ${CLI} time-rule update --key <KEY> [--name <NAME>] [--mac <MAC>] [--start <HH:MM>] [--end <HH:MM>] [--days <list>] [--yes|--dry-run] [--json] [--mock]

必填: --key，且至少再给一个要改的字段。
目标字段已是当前值时输出 already done。

Examples:
  ${CLI} time-rule update --key limit_phone_1 --end 06:30 --mock --dry-run
  ${CLI} time-rule update --key limit_phone_1 --end 06:30 --mock --yes
`;
}

function helpTimeRuleDelete() {
  return `time-rule delete — 删除时段规则

Usage:
  ${CLI} time-rule delete --key <KEY> [--yes|--dry-run] [--json] [--mock]

必填: --key
规则已不存在时输出 already done。

Examples:
  ${CLI} time-rule delete --key limit_pad_1 --mock --dry-run
  ${CLI} time-rule delete --key limit_pad_1 --mock --yes
`;
}

const HELP = {
  "": helpRoot,
  status: helpStatus,
  device: helpDevice,
  "device list": helpDeviceList,
  "device get": helpDeviceGet,
  usage: helpUsage,
  "usage get": helpUsageGet,
  policy: helpPolicy,
  "policy get": helpPolicyGet,
  "policy duration": helpPolicyDuration,
  "policy duration set": helpPolicyDurationSet,
  "policy apps": helpPolicyApps,
  "policy apps set": helpPolicyAppsSet,
  "time-rule": helpTimeRule,
  "time-rule list": helpTimeRuleList,
  "time-rule create": helpTimeRuleCreate,
  "time-rule update": helpTimeRuleUpdate,
  "time-rule delete": helpTimeRuleDelete,
};

function resolveCommand(positional) {
  if (positional.length === 0) return { key: "", helpOnly: true };
  const [a, b, c] = positional;
  if (a === "status") return { key: "status", rest: positional.slice(1) };
  if (a === "device" && !b) return { key: "device", helpOnly: true };
  if (a === "device" && (b === "list" || b === "get")) {
    return { key: `device ${b}`, rest: positional.slice(2) };
  }
  if (a === "usage" && !b) return { key: "usage", helpOnly: true };
  if (a === "usage" && b === "get") return { key: "usage get", rest: positional.slice(2) };
  if (a === "policy" && !b) return { key: "policy", helpOnly: true };
  if (a === "policy" && b === "get") return { key: "policy get", rest: positional.slice(2) };
  if (a === "policy" && b === "duration" && !c) {
    return { key: "policy duration", helpOnly: true };
  }
  if (a === "policy" && b === "duration" && c === "set") {
    return { key: "policy duration set", rest: positional.slice(3) };
  }
  if (a === "policy" && b === "apps" && !c) return { key: "policy apps", helpOnly: true };
  if (a === "policy" && b === "apps" && c === "set") {
    return { key: "policy apps set", rest: positional.slice(3) };
  }
  if (a === "time-rule" && !b) return { key: "time-rule", helpOnly: true };
  if (a === "time-rule" && ["list", "create", "update", "delete"].includes(b)) {
    return { key: `time-rule ${b}`, rest: positional.slice(2) };
  }
  return { key: positional.join(" "), unknown: true };
}

function exampleFor(commandKey) {
  const examples = {
    status: `${CLI} status --mock`,
    "device list": `${CLI} device list --mock`,
    "device get": `${CLI} device get --mac AA-BB-CC-11-22-33 --mock`,
    "usage get": `${CLI} usage get --mac AA-BB-CC-11-22-33 --mock`,
    "policy get": `${CLI} policy get --mac AA-BB-CC-11-22-33 --mock`,
    "policy duration set": `${CLI} policy duration set --mac AA-BB-CC-11-22-33 --minutes 90 --mock --yes`,
    "policy apps set": `${CLI} policy apps set --mac AA-BB-CC-11-22-33 --game-mode limit --game-minutes 45 --mock --yes`,
    "time-rule list": `${CLI} time-rule list --mock`,
    "time-rule create": `${CLI} time-rule create --mac AA-BB-CC-11-22-33 --name 夜间 --start 22:00 --end 07:00 --days mon,tue,wed,thu,fri --mock --yes`,
    "time-rule update": `${CLI} time-rule update --key limit_phone_1 --end 06:30 --mock --yes`,
    "time-rule delete": `${CLI} time-rule delete --key limit_pad_1 --mock --yes`,
  };
  return examples[commandKey] || `${CLI} --help`;
}

function requireMac(flags, commandKey) {
  const mac = normalizeMac(flagStr(flags, "mac"));
  if (!mac) {
    fail("缺少必填参数 --mac", exampleFor(commandKey));
  }
  return mac;
}

function parseMinutes(raw, label, example) {
  if (raw === "" || raw === true) fail(`缺少 ${label}`, example);
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 24 * 60) {
    fail(`${label} 必须是 0–1440 的分钟数`, example);
  }
  return Math.round(n);
}

function parseClock(raw, label, example) {
  const s = String(raw || "").trim();
  if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(s)) {
    fail(`${label} 必须是 HH:MM`, example);
  }
  const [h, m] = s.split(":");
  return `${h.padStart(2, "0")}:${m}`;
}

function parseDays(raw, example) {
  const parts = String(raw || "")
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!parts.length) fail("缺少 --days（例如 mon,tue,wed,thu,fri）", example);
  const days = {};
  for (const k of WEEK_KEYS) days[k] = false;
  for (const p of parts) {
    if (!WEEK_KEYS.includes(p)) {
      fail(`未知星期 "${p}"，可用: ${WEEK_KEYS.join(",")}`, example);
    }
    days[p] = true;
  }
  return days;
}

function daysEqual(a = {}, b = {}) {
  return WEEK_KEYS.every((k) => Boolean(a[k]) === Boolean(b[k]));
}

function formatDays(days = {}) {
  return WEEK_KEYS.filter((k) => days[k]).join(",") || "(none)";
}

function loadMockState(store) {
  if (!fs.existsSync(MOCK_STATE_PATH)) return;
  try {
    const data = JSON.parse(fs.readFileSync(MOCK_STATE_PATH, "utf8"));
    if (Array.isArray(data.devices)) store.devices = data.devices;
    if (Array.isArray(data.rules)) store.rules = data.rules;
    if (data.duration && typeof data.duration === "object") store.duration = data.duration;
    if (data.apps && typeof data.apps === "object") store.apps = data.apps;
  } catch (err) {
    fail(`无法读取 mock 状态文件：${err.message}`, `${CLI} status --mock`);
  }
}

function saveMockState(store) {
  const payload = {
    devices: store.devices,
    rules: store.rules,
    duration: store.duration,
    apps: store.apps,
  };
  fs.writeFileSync(MOCK_STATE_PATH, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

async function readStdinJson() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    fail("stdin JSON 解析失败", `${CLI} policy apps set --stdin --mac AA-BB-CC-11-22-33 --game-mode forbid --mock --yes`);
  }
}

function mergeStdinFlags(flags, stdin) {
  if (!stdin || typeof stdin !== "object") return flags;
  const out = { ...flags };
  const assign = (flag, value) => {
    if (value === undefined || value === null || value === "") return;
    if (!hasFlag(out, flag)) out[flag] = value;
  };
  assign("mac", stdin.mac);
  assign("key", stdin.key);
  assign("name", stdin.name);
  assign("start", stdin.start_time || stdin.start);
  assign("end", stdin.end_time || stdin.end);
  if (stdin.days && !hasFlag(out, "days")) {
    if (typeof stdin.days === "string") out.days = stdin.days;
    else out.days = WEEK_KEYS.filter((k) => stdin.days[k]).join(",");
  }
  if (stdin.unlimited === true && !hasFlag(out, "unlimited")) out.unlimited = true;
  if (stdin.daily_minutes != null && !hasFlag(out, "minutes")) out.minutes = stdin.daily_minutes;
  if (stdin.minutes != null && !hasFlag(out, "minutes")) out.minutes = stdin.minutes;
  const game = stdin.game || {};
  const video = stdin.video || {};
  assign("game-mode", stdin.game_mode || game.mode);
  assign("game-minutes", stdin.game_minutes ?? game.daily_minutes);
  assign("video-mode", stdin.video_mode || video.mode);
  assign("video-minutes", stdin.video_minutes ?? video.daily_minutes);
  return out;
}

function emit(jsonMode, humanLines, payload) {
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }
  process.stdout.write(`${humanLines.join("\n")}\n`);
}

function emitError(jsonMode, err) {
  const example = err.example || `${CLI} --help`;
  if (jsonMode) {
    process.stderr.write(
      `${JSON.stringify({ ok: false, error: err.message, example }, null, 2)}\n`
    );
  } else {
    process.stderr.write(`Error: ${err.message}\n`);
    process.stderr.write(`  ${example}\n`);
  }
}

function durationTarget(flags, commandKey) {
  const example = exampleFor(commandKey);
  const unlimited = flags.unlimited === true || flags.unlimited === "true";
  const hasMinutes = hasFlag(flags, "minutes");
  if (unlimited && hasMinutes) {
    fail("--unlimited 与 --minutes 不能同时使用", example);
  }
  if (!unlimited && !hasMinutes) {
    fail("缺少 --minutes <N> 或 --unlimited", example);
  }
  if (unlimited) return { unlimited: true, daily_minutes: null, mode: "unlimited" };
  return {
    unlimited: false,
    daily_minutes: parseMinutes(flagStr(flags, "minutes"), "--minutes", example),
    mode: "limit",
  };
}

function durationMatches(current, target) {
  if (Boolean(current?.unlimited) !== Boolean(target.unlimited)) return false;
  if (target.unlimited) return true;
  return Number(current?.daily_minutes) === Number(target.daily_minutes);
}

function parseAppSide(flags, side, example) {
  const modeKey = `${side}-mode`;
  const minsKey = `${side}-minutes`;
  if (!hasFlag(flags, modeKey) && !hasFlag(flags, minsKey)) return null;
  const mode = flagStr(flags, modeKey);
  if (!mode) fail(`提供了 --${minsKey} 但缺少 --${modeKey}`, example);
  if (!APP_MODES.has(mode)) {
    fail(`--${modeKey} 必须是 unlimited、limit 或 forbid`, example);
  }
  if (mode === "limit") {
    return {
      mode,
      daily_minutes: parseMinutes(flagStr(flags, minsKey), `--${minsKey}`, example),
    };
  }
  return { mode, daily_minutes: null };
}

function appMatches(current, target) {
  if (!target) return true;
  if ((current?.mode || "unlimited") !== target.mode) return false;
  if (target.mode === "limit") {
    return Number(current?.daily_minutes) === Number(target.daily_minutes);
  }
  return true;
}

function requireWriteIntent(flags, commandKey) {
  const dryRun = flags["dry-run"] === true;
  const yes = flags.yes === true;
  if (dryRun && yes) {
    fail("--dry-run 与 --yes 不能同时使用", `${exampleFor(commandKey).replace(" --yes", " --dry-run")}`);
  }
  if (!dryRun && !yes) {
    fail(
      "写操作默认不执行。先用 --dry-run 预览，确认后加 --yes 才会真正写入",
      `${exampleFor(commandKey).replace(" --yes", " --dry-run")}`
    );
  }
  return { dryRun, yes };
}

async function getBackend(flags) {
  const argv = flags.mock ? ["--mock"] : [];
  const cfg = loadConfig(argv);
  if (cfg.mock) {
    const store = new MockStore();
    loadMockState(store);
    return { cfg, backend: store, mock: true };
  }
  return { cfg, backend: new RouterClient(cfg), mock: false };
}

async function findDevice(backend, mac) {
  const devices = await backend.listDevices();
  return devices.find((d) => d.mac === mac) || null;
}

async function getUsage(backend, mac) {
  if (typeof backend.getTodayUsage === "function") {
    try {
      return await backend.getTodayUsage(mac);
    } catch (err) {
      const policy = await backend.getDevicePolicy(mac);
      return policy.usage || { available: false, online_minutes: 0, apps: [], error: err.message };
    }
  }
  const policy = await backend.getDevicePolicy(mac);
  return policy.usage || { available: false, online_minutes: 0, apps: [] };
}

function persistIfNeeded(ctx) {
  if (ctx.mock && ctx.wrote) saveMockState(ctx.backend);
}

async function cmdStatus(ctx) {
  const summary = passwordSafeSummary(ctx.cfg);
  let ping = { ok: false, device_count: 0 };
  try {
    ping = await ctx.backend.ping();
  } catch (err) {
    ping = { ok: false, error: err.message || String(err), device_count: 0 };
  }
  const payload = {
    ok: Boolean(ping.ok),
    product: "TL-7DR7270",
    mode: ctx.cfg.mock ? "mock" : "live",
    router_host: summary.router_host,
    config_exists: summary.config_exists,
    has_real_password: summary.has_real_password,
    device_count: ping.device_count ?? 0,
  };
  if (ping.error) payload.error = ping.error;
  const lines = [
    `mode: ${payload.mode}`,
    `product: ${payload.product}`,
    `router_host: ${payload.router_host}`,
    `config_exists: ${payload.config_exists}`,
    `has_real_password: ${payload.has_real_password}`,
    `device_count: ${payload.device_count}`,
  ];
  if (payload.error) lines.push(`error: ${payload.error}`);
  emit(ctx.json, lines, payload);
  if (!payload.ok) process.exitCode = 1;
}

async function cmdDeviceList(ctx) {
  const devices = await ctx.backend.listDevices();
  const payload = {
    ok: true,
    count: devices.length,
    macs: devices.map((d) => d.mac),
    devices,
  };
  const lines = [`count: ${devices.length}`];
  for (const d of devices) {
    lines.push(
      `mac: ${d.mac}  name: ${d.name}  ip: ${d.ip || "-"}  online: ${d.online}  type: ${d.type_label || d.type || "-"}`
    );
  }
  emit(ctx.json, lines, payload);
}

async function cmdDeviceGet(ctx) {
  const mac = requireMac(ctx.flags, "device get");
  const device = await findDevice(ctx.backend, mac);
  if (!device) fail(`未找到设备 ${mac}`, exampleFor("device get"));
  const payload = { ok: true, mac: device.mac, device };
  const lines = [
    `mac: ${device.mac}`,
    `name: ${device.name}`,
    `ip: ${device.ip || "-"}`,
    `online: ${device.online}`,
    `type: ${device.type_label || device.type || "-"}`,
    `hostname: ${device.hostname || "-"}`,
  ];
  emit(ctx.json, lines, payload);
}

async function cmdUsageGet(ctx) {
  const mac = requireMac(ctx.flags, "usage get");
  const usage = await getUsage(ctx.backend, mac);
  const payload = {
    ok: true,
    mac,
    online_minutes: usage.online_minutes ?? 0,
    usage,
  };
  const lines = [
    `mac: ${mac}`,
    `online_minutes: ${payload.online_minutes}`,
    `available: ${Boolean(usage.available)}`,
  ];
  for (const app of usage.apps || []) {
    lines.push(`app: ${app.name || app.id}  minutes: ${app.minutes}`);
  }
  emit(ctx.json, lines, payload);
}

async function cmdPolicyGet(ctx) {
  const mac = requireMac(ctx.flags, "policy get");
  const policy = await ctx.backend.getDevicePolicy(mac);
  const duration = policy.online_duration || {};
  const payload = {
    ok: true,
    mac,
    daily_minutes: duration.unlimited ? null : duration.daily_minutes,
    unlimited: Boolean(duration.unlimited),
    rule_key: policy.rule_key || null,
    policy,
  };
  const lines = [
    `mac: ${mac}`,
    `name: ${policy.device?.name || mac}`,
    `duration_mode: ${duration.unlimited ? "unlimited" : "limit"}`,
    `daily_minutes: ${duration.unlimited ? "unlimited" : duration.daily_minutes}`,
    `game: ${policy.apps?.game?.mode}${policy.apps?.game?.mode === "limit" ? ` ${policy.apps.game.daily_minutes}` : ""}`,
    `video: ${policy.apps?.video?.mode}${policy.apps?.video?.mode === "limit" ? ` ${policy.apps.video.daily_minutes}` : ""}`,
    `rule_key: ${policy.rule_key || "-"}`,
    `time_windows: ${(policy.time_windows || []).length}`,
  ];
  for (const r of policy.time_windows || []) {
    lines.push(`time_rule_key: ${r.key}  name: ${r.name}  ${r.start_time}-${r.end_time}`);
  }
  emit(ctx.json, lines, payload);
}

async function cmdDurationSet(ctx) {
  const mac = requireMac(ctx.flags, "policy duration set");
  const target = durationTarget(ctx.flags, "policy duration set");
  const { dryRun } = requireWriteIntent(ctx.flags, "policy duration set");
  const policy = await ctx.backend.getDevicePolicy(mac);
  const current = policy.online_duration || { unlimited: true, daily_minutes: null };
  const already = durationMatches(current, target);
  const payload = {
    ok: true,
    action: "policy.duration.set",
    mac,
    dry_run: dryRun,
    already_done: already,
    changed: false,
    daily_minutes: target.unlimited ? null : target.daily_minutes,
    unlimited: target.unlimited,
    previous: {
      unlimited: Boolean(current.unlimited),
      daily_minutes: current.unlimited ? null : current.daily_minutes,
    },
  };
  if (already) {
    emit(
      ctx.json,
      [
        "already done",
        `mac: ${mac}`,
        `daily_minutes: ${target.unlimited ? "unlimited" : target.daily_minutes}`,
      ],
      payload
    );
    return;
  }
  if (dryRun) {
    emit(
      ctx.json,
      [
        "dry-run",
        `mac: ${mac}`,
        `daily_minutes: ${current.unlimited ? "unlimited" : current.daily_minutes} -> ${target.unlimited ? "unlimited" : target.daily_minutes}`,
      ],
      payload
    );
    return;
  }
  await ctx.backend.setOnlineDuration(mac, {
    unlimited: target.unlimited,
    daily_minutes: target.daily_minutes,
    confirm: true,
  });
  ctx.wrote = true;
  payload.changed = true;
  emit(
    ctx.json,
    [
      "updated",
      `mac: ${mac}`,
      `daily_minutes: ${target.unlimited ? "unlimited" : target.daily_minutes}`,
    ],
    payload
  );
}

async function cmdAppsSet(ctx) {
  const example = exampleFor("policy apps set");
  const mac = requireMac(ctx.flags, "policy apps set");
  const game = parseAppSide(ctx.flags, "game", example);
  const video = parseAppSide(ctx.flags, "video", example);
  if (!game && !video) {
    fail("至少提供 --game-mode 或 --video-mode", example);
  }
  const { dryRun } = requireWriteIntent(ctx.flags, "policy apps set");
  const policy = await ctx.backend.getDevicePolicy(mac);
  const currentGame = policy.apps?.game;
  const currentVideo = policy.apps?.video;
  const already = appMatches(currentGame, game) && appMatches(currentVideo, video);
  const payload = {
    ok: true,
    action: "policy.apps.set",
    mac,
    dry_run: dryRun,
    already_done: already,
    changed: false,
    game: game || { mode: currentGame?.mode, daily_minutes: currentGame?.daily_minutes },
    video: video || { mode: currentVideo?.mode, daily_minutes: currentVideo?.daily_minutes },
    game_key: currentGame?.key || null,
    video_key: currentVideo?.key || null,
  };
  const describe = (label, spec, cur) => {
    if (!spec) return `${label}: unchanged (${cur?.mode})`;
    const from =
      cur?.mode === "limit" ? `${cur.mode} ${cur.daily_minutes}` : cur?.mode || "unlimited";
    const to = spec.mode === "limit" ? `${spec.mode} ${spec.daily_minutes}` : spec.mode;
    return `${label}: ${from} -> ${to}`;
  };
  if (already) {
    emit(ctx.json, ["already done", `mac: ${mac}`], payload);
    return;
  }
  if (dryRun) {
    emit(
      ctx.json,
      ["dry-run", `mac: ${mac}`, describe("game", game, currentGame), describe("video", video, currentVideo)],
      payload
    );
    return;
  }
  await ctx.backend.setAppControl(mac, { game, video, confirm: true });
  ctx.wrote = true;
  const after = await ctx.backend.getDevicePolicy(mac);
  payload.changed = true;
  payload.game_key = after.apps?.game?.key || null;
  payload.video_key = after.apps?.video?.key || null;
  emit(
    ctx.json,
    [
      "updated",
      `mac: ${mac}`,
      `game: ${after.apps?.game?.mode}${after.apps?.game?.mode === "limit" ? ` ${after.apps.game.daily_minutes}` : ""}`,
      `video: ${after.apps?.video?.mode}${after.apps?.video?.mode === "limit" ? ` ${after.apps.video.daily_minutes}` : ""}`,
      `game_key: ${payload.game_key || "-"}`,
      `video_key: ${payload.video_key || "-"}`,
    ],
    payload
  );
}

async function cmdTimeRuleList(ctx) {
  const macRaw = flagStr(ctx.flags, "mac");
  const mac = macRaw ? normalizeMac(macRaw) : "";
  const rules = await ctx.backend.listTimeRules(mac || undefined);
  const payload = {
    ok: true,
    count: rules.length,
    keys: rules.map((r) => r.key),
    macs: [...new Set(rules.map((r) => r.mac))],
    rules,
  };
  const lines = [`count: ${rules.length}`];
  for (const r of rules) {
    lines.push(
      `key: ${r.key}  mac: ${r.mac}  name: ${r.name}  ${r.start_time}-${r.end_time}  days: ${formatDays(r.days)}  enable: ${r.enable !== false}`
    );
  }
  emit(ctx.json, lines, payload);
}

function sameRule(rule, spec) {
  return (
    rule.mac === spec.mac &&
    rule.name === spec.name &&
    rule.start_time === spec.start_time &&
    rule.end_time === spec.end_time &&
    daysEqual(rule.days, spec.days)
  );
}

async function cmdTimeRuleCreate(ctx) {
  const example = exampleFor("time-rule create");
  const mac = requireMac(ctx.flags, "time-rule create");
  const name = flagStr(ctx.flags, "name");
  const start = flagStr(ctx.flags, "start");
  const end = flagStr(ctx.flags, "end");
  const daysRaw = flagStr(ctx.flags, "days");
  if (!name) fail("缺少必填参数 --name", example);
  if (!start) fail("缺少必填参数 --start", example);
  if (!end) fail("缺少必填参数 --end", example);
  if (!daysRaw) fail("缺少必填参数 --days", example);
  const spec = {
    mac,
    name: name.slice(0, 32),
    start_time: parseClock(start, "--start", example),
    end_time: parseClock(end, "--end", example),
    days: parseDays(daysRaw, example),
  };
  const { dryRun } = requireWriteIntent(ctx.flags, "time-rule create");
  const existing = (await ctx.backend.listTimeRules(mac)).find((r) => sameRule(r, spec));
  if (existing) {
    const payload = {
      ok: true,
      action: "time-rule.create",
      already_done: true,
      changed: false,
      dry_run: dryRun,
      key: existing.key,
      mac,
      rule: existing,
    };
    emit(
      ctx.json,
      ["already done", `key: ${existing.key}`, `mac: ${mac}`, `name: ${existing.name}`],
      payload
    );
    return;
  }
  const payload = {
    ok: true,
    action: "time-rule.create",
    already_done: false,
    changed: false,
    dry_run: dryRun,
    key: null,
    mac,
    rule: spec,
  };
  if (dryRun) {
    emit(
      ctx.json,
      [
        "dry-run",
        `mac: ${mac}`,
        `name: ${spec.name}`,
        `time: ${spec.start_time}-${spec.end_time}`,
        `days: ${formatDays(spec.days)}`,
      ],
      payload
    );
    return;
  }
  const result = await ctx.backend.createTimeRule(spec);
  ctx.wrote = true;
  const key = result.key || result.rule?.key;
  payload.changed = true;
  payload.key = key;
  payload.rule = result.rule || { ...spec, key };
  emit(
    ctx.json,
    ["created", `key: ${key}`, `mac: ${mac}`, `name: ${spec.name}`],
    payload
  );
}

async function cmdTimeRuleUpdate(ctx) {
  const example = exampleFor("time-rule update");
  const key = flagStr(ctx.flags, "key");
  if (!key) fail("缺少必填参数 --key", example);
  const patch = {};
  if (hasFlag(ctx.flags, "name")) {
    const name = flagStr(ctx.flags, "name");
    if (!name) fail("--name 不能为空", example);
    patch.name = name.slice(0, 32);
  }
  if (hasFlag(ctx.flags, "mac")) patch.mac = requireMac(ctx.flags, "time-rule update");
  if (hasFlag(ctx.flags, "start")) {
    patch.start_time = parseClock(flagStr(ctx.flags, "start"), "--start", example);
  }
  if (hasFlag(ctx.flags, "end")) {
    patch.end_time = parseClock(flagStr(ctx.flags, "end"), "--end", example);
  }
  if (hasFlag(ctx.flags, "days")) patch.days = parseDays(flagStr(ctx.flags, "days"), example);
  if (!Object.keys(patch).length) {
    fail("至少提供一个要修改的字段（--name/--mac/--start/--end/--days）", example);
  }
  const { dryRun } = requireWriteIntent(ctx.flags, "time-rule update");
  const rules = await ctx.backend.listTimeRules();
  const current = rules.find((r) => r.key === key);
  if (!current) fail(`规则不存在: ${key}`, `${CLI} time-rule list --mock`);
  const next = {
    ...current,
    ...patch,
    days: patch.days ? { ...current.days, ...patch.days } : current.days,
  };
  const already =
    (patch.name == null || current.name === next.name) &&
    (patch.mac == null || current.mac === next.mac) &&
    (patch.start_time == null || current.start_time === next.start_time) &&
    (patch.end_time == null || current.end_time === next.end_time) &&
    (patch.days == null || daysEqual(current.days, next.days));
  const payload = {
    ok: true,
    action: "time-rule.update",
    already_done: already,
    changed: false,
    dry_run: dryRun,
    key,
    mac: next.mac,
    previous: current,
    rule: next,
  };
  if (already) {
    emit(ctx.json, ["already done", `key: ${key}`, `mac: ${current.mac}`], payload);
    return;
  }
  if (dryRun) {
    emit(
      ctx.json,
      [
        "dry-run",
        `key: ${key}`,
        `mac: ${next.mac}`,
        `name: ${current.name} -> ${next.name}`,
        `time: ${current.start_time}-${current.end_time} -> ${next.start_time}-${next.end_time}`,
        `days: ${formatDays(current.days)} -> ${formatDays(next.days)}`,
      ],
      payload
    );
    return;
  }
  const result = await ctx.backend.updateTimeRule(key, {
    name: next.name,
    mac: next.mac,
    start_time: next.start_time,
    end_time: next.end_time,
    days: next.days,
  });
  ctx.wrote = true;
  payload.changed = true;
  payload.rule = result.rule || next;
  emit(ctx.json, ["updated", `key: ${key}`, `mac: ${next.mac}`, `name: ${next.name}`], payload);
}

async function cmdTimeRuleDelete(ctx) {
  const example = exampleFor("time-rule delete");
  const key = flagStr(ctx.flags, "key");
  if (!key) fail("缺少必填参数 --key", example);
  const { dryRun } = requireWriteIntent(ctx.flags, "time-rule delete");
  const rules = await ctx.backend.listTimeRules();
  const current = rules.find((r) => r.key === key);
  const payload = {
    ok: true,
    action: "time-rule.delete",
    already_done: !current,
    changed: false,
    dry_run: dryRun,
    key,
    mac: current?.mac || null,
  };
  if (!current) {
    emit(ctx.json, ["already done", `key: ${key}`], payload);
    return;
  }
  if (dryRun) {
    emit(
      ctx.json,
      ["dry-run", `key: ${key}`, `mac: ${current.mac}`, `name: ${current.name}`],
      payload
    );
    return;
  }
  await ctx.backend.deleteTimeRule(key);
  ctx.wrote = true;
  payload.changed = true;
  emit(ctx.json, ["deleted", `key: ${key}`, `mac: ${current.mac}`], payload);
}

const HANDLERS = {
  status: cmdStatus,
  "device list": cmdDeviceList,
  "device get": cmdDeviceGet,
  "usage get": cmdUsageGet,
  "policy get": cmdPolicyGet,
  "policy duration set": cmdDurationSet,
  "policy apps set": cmdAppsSet,
  "time-rule list": cmdTimeRuleList,
  "time-rule create": cmdTimeRuleCreate,
  "time-rule update": cmdTimeRuleUpdate,
  "time-rule delete": cmdTimeRuleDelete,
};

async function main() {
  const parsed = parseArgv(process.argv.slice(2));
  let { flags } = parsed;
  const { positional } = parsed;
  const jsonMode = flags.json === true;

  if (positional.length === 0 && !flags.help) {
    emitError(
      jsonMode,
      new CliError("未指定命令。先查看资源列表，再用子命令 --help", `${CLI} --help`)
    );
    process.exit(1);
  }

  const resolved = resolveCommand(positional);
  if (flags.help) {
    const helpFn = HELP[resolved.unknown ? "" : resolved.key] || helpRoot;
    printHelp(helpFn());
    return;
  }
  if (resolved.helpOnly) {
    printHelp((HELP[resolved.key] || helpRoot)());
    process.exit(1);
  }
  if (resolved.unknown || !HANDLERS[resolved.key]) {
    emitError(
      jsonMode,
      new CliError(`未知命令: ${positional.join(" ")}`, `${CLI} --help`)
    );
    process.exit(1);
  }
  if (resolved.rest?.length) {
    emitError(
      jsonMode,
      new CliError(
        `多余参数: ${resolved.rest.join(" ")}。所有输入请用 flag 传递`,
        exampleFor(resolved.key)
      )
    );
    process.exit(1);
  }

  if (flags.stdin === true) {
    const stdin = await readStdinJson();
    flags = mergeStdinFlags(flags, stdin);
  }

  const json = flags.json === true;
  try {
    const ctxBase = await getBackend(flags);
    const ctx = {
      ...ctxBase,
      flags,
      json,
      wrote: false,
    };
    await HANDLERS[resolved.key](ctx);
    persistIfNeeded(ctx);
  } catch (err) {
    if (err instanceof CliError) {
      emitError(json, err);
      process.exit(err.exitCode || 1);
    }
    emitError(json, new CliError(err.message || String(err), exampleFor(resolved.key)));
    process.exit(1);
  }
}

main().catch((err) => {
  emitError(false, new CliError(err.message || String(err), `${CLI} --help`));
  process.exit(1);
});
