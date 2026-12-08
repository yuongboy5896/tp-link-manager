# Home Assistant 集成

本仓库提供自定义集成 `custom_components/tplink_manager`，可在 Home Assistant 中管理 TL-7DR7270：

- 设备在线状态 / IP
- 今日总在线时长（分钟）及应用用量属性
- 设备每日上网时长（不限制 / 限时）
- 游戏、视频直播：不限制 / 每日限时 / 禁止
- 服务调用与自动化

集成通过局域网直连路由器（`stok` + `/ds`），**不依赖**本机 Node 网页服务。

## 安装

### 方式 A：复制到 HA `config`

1. 将整个目录复制到 Home Assistant 配置目录：

```text
<config>/custom_components/tplink_manager/
```

来源：本仓库的 `custom_components/tplink_manager/`。

2. 重启 Home Assistant。
3. 设置 → 设备与服务 → 添加集成 → 搜索 **TP-Link Manager**。
4. 填写：
   - 路由器 IP（默认 `192.168.0.1`）
   - 管理密码
   - 刷新间隔（秒，默认 60）

### 方式 B：Samba / Studio Code Server

在 HA 主机上打开 `config/custom_components`，粘贴 `tplink_manager` 文件夹后重启。

## 实体说明（每台设备）

| 类型 | 名称 | 作用 |
|------|------|------|
| sensor | 在线状态 / 设备类型 / IP / 今日在线时长 / 策略摘要 | 只读状态；「在线状态」「设备类型」按终端类型显示图标/图片；「今日在线时长」单位为分钟，属性含 `apps` / `top_apps` |
| select | 上网时长模式 | `unlimited` / `limit` |
| number | 每日上网分钟 | 写入时长限制（≤0 视为不限制） |
| switch | 启用上网时长限制 | 开=限时，关=不限制 |
| select | 游戏模式 / 视频直播模式 | `unlimited` / `limit` / `forbid` |
| number | 游戏每日分钟 / 视频直播每日分钟 | 限时分钟数 |
| button | 刷新路由器数据 | 立即拉取 |

更新本集成后请在 HA 中「重新加载」或重启一次，以便注册设备图标静态资源。

### 集成图标不显示？

HA 设备/集成列表里的图标默认请求：

`https://brands.home-assistant.io/tplink_manager/icon.png`

这是官方 brands CDN。自定义集成在未收录前会 404。

**正确改法（HA ≥ 2026.3）：** 把图标放进集成目录的 `brand/`（不要改 CDN 链接）：

```text
custom_components/tplink_manager/brand/
  icon.png
  icon@2x.png
  logo.png
  logo@2x.png
```

本仓库已包含这些文件。复制/更新集成后，**重新加载集成或重启 HA**，本地 `brand/` 会优先于 CDN。

HA 2026.3 之前的版本仍依赖 brands 仓库收录；可临时忽略集成级 logo，实体仍可用 MDI / 设备类型 SVG。

## 服务

### `tplink_manager.set_online_duration`

```yaml
service: tplink_manager.set_online_duration
data:
  mac: "AA-BB-CC-11-22-33"
  mode: limit          # unlimited | limit
  daily_minutes: 120
```

### `tplink_manager.set_app_control`

```yaml
service: tplink_manager.set_app_control
data:
  mac: "AA-BB-CC-11-22-33"
  game_mode: limit       # unlimited | limit | forbid
  game_minutes: 60
  video_mode: forbid
```

### `tplink_manager.refresh`

立即刷新。

## 自动化示例

晚上 21:00 限制某设备上网 60 分钟，并禁止游戏：

```yaml
alias: 孩子设备晚间限制
trigger:
  - platform: time
    at: "21:00:00"
action:
  - service: tplink_manager.set_online_duration
    data:
      mac: "AA-BB-CC-11-22-33"
      mode: limit
      daily_minutes: 60
  - service: tplink_manager.set_app_control
    data:
      mac: "AA-BB-CC-11-22-33"
      game_mode: forbid
      video_mode: limit
      video_minutes: 30
```

## 可选：用本机 Node API（REST）

若 HA 与本机网页服务在同一局域网，也可在 `configuration.yaml` 使用 REST（需先 `npm start`）：

```yaml
rest_command:
  tplink_set_duration:
    url: "http://<电脑IP>:8787/api/policy/duration"
    method: PUT
    content_type: "application/json"
    payload: '{"mac":"{{ mac }}","unlimited":{{ unlimited }},"daily_minutes":{{ minutes }},"confirm":true}'
```

更推荐使用上面的自定义集成（直连路由器、实体更完整）。

## 注意

- HA 主机必须能访问路由器管理地址（同网段）。
- 写操作会修改路由器行为管理规则，建议先在网页端确认策略。
- 密码保存在 HA 配置条目中，不会写入本仓库示例。
