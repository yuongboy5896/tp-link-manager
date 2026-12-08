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

function toRule(raw) {
  const days = {};
  for (const d of WEEK_KEYS) days[d] = String(raw[d] ?? "0") === "1";
  return {
    key: raw.key || "",
    name: raw.name || "",
    mac: normalizeMac(raw.mac || raw.parent_mac || ""),
    start_time: raw.start_time || "00:00",
    end_time: raw.end_time || "23:59",
    days,
    enable: String(raw.enable ?? "1") !== "0",
  };
}

function rulePara(input) {
  const days = input.days || {};
  const para = {
    name: String(input.name || "上网时段").slice(0, 32),
    mac: normalizeMac(input.mac),
    start_time: String(input.start_time || "00:00"),
    end_time: String(input.end_time || "23:59"),
  };
  for (const d of WEEK_KEYS) {
    para[d] = days[d] ? "1" : "0";
  }
  return para;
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
      // Legacy securityEncode path (not expected on TL-7DR7270).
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

  async listTimeRules(macFilter) {
    const mac = macFilter ? normalizeMac(macFilter) : "";
    let rows = [];
    try {
      const json = await this.ds({
        method: "get",
        hosts_info: { table: "limit_time" },
      });
      rows = flattenTable(json.hosts_info?.limit_time);
    } catch (err) {
      // Some firmwares expose plan_rule instead.
      if (err.code === -40205 || err.code === -40208) {
        const json = await this.ds({
          method: "get",
          hosts_info: { table: "plan_rule" },
        });
        rows = flattenTable(json.hosts_info?.plan_rule);
      } else {
        throw err;
      }
    }
    let rules = rows.map(toRule);
    if (mac) rules = rules.filter((r) => !r.mac || r.mac === mac);
    return rules;
  }

  async createTimeRule(input) {
    const para = rulePara(input);
    if (!para.mac) throw new Error("缺少设备 MAC");
    const json = await this.ds({
      method: "add",
      hosts_info: {
        table: "limit_time",
        para,
      },
    });
    return { ok: true, response: json };
  }

  async updateTimeRule(key, input) {
    if (!key) throw new Error("缺少规则 key");
    const para = rulePara(input);
    const json = await this.ds({
      method: "set",
      hosts_info: {
        name: key,
        para,
      },
    });
    return { ok: true, response: json };
  }

  async deleteTimeRule(key) {
    if (!key) throw new Error("缺少规则 key");
    const json = await this.ds({
      method: "delete",
      hosts_info: { name: [key] },
    });
    return { ok: true, response: json };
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

export { WEEK_KEYS, normalizeMac, toDevice, toRule };
