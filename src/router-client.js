import crypto from "node:crypto";
import { URL } from "node:url";

const WEEK_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** Match browser: encode string values inside JSON body. */
function encodeJsonBody(obj) {
  return JSON.stringify(obj, (_k, v) =>
    typeof v === "string" ? encodeURIComponent(v) : v
  );
}

function decodeDeep(value) {
  if (typeof value === "string") {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  if (Array.isArray(value)) return value.map(decodeDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = decodeDeep(v);
    return out;
  }
  return value;
}

function md5(text) {
  return crypto.createHash("md5").update(text, "utf8").digest("hex");
}

/** Flatten TP-Link table rows: [{ "key": {..fields} }, ...] */
export function flattenTable(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    for (const [key, fields] of Object.entries(row)) {
      out.push({ key, ...(fields || {}) });
    }
  }
  return out;
}

function normalizeMac(mac) {
  return String(mac || "")
    .trim()
    .toUpperCase()
    .replace(/:/g, "-");
}

function macLowerDashed(mac) {
  return normalizeMac(mac).toLowerCase();
}

function linkTypeLabel(type) {
  const t = String(type);
  if (t === "0") return "有线";
  if (t === "1") return "无线";
  if (t === "2") return "访客无线";
  return t || "未知";
}

function toDevice(raw, online) {
  return {
    key: raw.key || "",
    name: raw.hostname || raw.name || "匿名主机",
    hostname: raw.hostname || "",
    ip: raw.ip || "",
    mac: normalizeMac(raw.mac),
    online: Boolean(online),
    blocked: String(raw.is_blocked ?? raw.blocked ?? "0") === "1",
    type: String(raw.type ?? ""),
    type_label: linkTypeLabel(raw.type),
    ssid: raw.ssid || "",
    wifi_mode: raw.wifi_mode || "",
    up_speed: Number(raw.up_speed || 0),
    down_speed: Number(raw.down_speed || 0),
    parent_mac: normalizeMac(raw.parent_mac || ""),
  };
}

/** weekday bitmask: bit0=Mon ... bit6=Sun */
function weekdayToDays(weekday) {
  const bits = Number.parseInt(weekday, 10);
  const days = {};
  WEEK_KEYS.forEach((k, i) => {
    days[k] = Number.isFinite(bits) ? ((bits >> i) & 1) === 1 : false;
  });
  return days;
}

function daysToWeekday(days = {}) {
  let mask = 0;
  WEEK_KEYS.forEach((k, i) => {
    if (days[k]) mask |= 1 << i;
  });
  return String(mask || 0);
}

function hhmmToClock(hhmm) {
  const s = String(hhmm || "0000").padStart(4, "0");
  return `${s.slice(0, 2)}:${s.slice(2, 4)}`;
}

function clockToHhmm(clock) {
  const m = String(clock || "00:00").match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return "0000";
  return `${m[1].padStart(2, "0")}${m[2]}`;
}

function parseTimeSection(section) {
  // "0800,2006" or already "08:00-20:06"
  const raw = Array.isArray(section) ? section[0] : section;
  if (!raw) return { start_time: "00:00", end_time: "23:59" };
  if (String(raw).includes("-") && String(raw).includes(":")) {
    const [a, b] = String(raw).split("-");
    return { start_time: a, end_time: b };
  }
  const [a, b] = String(raw).split(",");
  return {
    start_time: hhmmToClock(a),
    end_time: hhmmToClock(b || a),
  };
}

function toTimeSection(start, end) {
  return `${clockToHhmm(start)},${clockToHhmm(end)}`;
}

function nextTimeMngtKey(existing) {
  const used = new Set(existing.map((r) => r.key));
  for (let i = 1; i < 10000; i++) {
    const key = `time_mngt_${i}`;
    if (!used.has(key)) return key;
  }
  return `time_mngt_${Date.now().toString(36)}`;
}

function ruleKeyForMac(mac) {
  return `rule_${macLowerDashed(mac).replace(/-/g, "")}`;
}

