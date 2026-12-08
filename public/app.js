const DAY_LABELS = [
  ["mon", "一"],
  ["tue", "二"],
  ["wed", "三"],
  ["thu", "四"],
  ["fri", "五"],
  ["sat", "六"],
  ["sun", "日"],
];

const state = {
  devices: [],
  selectedMac: null,
  policy: null,
  editingKey: null,
};

const el = {
  statusBox: document.getElementById("statusBox"),
  deviceList: document.getElementById("deviceList"),
  policyPanel: document.getElementById("policyPanel"),
  selectedName: document.getElementById("selectedName"),
  ruleList: document.getElementById("ruleList"),
  dialog: document.getElementById("ruleDialog"),
  form: document.getElementById("ruleForm"),
  dialogTitle: document.getElementById("dialogTitle"),
  dayChecks: document.getElementById("dayChecks"),
  durationMinutes: document.getElementById("durationMinutes"),
  gameMinutes: document.getElementById("gameMinutes"),
  videoMinutes: document.getElementById("videoMinutes"),
  usageTotal: document.getElementById("usageTotal"),
  usageApps: document.getElementById("usageApps"),
};

function formatMinutes(mins) {
  const n = Math.max(0, Math.round(Number(mins) || 0));
  const h = Math.floor(n / 60);
  const m = n % 60;
  if (h <= 0) return `${m} 分钟`;
  if (m <= 0) return `${h} 小时`;
  return `${h} 小时 ${m} 分钟`;
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function setRadio(name, value) {
  const node = document.querySelector(`input[name="${name}"][value="${value}"]`);
  if (node) node.checked = true;
}

function getRadio(name) {
  return document.querySelector(`input[name="${name}"]:checked`)?.value;
}

function initDays(selected = {}) {
  el.dayChecks.innerHTML = DAY_LABELS.map(([key, label]) => {
    const checked = selected[key] !== false && selected[key] !== "0";
    return `<label><input type="checkbox" name="day_${key}" ${checked ? "checked" : ""}/>周${label}</label>`;
  }).join("");
}

async function loadStatus() {
  const s = await api("/api/status");
  el.statusBox.className = `status ${s.mock ? "mock" : "live"}`;
  el.statusBox.innerHTML = `<strong>${s.mock ? "Mock 模式" : "真机模式"}</strong><br>${esc(s.tip)}`;
}

async function loadDevices() {
  el.deviceList.textContent = "加载中…";
  const { devices } = await api("/api/devices");
  state.devices = devices;
  if (!devices.length) {
    el.deviceList.innerHTML = `<div class="empty">暂无设备</div>`;
    return;
  }
  el.deviceList.innerHTML = devices
    .map((d) => {
      const active = d.mac === state.selectedMac ? "active" : "";
      const kind = d.kind || "unknown";
      return `<div class="device ${active}" data-mac="${esc(d.mac)}">
        <div class="device-main">
          <span class="device-icon kind-${esc(kind)}" title="${esc(d.kind_label || "")}" aria-hidden="true"></span>
          <div>
            <div><strong>${esc(d.name)}</strong>
              <span class="badge ${d.online ? "on" : "off"}">${d.online ? "在线" : "离线"}</span>
              <span class="badge kind">${esc(d.kind_label || "未知设备")}</span>
            </div>
            <div class="meta">
              <span>IP ${esc(d.ip || "-")}</span>
              <span>MAC ${esc(d.mac)}</span>
              <span>${esc(d.type_label || "")}</span>
            </div>
          </div>
        </div>
        <button type="button" class="btn" data-select="${esc(d.mac)}">设置策略</button>
      </div>`;
    })
    .join("");
}

function fillUsage(usage) {
  if (!usage?.available) {
    el.usageTotal.textContent = "暂无数据";
    el.usageApps.innerHTML = `<div class="empty">${esc(
      usage?.error || "路由器未返回今日统计（可能尚未产生用量）"
    )}</div>`;
    return;
  }
  el.usageTotal.textContent = `总在线 ${formatMinutes(usage.online_minutes)}`;
  const apps = usage.apps || [];
  if (!apps.length) {
    el.usageApps.innerHTML = `<div class="empty">今日暂无识别到的应用用量</div>`;
    return;
  }
  const max = Math.max(...apps.map((a) => a.minutes), 1);
  el.usageApps.innerHTML = apps
    .map((a) => {
      const pct = Math.max(4, Math.round((a.minutes / max) * 100));
      return `<div class="usage-row">
        <div class="usage-row-top">
          <span class="usage-name">${esc(a.name)}</span>
          <span class="usage-mins">${esc(formatMinutes(a.minutes))}</span>
        </div>
        <div class="usage-bar"><span style="width:${pct}%"></span></div>
      </div>`;
    })
    .join("");
}

function fillPolicyForm(policy) {
  state.policy = policy;
  fillUsage(policy.usage);

  const dur = policy.online_duration || {};
  setRadio("durationMode", dur.mode || (dur.unlimited ? "unlimited" : "limit"));
  el.durationMinutes.value = dur.daily_minutes ?? 120;
  el.durationMinutes.disabled = (dur.mode || "unlimited") === "unlimited";

  const game = policy.apps?.game || { mode: "unlimited" };
  const video = policy.apps?.video || { mode: "unlimited" };
  setRadio("gameMode", game.mode || "unlimited");
  setRadio("videoMode", video.mode || "unlimited");
  el.gameMinutes.value = game.daily_minutes ?? 60;
  el.videoMinutes.value = video.daily_minutes ?? 45;
  el.gameMinutes.disabled = game.mode !== "limit";
  el.videoMinutes.disabled = video.mode !== "limit";

  const rules = policy.time_windows || [];
  if (!rules.length) {
    el.ruleList.innerHTML = `<div class="empty">暂无时间段限制（全天可上网，仍受上方每日时长约束）。</div>`;
  } else {
    el.ruleList.innerHTML = rules
      .map((r) => {
        const days =
          DAY_LABELS.filter(([k]) => r.days?.[k]).map(([, l]) => `周${l}`).join("、") ||
          "无";
        return `<div class="rule" data-key="${esc(r.key)}">
          <div>
            <div><strong>${esc(r.name || "未命名")}</strong></div>
            <div class="meta">
              <span>${esc(r.start_time)} – ${esc(r.end_time)}</span>
              <span>${esc(days)}</span>
            </div>
          </div>
          <div class="rule-actions">
            <button type="button" class="btn" data-edit="${esc(r.key)}" ${r.system ? "disabled" : ""}>编辑</button>
            <button type="button" class="btn danger" data-del="${esc(r.key)}" ${r.system ? "disabled" : ""}>删除</button>
          </div>
        </div>`;
      })
      .join("");
  }
}

async function loadPolicy() {
  if (!state.selectedMac) return;
  const device = state.devices.find((d) => d.mac === state.selectedMac);
  el.selectedName.textContent = device ? device.name : state.selectedMac;
  el.policyPanel.hidden = false;
  el.policyPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  el.ruleList.textContent = "加载中…";
  el.usageTotal.textContent = "…";
  el.usageApps.textContent = "加载中…";
  const { policy } = await api(`/api/policy?mac=${encodeURIComponent(state.selectedMac)}`);
  fillPolicyForm(policy);
}

async function saveDuration() {
  if (!state.selectedMac) return;
  const mode = getRadio("durationMode") || "unlimited";
  const minutes = Number(el.durationMinutes.value);
  if (mode === "limit" && (!Number.isFinite(minutes) || minutes < 0)) {
    alert("请填写有效的每日分钟数");
    return;
  }
  if (!window.confirm("确认将「设备允许上网时长」写入路由器？")) return;
  try {
    await api("/api/policy/duration", {
      method: "PUT",
      body: JSON.stringify({
        mac: state.selectedMac,
        unlimited: mode === "unlimited",
        daily_minutes: mode === "limit" ? minutes : null,
        confirm: true,
      }),
    });
    await loadPolicy();
    alert("上网时长已保存");
  } catch (err) {
    alert(`保存失败：${err.message}`);
  }
}

async function saveApps() {
  if (!state.selectedMac) return;
  const gameMode = getRadio("gameMode") || "unlimited";
  const videoMode = getRadio("videoMode") || "unlimited";
  const gameMinutes = Number(el.gameMinutes.value);
  const videoMinutes = Number(el.videoMinutes.value);
  if (gameMode === "limit" && (!Number.isFinite(gameMinutes) || gameMinutes < 0)) {
    alert("请填写游戏每日分钟数");
    return;
  }
  if (videoMode === "limit" && (!Number.isFinite(videoMinutes) || videoMinutes < 0)) {
    alert("请填写视频直播每日分钟数");
    return;
  }
  if (!window.confirm("确认将「游戏 / 视频直播」应用控制写入路由器？")) return;
  try {
    await api("/api/policy/apps", {
      method: "PUT",
      body: JSON.stringify({
        mac: state.selectedMac,
        confirm: true,
        game: {
          mode: gameMode,
          daily_minutes: gameMode === "limit" ? gameMinutes : null,
        },
        video: {
          mode: videoMode,
          daily_minutes: videoMode === "limit" ? videoMinutes : null,
        },
      }),
    });
    await loadPolicy();
    alert("应用控制已保存");
  } catch (err) {
    alert(`保存失败：${err.message}`);
  }
}

function openCreate() {
  state.editingKey = null;
  el.dialogTitle.textContent = "新增上网时间段";
  el.form.name.value = "允许上网时段";
  el.form.start_time.value = "08:00";
  el.form.end_time.value = "22:00";
  initDays({
    mon: true,
    tue: true,
    wed: true,
    thu: true,
    fri: true,
    sat: true,
    sun: true,
  });
  el.dialog.showModal();
}

function openEdit(key) {
  const rule = (state.policy?.time_windows || []).find((r) => r.key === key);
  if (!rule) return;
  state.editingKey = key;
  el.dialogTitle.textContent = "修改上网时间段";
  el.form.name.value = rule.name || "";
  el.form.start_time.value = rule.start_time || "00:00";
  el.form.end_time.value = rule.end_time || "23:59";
  initDays(rule.days || {});
  el.dialog.showModal();
}

function collectForm() {
  const days = {};
  for (const [key] of DAY_LABELS) {
    days[key] = Boolean(el.form.querySelector(`[name="day_${key}"]`)?.checked);
  }
  return {
    name: el.form.name.value.trim(),
    mac: state.selectedMac,
    start_time: el.form.start_time.value,
    end_time: el.form.end_time.value,
    days,
    confirm: true,
  };
}

async function saveRule(ev) {
  ev.preventDefault();
  if (!state.selectedMac) return;
  if (!window.confirm("确认将此时间段写入路由器？")) return;
  const payload = collectForm();
  try {
    if (state.editingKey) {
      await api(`/api/time-rules/${encodeURIComponent(state.editingKey)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
    } else {
      await api("/api/time-rules", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    }
    el.dialog.close();
    await loadPolicy();
  } catch (err) {
    alert(`保存失败：${err.message}`);
  }
}

async function deleteRule(key) {
  if (!window.confirm("确认删除该时间段？")) return;
  try {
    await api(`/api/time-rules/${encodeURIComponent(key)}`, {
      method: "DELETE",
      body: JSON.stringify({ confirm: true }),
    });
    await loadPolicy();
  } catch (err) {
    alert(`删除失败：${err.message}`);
  }
}

document.getElementById("btnRefresh").addEventListener("click", async () => {
  try {
    await loadStatus();
    await loadDevices();
    if (state.selectedMac) await loadPolicy();
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById("btnAddRule").addEventListener("click", openCreate);
document.getElementById("btnCancelDialog").addEventListener("click", () => el.dialog.close());
document.getElementById("btnSaveDuration").addEventListener("click", saveDuration);
document.getElementById("btnSaveApps").addEventListener("click", saveApps);
el.form.addEventListener("submit", saveRule);

document.querySelectorAll('input[name="durationMode"]').forEach((n) => {
  n.addEventListener("change", () => {
    el.durationMinutes.disabled = getRadio("durationMode") !== "limit";
  });
});
document.querySelectorAll('input[name="gameMode"]').forEach((n) => {
  n.addEventListener("change", () => {
    el.gameMinutes.disabled = getRadio("gameMode") !== "limit";
  });
});
document.querySelectorAll('input[name="videoMode"]').forEach((n) => {
  n.addEventListener("change", () => {
    el.videoMinutes.disabled = getRadio("videoMode") !== "limit";
  });
});

el.deviceList.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("[data-select]");
  const row = ev.target.closest("[data-mac]");
  const mac = btn?.dataset.select || row?.dataset.mac;
  if (!mac) return;
  state.selectedMac = mac;
  try {
    await loadDevices();
    await loadPolicy();
  } catch (err) {
    el.policyPanel.hidden = false;
    el.ruleList.innerHTML = `<div class="empty">加载策略失败：${esc(err.message)}</div>`;
    alert(`加载策略失败：${err.message}`);
  }
});

el.ruleList.addEventListener("click", (ev) => {
  const edit = ev.target.closest("[data-edit]");
  const del = ev.target.closest("[data-del]");
  if (edit) openEdit(edit.dataset.edit);
  if (del) deleteRule(del.dataset.del);
});

initDays();
(async () => {
  try {
    await loadStatus();
    await loadDevices();
  } catch (err) {
    el.statusBox.textContent = `启动失败：${err.message}`;
  }
})();
