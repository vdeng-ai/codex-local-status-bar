<img src="icons/logo.svg" width="96" height="96" alt="Codex Local Status Bar 项目 Logo">

# Codex Local Status Bar

> 一个轻量的 GNOME Shell 扩展，在顶栏展示 Codex 和可选的 Antigravity（AGY）本地配额快照。

[English](README.md)

```text
[配额图标]  Codex 5h 88% / 7d 83% 1/2
```

## 特点

- 顶栏支持多个独立配额池（例如 Codex 与 GPT Reserve）：存在多个池时默认逐组轮播，悬停或打开弹出菜单时自动暂停，也可切换为并排显示
- 弹出菜单中在 Codex（含 GPT Reserve）与 AGY 配额池标题前显示对应官方图标，并在弹窗内精简重复的 `AGY ` 前缀（顶栏文字保持不变）
- 显示每个池的剩余百分比、重置时间、数据更新时间
- 优先读取 `~/.codex/logs_*.sqlite` 中 Codex 已经记录的 response headers
- `~/.codex/sessions/**/*.jsonl` 作为自动 fallback（也支持 `$CODEX_HOME/sessions`）
- 不读取 `~/.codex/auth.json`
- 不处理 access token / refresh token / cookie / API key
- 不请求 OpenAI、ChatGPT 或第三方接口
- 使用异步 Gio 分块读取和增量解析，避免大文件阻塞 GNOME Shell
- 会话解析在扩展管理的独立 GJS 子进程中进行并保留增量缓存；禁用扩展或取消读取时结束子进程
- 使用目录变化通知缓存文件信息，未变化时不重复扫描历史目录
- 按各窗口的配额事件时间合并数据；未知重置时间不隐藏有效配额
- 弹出菜单区分暂无数据、读取失败和成功回退
- 顶栏位置可选 **Left / Right**
- 字号可选 **12–32 px**，使用数字步进控件
- 支持开关 **多配额池轮播（Rotate quota pools）** 及 **3 / 5 / 10 / 15 秒** 轮播间隔；关闭时恢复 `|` 分隔并排显示
- Codex 本地刷新间隔可选 **15 / 30 / 60 / 120 秒**
- Codex 和 AGY 可以分别设置每日暂停时段
- 支持手动刷新
- GNOME 原生 Preferences 设置界面
- 无 telemetry、analytics、独立后台 daemon；GJS 子进程随扩展结束，`sqlite3` 仅作为可选的只读本地日志读取工具

## 工作原理

新版 Codex 会把较新的 quota 信息写在 HTTP response headers 中，同时这些 headers 又会进入本机 `logs_*.sqlite`。session JSONL 仍然保留较旧/会话级 snapshot。因此扩展现在使用两层本地数据源：

```text
~/.codex/logs_*.sqlite ── sqlite3 -readonly ──┐
                                             ├─ 多配额池 parser ── GNOME 顶栏
~/.codex/sessions/**/*.jsonl ── 异步 fallback ┘
```

正常 Codex 配额池与 `base_model_inference / gpt-reserve` 会分别显示，不再互相覆盖。

因此不需要复用 Codex 登录态，也不需要自行刷新 OAuth token 或调用私有 backend API。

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

脚本把额度写到 `${XDG_CACHE_HOME:-$HOME/.cache}/codex-local-status-bar/agy-quota.json`。扩展自动读取该文件的间隔至少为 15 分钟。关闭 `agy` 后，顶栏继续显示上次快照，已过重置时间的数值显示为待更新。

要停用采集，从 `statusLine` 移除这个脚本。要隐藏旧快照，删除缓存文件并点击 **Refresh local data**。

## 设置

默认配置：

- 位置：Right
- 字号：14 px
- 多配额池轮播：开启（单池时保持简洁显示；多池时逐组显示并附带页码如 `1/2`，悬停或打开菜单时暂停）
- 轮播间隔：5 秒（可选 3 / 5 / 10 / 15 秒）
- Codex 刷新间隔为 30 秒。
- Codex 和 AGY 各有暂停开关及开始、结束时间。默认按 GNOME 本地时间每天 **22:00–08:30** 暂停。输入格式为 `HH:MM`，从开始时刻暂停，到结束时刻恢复。开始和结束相同则全天可自动刷新。暂停期间仍可点击 **Refresh local data** 手动读取。

打开设置：

```bash
gnome-extensions prefs codex-local-status-bar@vdeng-ai.github.io
```

## 环境要求

- GNOME Shell 46–50
- 主要测试环境：Ubuntu 24.04 / GNOME Shell 46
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

从 GitHub Releases 下载最新：

```text
codex-local-status-bar@vdeng-ai.github.io.shell-extension.zip
```

安装：

```bash
gnome-extensions disable codex-local-status-bar@vdeng-ai.github.io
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
