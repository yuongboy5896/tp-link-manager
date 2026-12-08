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
  rules: [],
  editingKey: null,
};

const el = {
  statusBox: document.getElementById("statusBox"),
  deviceList: document.getElementById("deviceList"),
  rulePanel: document.getElementById("rulePanel"),
  selectedName: document.getElementById("selectedName"),
  ruleList: document.getElementById("ruleList"),
  dialog: document.getElementById("ruleDialog"),
  form: document.getElementById("ruleForm"),
  dialogTitle: document.getElementById("dialogTitle"),
  dayChecks: document.getElementById("dayChecks"),
};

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
      return `<div class="device ${active}" data-mac="${esc(d.mac)}">
        <div>
          <div><strong>${esc(d.name)}</strong>
            <span class="badge ${d.online ? "on" : "off"}">${d.online ? "在线" : "离线"}</span>
          </div>
          <div class="meta">
            <span>IP ${esc(d.ip || "-")}</span>
            <span>MAC ${esc(d.mac)}</span>
            <span>${esc(d.type_label || "")}</span>
          </div>
        </div>
        <button type="button" class="btn" data-select="${esc(d.mac)}">管理时段</button>
      </div>`;
    })
    .join("");
}

async function loadRules() {
  if (!state.selectedMac) return;
  const device = state.devices.find((d) => d.mac === state.selectedMac);
  el.selectedName.textContent = device ? device.name : state.selectedMac;
  el.rulePanel.hidden = false;
  el.rulePanel.scrollIntoView({ behavior: "smooth", block: "start" });
  el.ruleList.textContent = "加载中…";
  const { rules } = await api(`/api/time-rules?mac=${encodeURIComponent(state.selectedMac)}`);
  state.rules = rules;
  if (!rules.length) {
    el.ruleList.innerHTML = `<div class="empty">该设备暂无上网时间规则。可点击右上角「新增规则」添加（对应路由器「行为管理」中的允许上网时段）。</div>`;
    return;
  }
  el.ruleList.innerHTML = rules
    .map((r) => {
      const days = DAY_LABELS.filter(([k]) => r.days?.[k]).map(([, l]) => `周${l}`).join("、") || "无";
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

function openCreate() {
  state.editingKey = null;
  el.dialogTitle.textContent = "新增上网时间";
  el.form.name.value = "上网时段";
  el.form.start_time.value = "21:00";
  el.form.end_time.value = "07:00";
  initDays({ mon: true, tue: true, wed: true, thu: true, fri: true, sat: false, sun: false });
  el.dialog.showModal();
}

function openEdit(key) {
  const rule = state.rules.find((r) => r.key === key);
  if (!rule) return;
  state.editingKey = key;
  el.dialogTitle.textContent = "修改上网时间";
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
  if (!window.confirm("确认将此上网时间规则写入路由器？（mock 模式下仅写入本地假数据）")) {
    return;
  }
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
    await loadRules();
  } catch (err) {
    alert(`保存失败：${err.message}`);
  }
}

async function deleteRule(key) {
  if (!window.confirm("确认删除该上网时间规则？此操作可能影响设备上网。")) return;
  try {
    await api(`/api/time-rules/${encodeURIComponent(key)}`, {
      method: "DELETE",
      body: JSON.stringify({ confirm: true }),
    });
    await loadRules();
  } catch (err) {
    alert(`删除失败：${err.message}`);
  }
}

document.getElementById("btnRefresh").addEventListener("click", async () => {
  try {
    await loadStatus();
    await loadDevices();
    if (state.selectedMac) await loadRules();
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById("btnAddRule").addEventListener("click", openCreate);
document.getElementById("btnCancelDialog").addEventListener("click", () => el.dialog.close());
el.form.addEventListener("submit", saveRule);

el.deviceList.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("[data-select]");
  const row = ev.target.closest("[data-mac]");
  const mac = btn?.dataset.select || row?.dataset.mac;
  if (!mac) return;
  state.selectedMac = mac;
  try {
    await loadDevices();
    await loadRules();
  } catch (err) {
    el.rulePanel.hidden = false;
    el.rulePanel.scrollIntoView({ behavior: "smooth", block: "start" });
    el.ruleList.innerHTML = `<div class="empty">加载时段失败：${esc(err.message)}</div>`;
    alert(`管理时段失败：${err.message}`);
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
