import { normalizeMac, WEEK_KEYS } from "./router-client.js";

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

const seedDevices = [
  {
    key: "host_phone",
    name: "小明的手机",
    hostname: "Xiaomi-15",
    ip: "192.168.0.12",
    mac: "AA-BB-CC-11-22-33",
    online: true,
    blocked: false,
    type: "1",
    type_label: "无线",
    ssid: "TP-LINK_7270",
    wifi_mode: "1",
    up_speed: 120,
    down_speed: 4500,
    parent_mac: "",
  },
  {
    key: "host_pad",
    name: "客厅平板",
    hostname: "iPad",
    ip: "192.168.0.18",
    mac: "AA-BB-CC-44-55-66",
    online: true,
    blocked: false,
    type: "1",
    type_label: "无线",
    ssid: "TP-LINK_7270",
    wifi_mode: "0",
    up_speed: 40,
    down_speed: 900,
    parent_mac: "",
  },
  {
    key: "host_pc",
    name: "书房电脑",
    hostname: "DESKTOP-HOME",
    ip: "192.168.0.20",
    mac: "11-22-33-44-55-66",
    online: true,
    blocked: false,
    type: "0",
    type_label: "有线",
    ssid: "",
    wifi_mode: "",
    up_speed: 800,
    down_speed: 12000,
    parent_mac: "",
  },
  {
    key: "host_old",
    name: "旧手机",
    hostname: "Android-old",
    ip: "192.168.0.55",
    mac: "DE-AD-BE-EF-00-01",
    online: false,
    blocked: false,
    type: "1",
    type_label: "无线",
    ssid: "TP-LINK_7270",
    wifi_mode: "0",
    up_speed: 0,
    down_speed: 0,
    parent_mac: "",
  },
];

function defaultDays() {
  return {
    mon: true,
    tue: true,
    wed: true,
    thu: true,
    fri: true,
    sat: false,
    sun: false,
  };
}

export class MockStore {
  constructor() {
    this.devices = seedDevices.map((d) => ({ ...d }));
    this.rules = [
      {
        key: "limit_phone_1",
        name: "工作日晚上",
        mac: "AA-BB-CC-11-22-33",
        start_time: "21:00",
        end_time: "07:00",
        days: defaultDays(),
        enable: true,
      },
      {
        key: "limit_pad_1",
        name: "周末白天",
        mac: "AA-BB-CC-44-55-66",
        start_time: "09:00",
        end_time: "21:00",
        days: {
          mon: false,
          tue: false,
          wed: false,
          thu: false,
          fri: false,
          sat: true,
          sun: true,
        },
        enable: true,
      },
    ];
    this.duration = {
      "AA-BB-CC-11-22-33": { unlimited: false, daily_minutes: 120 },
    };
    this.apps = {
      "AA-BB-CC-11-22-33": {
        game: { mode: "limit", daily_minutes: 60 },
        video: { mode: "forbid", daily_minutes: null },
      },
      "AA-BB-CC-44-55-66": {
        game: { mode: "unlimited", daily_minutes: null },
        video: { mode: "limit", daily_minutes: 45 },
      },
    };
  }

  async login() {
    return { ok: true, encrypt_type: "mock" };
  }

  async listDevices() {
    return this.devices.map((d) => ({ ...d }));
  }

  async listTimeRules(macFilter) {
    const mac = macFilter ? normalizeMac(macFilter) : "";
    return this.rules
      .filter((r) => !mac || r.mac === mac)
      .map((r) => ({ ...r, days: { ...r.days } }));
  }

  async createTimeRule(input) {
    const mac = normalizeMac(input.mac);
    if (!mac) throw new Error("缺少设备 MAC");
    const rule = {
      key: uid("limit"),
      name: String(input.name || "上网时段").slice(0, 32),
      mac,
      start_time: input.start_time || "00:00",
      end_time: input.end_time || "23:59",
      days: { ...defaultDays(), ...(input.days || {}) },
      enable: true,
    };
    for (const d of WEEK_KEYS) rule.days[d] = Boolean(rule.days[d]);
    this.rules.push(rule);
    return { ok: true, rule };
  }

