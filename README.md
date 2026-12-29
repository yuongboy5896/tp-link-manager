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

## CLI（无交互）

编码代理与脚本请用 CLI，不要依赖网页确认框。结构为 `resource + verb`，每个输入都能用 flag 表达。根命令 `--help` 只列出资源；子命令各自带 `--help` 与 Examples。

```powershell
npm run cli -- --help
npm run cli -- status --mock
npm run cli -- device list --mock --json
npm run cli -- device get --mac AA-BB-CC-11-22-33 --mock
npm run cli -- usage get --mac AA-BB-CC-11-22-33 --mock
npm run cli -- policy get --mac AA-BB-CC-11-22-33 --mock
npm run cli -- time-rule list --mock
```

写操作默认不执行。先 `--dry-run` 预览，确认后再加 `--yes`：

```powershell
npm run cli -- policy duration set --mac AA-BB-CC-11-22-33 --minutes 90 --mock --dry-run
npm run cli -- policy duration set --mac AA-BB-CC-11-22-33 --minutes 90 --mock --yes
npm run cli -- policy apps set --mac AA-BB-CC-11-22-33 --game-mode limit --game-minutes 45 --mock --yes
npm run cli -- time-rule create --mac 11-22-33-44-55-66 --name 书房夜间 --start 22:00 --end 07:00 --days mon,tue,wed,thu,fri --mock --yes
```

同一成功写入再执行一次会输出 `already done`，不会重复副作用。默认打印给人看的短文本，并带上 `mac`、分钟数、规则 `key`；加 `--json` 得到机器可读结果。

无 `config.json`、密码仍是占位符、或传入 `--mock` 时走本地假数据。CLI 的 mock 状态写在 `.mock-cli-state.json`（已忽略提交），与网页进程内 mock 分开。密码只从本地 `config.json` 读取，CLI 任何输出都不包含密码。

也可用：`node src/cli.js device list --mock`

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
src/cli.js            # 无交互 CLI（resource + verb）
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