function ipInScope(ip, scopeEntry) {
  if (!ip || !scopeEntry) return false;
  if (scopeEntry === "所有IP地址" || scopeEntry === "LAN地址段") return false;
  const m = String(scopeEntry).match(
    /^(\d+\.\d+\.\d+\.\d+)-(\d+\.\d+\.\d+\.\d+)$/
  );
  if (!m) return ip === scopeEntry;
  const toNum = (x) =>
    x.split(".").reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
  const n = toNum(ip);
  return n >= toNum(m[1]) && n <= toNum(m[2]);
}

export class RouterClient {
  constructor(cfg) {
    this.host = cfg.router_host.replace(/^https?:\/\//, "").replace(/\/$/, "");
    this.password = cfg.router_password;
    this.timeoutMs = cfg.request_timeout_ms || 10000;
    this.stok = "";
    this.base = `http://${this.host}`;
  }

  async request(pathname, body, { encodeStrings = true } = {}) {
    const url = new URL(pathname, this.base);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=UTF-8",
          Referer: this.base + "/",
          Accept: "application/json",
        },
        body: encodeStrings ? encodeJsonBody(body) : JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`路由器返回非 JSON（HTTP ${res.status}）`);
      }
      return decodeDeep(json);
    } catch (err) {
      if (err.name === "AbortError") {
        throw new Error(`请求路由器超时（${this.timeoutMs}ms）`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async ds(body) {
    if (!this.stok) await this.login();
    const path = `/stok=${encodeURIComponent(this.stok)}/ds`;
    let json = await this.request(path, body);
    if (json.error_code === -40401) {
      await this.login();
      json = await this.request(`/stok=${encodeURIComponent(this.stok)}/ds`, body);
    }
    if (json.error_code !== 0) {
      const err = new Error(`路由器错误码 ${json.error_code}`);
      err.code = json.error_code;
      err.payload = json;
      throw err;
    }
    return json;
  }

  async getEncryptInfo() {
    const json = await this.request(
      "/",
      { method: "do", user_management: { get_encrypt_info: null } },
      { encodeStrings: false }
    );
    if (json.error_code !== 0) {
      throw new Error(`获取加密信息失败：${json.error_code}`);
    }
    return json;
  }

  async login() {
    const info = await this.getEncryptInfo();
    const types = info.encrypt_type || [];
    const useType3 = Array.isArray(types) ? types.includes("3") : types === "3";
    const nonce = info.nonce || "";

    let passwordField;
    const loginBody = { method: "do", login: {} };

    if (useType3) {
      passwordField = md5(`${this.password}:${nonce}`);
      loginBody.login.password = passwordField;
      loginBody.login.encrypt_type = "3";
    } else {
      passwordField = legacySecurityEncode(this.password);
      loginBody.login.password = passwordField;
    }

    const json = await this.request("/", loginBody, { encodeStrings: false });
    if (json.error_code !== 0 || !json.stok) {
      const hint =
        json.error_code === -40401
          ? "密码错误或会话未授权"
          : `错误码 ${json.error_code}`;
      throw new Error(`登录失败：${hint}`);
    }
    this.stok = decodeURIComponent(json.stok);
    return { ok: true, encrypt_type: useType3 ? "3" : "legacy" };
  }

  async listDevices() {
    const json = await this.ds({
      method: "get",
      hosts_info: { table: ["online_host", "offline_host"] },
    });
    const hi = json.hosts_info || {};
    const online = flattenTable(hi.online_host).map((r) => toDevice(r, true));
    const offline = flattenTable(hi.offline_host).map((r) => toDevice(r, false));
    const merged = new Map();
    for (const d of [...offline, ...online]) {
      if (!d.mac) continue;
      merged.set(d.mac, d);
    }
    return [...merged.values()].sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.name.localeCompare(b.name, "zh");
    });
  }

  async _loadBehavior() {
    const [timeJson, ruleJson, ipJson] = await Promise.all([
      this.ds({ method: "get", behave_manage: { table: "time_mngt" } }),
      this.ds({ method: "get", behave_manage: { table: "rule" } }),
      this.ds({ method: "get", behave_manage: { table: "ipgroup" } }),
    ]);
    return {
      times: flattenTable(timeJson.behave_manage?.time_mngt),
      rules: flattenTable(ruleJson.behave_manage?.rule),
      ipgroups: flattenTable(ipJson.behave_manage?.ipgroup),
    };
  }

  _rulesForDevice(device, bundle) {
    const mac = normalizeMac(device.mac);
    const macL = macLowerDashed(mac);
    const matched = [];

    for (const rule of bundle.rules) {
      const addrType = String(rule.addr_type);
      let hit = false;
      if (addrType === "1") {
        hit = normalizeMac(rule.addr) === mac;
      } else if (addrType === "0") {
        const group = bundle.ipgroups.find((g) => g.key === rule.addr);
        const scopes = group?.scope || [];
        hit = scopes.some((s) => ipInScope(device.ip, s));
      }
      if (!hit) continue;
      matched.push(rule);
    }

    // Prefer direct MAC rules; still include IP-group hits.
    return matched;
  }

  async listTimeRules(macFilter) {
    const mac = macFilter ? normalizeMac(macFilter) : "";
    const devices = await this.listDevices();
    const device = mac ? devices.find((d) => d.mac === mac) : null;
    const bundle = await this._loadBehavior();
    const timeMap = new Map(bundle.times.map((t) => [t.key, t]));

    const targets = mac
      ? device
        ? [device]
        : [{ mac, ip: "", name: mac }]
      : devices;

    const out = [];
    const seen = new Set();

    for (const dev of targets) {
      const rules = this._rulesForDevice(dev, bundle);
      for (const rule of rules) {
        const timeKeys = Array.isArray(rule.time) ? rule.time : [];
        for (const tkey of timeKeys) {
          if (!tkey || tkey === "any_time") continue;
          const t = timeMap.get(tkey);
          if (!t) continue;
          const id = `${rule.key}::${t.key}`;
          if (seen.has(id)) continue;
          seen.add(id);
          const { start_time, end_time } = parseTimeSection(t.time_section);
          out.push({
            key: t.key,
            name: t.name || t.key,
            mac: normalizeMac(dev.mac),
            start_time,
            end_time,
            days: weekdayToDays(t.weekday),
            enable: String(rule.enable ?? "1") !== "0",
            rule_key: rule.key,
            time_key: t.key,
            source: "behave_manage",
            system: t.flag === "system",
          });
        }
      }
    }

    return out;
  }

  async _ensureDeviceRule(mac, timeKeyToAdd) {
    const macN = normalizeMac(mac);
    const macL = macLowerDashed(macN);
    const bundle = await this._loadBehavior();
    const existing = bundle.rules.find(
      (r) => String(r.addr_type) === "1" && normalizeMac(r.addr) === macN
    );

    if (existing) {
      const times = Array.isArray(existing.time) ? [...existing.time] : [];
      if (timeKeyToAdd && !times.includes(timeKeyToAdd)) times.push(timeKeyToAdd);
      await this.ds({
        method: "set",
        behave_manage: {
          [existing.key]: { time: times },
        },
      });
      return existing.key;
    }

    const rkey = ruleKeyForMac(macN);
    const para = {
      enable: "1",
      name: rkey,
      addr_type: "1",
      addr: macL,
      time: timeKeyToAdd ? [timeKeyToAdd] : [],
      limit: ["-1", "-1", "-1", "-1", "-1", "-1", "-1"],
      rate_limit_enable: "0",
      up_limit: "",
      down_limit: "",
      appdist_enable: "0",
      app_id: [],
      app_type: [],
      forbid_app_type: [],
      web_filter_enable: "0",
      filter_action: "0",
      websort: [],
      web_security_enable: "0",
      web_submit: "1",
      file_ext: [],
    };
    await this.ds({
      method: "add",
      behave_manage: { name: rkey, table: "rule", para },
    });
    return rkey;
  }

  async createTimeRule(input) {
    const mac = normalizeMac(input.mac);
    if (!mac) throw new Error("缺少设备 MAC");
    const bundle = await this._loadBehavior();
    const tkey = nextTimeMngtKey(bundle.times);
    const para = {
      name: String(input.name || "上网时段").slice(0, 32),
      weekday: daysToWeekday(input.days || {}),
      time_section: [toTimeSection(input.start_time, input.end_time)],
      flag: "user",
    };
    await this.ds({
      method: "add",
      behave_manage: { name: tkey, table: "time_mngt", para },
    });
    const ruleKey = await this._ensureDeviceRule(mac, tkey);
    return { ok: true, key: tkey, rule_key: ruleKey };
  }

  async updateTimeRule(key, input) {
    if (!key) throw new Error("缺少规则 key");
    const bundle = await this._loadBehavior();
    const existing = bundle.times.find((t) => t.key === key);
    if (!existing) throw new Error("时段计划不存在");
    if (existing.flag === "system") throw new Error("系统内置时段不可修改");

    const patch = {
      name: String(input.name || existing.name || key).slice(0, 32),
      weekday: daysToWeekday(input.days || weekdayToDays(existing.weekday)),
      time_section: [
        toTimeSection(
          input.start_time || parseTimeSection(existing.time_section).start_time,
          input.end_time || parseTimeSection(existing.time_section).end_time
        ),
      ],
      flag: "user",
    };
    await this.ds({
      method: "set",
      behave_manage: { [key]: patch },
    });

    if (input.mac) {
      await this._ensureDeviceRule(normalizeMac(input.mac), key);
    }
    return { ok: true, key };
  }

  async deleteTimeRule(key) {
    if (!key) throw new Error("缺少规则 key");
    const bundle = await this._loadBehavior();
    const existing = bundle.times.find((t) => t.key === key);
    if (!existing) throw new Error("时段计划不存在");
    if (existing.flag === "system") throw new Error("系统内置时段不可删除");

    // Detach from all rules first (only touch time field).
    for (const rule of bundle.rules) {
      const times = Array.isArray(rule.time) ? rule.time : [];
      if (!times.includes(key)) continue;
      const next = times.filter((t) => t !== key);
      await this.ds({
        method: "set",
        behave_manage: { [rule.key]: { time: next } },
      });
    }

    // Delete only if no longer referenced.
    const after = await this._loadBehavior();
    const stillUsed = after.rules.some(
      (r) => Array.isArray(r.time) && r.time.includes(key)
    );
    if (!stillUsed) {
      await this.ds({ method: "delete", behave_manage: { name: [key] } });
    }
    return { ok: true };
  }

  async ping() {
    await this.login();
    const devices = await this.listDevices();
    return { ok: true, device_count: devices.length };
  }
}

function legacySecurityEncode(password) {
  const a = "RDpbLfCPsJZ7fiv";
  const c =
    "yLwVl0zKqws7LgKPRQ84Mdt708T1qQ3Ha7xv3H7NyU84p21BriUWBU43odz3iP4rBL3cD02KZciXTysVXiV8ngg6vL48rPJyAUw0HurW20xqxv9aYb4M9wK1Ae0wlro510qXeU07kV57fQMc8L6aLgMLwygtc0F10a0Dg70TOoouyFhdysuRMO51yY5ZlOZZLEal1h0t9YQW0Ko7oBwmCAHoic4HYbUyVeU3sfQ1xtXcPcf1aT303wAQhv66qzW";
  const b = String(password);
  const len = Math.max(a.length, b.length);
  let out = "";
  for (let i = 0; i < len; i++) {
    let k = 187;
    let l = 187;
    if (i >= b.length) l = a.charCodeAt(i);
    else if (i >= a.length) k = b.charCodeAt(i);
    else {
      k = b.charCodeAt(i);
      l = a.charCodeAt(i);
    }
    out += c.charAt((k ^ l) % c.length);
  }
  return out;
}

export { WEEK_KEYS, normalizeMac, toDevice };