  async updateTimeRule(key, input) {
    const idx = this.rules.findIndex((r) => r.key === key);
    if (idx < 0) throw new Error("规则不存在");
    const prev = this.rules[idx];
    const next = {
      ...prev,
      name: input.name != null ? String(input.name).slice(0, 32) : prev.name,
      mac: input.mac ? normalizeMac(input.mac) : prev.mac,
      start_time: input.start_time || prev.start_time,
      end_time: input.end_time || prev.end_time,
      days: { ...prev.days, ...(input.days || {}) },
    };
    for (const d of WEEK_KEYS) next.days[d] = Boolean(next.days[d]);
    this.rules[idx] = next;
    return { ok: true, rule: next };
  }

  async deleteTimeRule(key) {
    const before = this.rules.length;
    this.rules = this.rules.filter((r) => r.key !== key);
    if (this.rules.length === before) throw new Error("规则不存在");
    return { ok: true };
  }

  async getDevicePolicy(mac) {
    const macN = normalizeMac(mac);
    const device =
      this.devices.find((d) => d.mac === macN) || {
        mac: macN,
        ip: "",
        name: macN,
      };
    const dur = this.duration[macN] || { unlimited: true, daily_minutes: null };
    const apps = this.apps[macN] || {
      game: { mode: "unlimited", daily_minutes: null },
      video: { mode: "unlimited", daily_minutes: null },
    };
    const mkApp = (label, typeId, cfg) => ({
      type_id: typeId,
      label,
      mode: cfg.mode || "unlimited",
      daily_minutes: cfg.mode === "limit" ? cfg.daily_minutes : null,
      minutes_per_day:
        cfg.mode === "limit"
          ? Array(7).fill(cfg.daily_minutes)
          : [-1, -1, -1, -1, -1, -1, -1],
      key: null,
    });
    const usageSeed = {
      "AA-BB-CC-11-22-33": {
        online_minutes: 186,
        apps: [
          { id: "01001", name: "微信", minutes: 90 },
          { id: "04056", name: "抖音", minutes: 45 },
          { id: "65535", name: "其他", minutes: 51 },
        ],
      },
      "AA-BB-CC-44-55-66": {
        online_minutes: 98,
        apps: [
          { id: "01003", name: "企业微信", minutes: 40 },
          { id: "11201", name: "王者荣耀", minutes: 35 },
          { id: "65535", name: "其他", minutes: 23 },
        ],
      },
    };
    const seeded = usageSeed[macN] || {
      online_minutes: 30,
      apps: [{ id: "65535", name: "其他", minutes: 30 }],
    };
    return {
      device,
      rule_key: null,
      online_duration: {
        unlimited: Boolean(dur.unlimited),
        mode: dur.unlimited ? "unlimited" : "limit",
        daily_minutes: dur.unlimited ? null : dur.daily_minutes,
        minutes_per_day: dur.unlimited
          ? [-1, -1, -1, -1, -1, -1, -1]
          : Array(7).fill(dur.daily_minutes),
      },
      apps: {
        game: mkApp("游戏", "112", apps.game),
        video: mkApp("视频直播", "104", apps.video),
      },
      time_windows: await this.listTimeRules(macN),
      usage: {
        available: true,
        online_minutes: seeded.online_minutes,
        hourly_minutes: [],
        apps: seeded.apps,
      },
    };
  }

  async setOnlineDuration(mac, { unlimited = false, daily_minutes = null, confirm } = {}) {
    if (!confirm) throw new Error("修改前请确认（confirm: true）");
    const macN = normalizeMac(mac);
    this.duration[macN] = {
      unlimited: Boolean(unlimited),
      daily_minutes: unlimited ? null : Number(daily_minutes),
    };
    return { ok: true };
  }

  async setAppControl(mac, { game, video, confirm } = {}) {
    if (!confirm) throw new Error("修改前请确认（confirm: true）");
    const macN = normalizeMac(mac);
    const prev = this.apps[macN] || {
      game: { mode: "unlimited", daily_minutes: null },
      video: { mode: "unlimited", daily_minutes: null },
    };
    const apply = (spec, fallback) => {
      if (!spec?.mode) return fallback;
      return {
        mode: spec.mode,
        daily_minutes: spec.mode === "limit" ? Number(spec.daily_minutes) : null,
      };
    };
    this.apps[macN] = {
      game: apply(game, prev.game),
      video: apply(video, prev.video),
    };
    return { ok: true };
  }

  async ping() {
    return { ok: true, device_count: this.devices.length };
  }
}
