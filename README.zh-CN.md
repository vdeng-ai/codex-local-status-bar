<img src="icons/logo.svg" width="64" height="64" alt="Codex Local Status Bar 项目 Logo">

# Codex Local Status Bar

直接在 Linux 的 **GNOME Shell 顶栏**查看 **OpenAI Codex 剩余配额**。支持 Codex CLI 和 Codex App 的 5 小时和每周配额，点击即可查看重置时间。也可以显示 Antigravity CLI 配额。

**轻量本地读取，额外 API 请求为 0，无需读取登录凭据。**

[下载最新版](https://github.com/vdeng-ai/codex-local-status-bar/releases/latest) · [安装](#安装) · [English](README.md)

![GNOME 顶栏和配额弹窗，展示 Codex、GPT Reserve 和 Antigravity Gemini 示例配额](docs/gnome-quota.png)

*图中配额为示例。*

## 特点

- **独立配额池。** Codex、GPT Reserve 和可选的 Antigravity 各自显示剩余配额，顶栏支持轮播和并排显示。
- **点击查看重置时间。** 弹窗显示剩余百分比、重置时间和快照更新时间。
- **低开销刷新。** GJS 子进程增量解析会话中的新记录，刷新时复用现有的顶栏和弹窗组件。支持定时暂停和手动刷新。

## 环境要求

- Ubuntu 24.04 / GNOME Shell 46 为主要测试环境。扩展声明兼容 GNOME Shell 47–50。
- 支持 GioUnix 的 `gjs` 命令（Ubuntu 24.04 的 GJS/GLib 软件包已提供）
- 使用 Codex CLI / Codex App 可显示 Codex 额度。配置 Antigravity CLI 状态栏后可显示 AGY 额度。
- 推荐安装 `sqlite3` 以读取更新更及时的 `logs_*.sqlite`；没有时会自动回退到 session JSONL

检查：

```bash
gnome-shell --version
command -v sqlite3
find ~/.codex -maxdepth 1 -type f -name 'logs_*.sqlite' -print
find ~/.codex/sessions -type f -name '*.jsonl' | head
```

## 安装

### GitHub Release

从 [GitHub Releases](https://github.com/vdeng-ai/codex-local-status-bar/releases/latest) 下载最新版 `codex-local-status-bar@vdeng-ai.github.io.shell-extension.zip`。如果是升级，先运行 `gnome-extensions disable codex-local-status-bar@vdeng-ai.github.io` 停用已安装的扩展。

```bash
gnome-extensions install --force \
  codex-local-status-bar@vdeng-ai.github.io.shell-extension.zip
```

然后正常 **注销 → 重新登录**，必要时手动启用：

```bash
gnome-extensions enable codex-local-status-bar@vdeng-ai.github.io
```

### 源码安装

```bash
git clone https://github.com/vdeng-ai/codex-local-status-bar.git
cd codex-local-status-bar
bash install.sh
```

安装器会先准备并校验文件，再停用旧版本；安装完成后保持禁用。保存工作并注销、重新登录，然后执行上面的启用命令。仅禁用/启用不能可靠加载新代码。

桌面故障对应的防护、验证和更新说明见 [桌面稳定性防护](docs/desktop-safety.zh-CN.md)。

> 不建议用 `Alt+F2 → r` 更新本扩展。多个第三方 GNOME 扩展同时存在时，原地重启 Shell 可能卡住。

如果顶栏能帮你快速掌握配额，欢迎在 GitHub 点个 **Star**。

## 工作原理

扩展读取 Codex 已保存到本机响应日志或会话历史里的配额字段，默认使用 `~/.codex`，也支持 `$CODEX_HOME`。可选的 Antigravity 导出脚本将 CLI 状态栏提供的配额保存到本地缓存。

```text
~/.codex/logs_*.sqlite ───── SQLite 只读 ──┐
                                         ├─ 配额解析 ── GNOME 顶栏
~/.codex/sessions/**/*.jsonl ── 增量解析 ──┘
```

每个配额窗口采用本机保存的最新数值。Codex App 可能在快照落盘前就显示新配额，可以在弹窗里查看快照更新时间。[安全与隐私模型](SECURITY.md)

## 启用 AGY 配额

安装扩展后，把下面的配置合并到 `~/.gemini/antigravity-cli/settings.json`，然后正常启动 `agy`。示例路径适用于按用户安装的 GNOME 扩展。如果已有自定义状态栏命令，请把同一份 stdin JSON 同时传给两个脚本。 [Antigravity 状态栏文档](https://antigravity.google/docs/cli/statusline/)

```json
{
  "statusLine": {
    "type": "command",
    "command": "gjs -m \"${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/codex-local-status-bar@vdeng-ai.github.io/lib/agy-statusline.js\"",
    "stack_with_default": true
  }
}
```

脚本把配额写到 `${XDG_CACHE_HOME:-$HOME/.cache}/codex-local-status-bar/agy-quota.json`。同一配额的 5 小时和每周窗口合并为一组，例如 `AGY 3p` 或 `AGY Gemini`。独立配额项各自成组。

扩展自动读取该文件的间隔至少为 15 分钟。点击 **Refresh local data** 可手动读取。关闭 `agy` 后，扩展保留上次快照，已过重置时间的配额显示为待更新。

要停用采集，从 `statusLine` 移除这个脚本。要隐藏旧快照，删除缓存文件并点击 **Refresh local data**。

## 设置

默认配置：

- 顶栏位置默认 **Right**，可切换为 **Left**。
- 字号默认 **14 px**，可在 12–32 px 之间调整。
- **Rotate quota pools** 默认开启。多个配额池每 5 秒轮播一次，显示 `1/2` 等页码，悬停或打开弹窗时暂停。关闭轮播后，配额池并排显示。轮播间隔可选 3 / 5 / 10 / 15 秒。
- Codex 刷新间隔默认 30 秒，可选 15 / 30 / 60 / 120 秒。
- Codex 和 AGY 的自动刷新暂停默认开启，均为本地时间 **22:00–08:30**。两个来源可分别设置开关和起止时间，格式为 `HH:MM`。两个时间相同则全天可自动刷新。暂停期间仍可点击 **Refresh local data** 手动读取。

打开设置：

```bash
gnome-extensions prefs codex-local-status-bar@vdeng-ai.github.io
```

## 从早期开发版升级

早期本地测试版 UUID 为：

```text
codex-local-status-bar@vdeng.local
```

现在公开发行 UUID 固定为：

```text
codex-local-status-bar@vdeng-ai.github.io
```

`install.sh` 会自动迁移旧 UUID。升级时会保留位置、字号和 Codex 刷新间隔设置。

## 开发与测试

```bash
npm test
npm run check
npm run smoke:reader
npm run smoke:gnome
```

`smoke:gnome` 会启动一个隔离的 nested GNOME Shell，不会直接修改主桌面，用来验证扩展是否能达到：

```text
State: ACTIVE
```

测试还会阻止运行时代码意外加入：

- HTTP/HTTPS
- `fetch()` / libsoup
- `auth.json`
- OAuth/token 处理
- GNOME Shell 同步文件 I/O

## GNOME Extensions 商店

计划提交到 [extensions.gnome.org](https://extensions.gnome.org/)。目前项目已经按 GNOME 审核方向处理了：

- `enable()` / `disable()` 生命周期
- 异步文件 I/O
- 原生 GSettings / Preferences
- 无 telemetry
- 不捆绑任何二进制；本机 `sqlite3` 仅作为可选只读工具

在正式通过审核前，以 GitHub Releases 为主要分发渠道。

## 安全模型

详见 [SECURITY.md](SECURITY.md)。

扩展读取 Codex 本地日志中的配额和可选的 AGY 配额快照。AGY 脚本只保存官方 CLI 状态栏提供的配额字段，扩展和脚本的读写均在本机完成。

## 致谢

顶栏交互参考：[`ondrejbecva/codex-claude-status-bar`](https://github.com/ondrejbecva/codex-claude-status-bar)

本地 session 数据架构参考：[`Almighty-Shogun/codex-gnome-extension`](https://github.com/Almighty-Shogun/codex-gnome-extension)

## 免责声明

本项目为非官方独立项目，与 OpenAI 或 Google 无隶属或背书关系。OpenAI、ChatGPT 和 Codex 为 OpenAI 的商标；Google 和 Antigravity 为 Google LLC 的商标。

项目使用独立设计的「双环轨道配额」作为项目与 GNOME 顶栏主标识；OpenAI 与 Antigravity 官方图标仅用于鼠标点击展开的弹窗详情中标识对应的本地数据源。素材与视觉说明见[项目视觉标识](docs/branding/README.md)。

## License

[MIT](LICENSE)
