# TP-Link TL-7DR7270 设备与上网时间管理

本地网页应用：读取路由器下挂设备，查看/新增/修改/删除「上网时间」规则。在本机启动服务后用浏览器访问，密码只放在本地 `config.json`，不会写入代码或示例文件。

## 环境

- Windows
- Node.js 18+（已用系统自带 `fetch`，无需 `npm install`）

## 配置

1. 复制示例配置：

```powershell
copy config.example.json config.json
```

2. 用编辑器打开 `config.json`，填写：

| 字段 | 说明 |
|------|------|
| `router_host` | 路由器地址，默认 `192.168.0.1` |
| `router_password` | 路由器管理密码（仅本地保存） |
| `listen_host` / `listen_port` | 本机网页监听地址，默认 `127.0.0.1:8787` |
| `mock` | `true` 时强制使用本地假数据；密码未填写时也会自动走 mock |

**请勿把真实密码提交到 Git，或粘贴到聊天里。** `config.json` 已在 `.gitignore` 中忽略。

## 启动

```powershell
cd C:\Users\yaoyao\Desktop\tp-link
npm start
```

强制 mock（即使已填密码）：

```powershell
npm run start:mock
```

浏览器打开：http://127.0.0.1:8787/

## 功能

- 设备列表：名称、IP、MAC、在线/离线、有线/无线等
- **今日用量显示**：总在线时长 + 各应用在线时长（来自路由器行为统计）
- **设备允许上网时长**：每日累计分钟数（或不限制）
- **应用控制**：游戏、视频直播 — 不限制 / 每日限时 / 禁止
- 允许上网时间段（可选）：按星期与起止时间
- 写操作需在界面二次确认（`confirm`），降低误改风险
- 服务端不打印、不把密码返回给前端

## 模式说明

| 模式 | 何时启用 | 行为 |
|------|----------|------|
| mock | 无 `config.json`、密码仍是占位符、`mock: true`、或 `--mock` | 使用内置假设备/规则，可完整自测 UI |
| live | 已创建 `config.json` 且填写真实密码，且 `mock` 不为 true | 调用路由器 Web 接口（`stok` + `/ds`） |

填好密码并重启服务后，右上角状态会显示「真机模式」。

## 协议要点（本机逆向）

- 产品页确认：`TL-7DR7270`，接口风格为 TP-Link `stok` + `/ds`
- 登录前 `get_encrypt_info`；本机实测 `encrypt_type` 含 `"3"`，密码字段为 `md5(明文 + ":" + nonce)`
- 设备：`hosts_info` 的 `online_host` / `offline_host`
- 策略：本机固件走「行为管理」`behave_manage`
  - 今日用量：`get_today_stat_data`（`online_time` 按小时分钟累加，`apps_time` 映射 `app_list`）
  - 设备时长：`rule.limit`（周一到周日分钟数，`-1` 不限制）
  - 应用时长：`app_rule`（`app_type` `112`=游戏，`104`=视频直播）
  - 禁止应用：`rule.forbid_app_type`
  - 允许时间段：`time_mngt` + `rule.time`

## Home Assistant

自定义集成见 `custom_components/tplink_manager/`，安装与自动化示例见 [HOMEASSISTANT.md](./HOMEASSISTANT.md)。

可在 HA 中：查看设备在线状态与今日在线时长（含应用用量属性）、设置每日上网时长、控制游戏/视频直播（限时或禁止）。

## 目录

```
config.example.json   # 配置模板（无真实密码）
config.json           # 你本地创建（勿提交）
src/server.js         # 本地 HTTP 服务
src/router-client.js  # 真实路由器客户端
src/mock-store.js     # mock 数据
public/               # 网页界面
custom_components/    # Home Assistant 自定义集成
HOMEASSISTANT.md      # HA 安装与用法
```

## 注意

- 仅建议在可信局域网使用，监听默认绑定 `127.0.0.1`
- 修改规则前请先在界面查看现有规则，避免覆盖你仍需保留的时段
- 真机验证依赖你本地填好的密码；未填时请用 mock 自测

## 许可证

本项目以 [MIT License](./LICENSE) 发布。
