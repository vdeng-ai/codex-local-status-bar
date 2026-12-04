# 项目视觉标识

设计名称：Dual Arcs（双环轨道配额）。

外圈与内圈双环轨道配合中心圆点，呼应 `5h / 7d` 双配额窗口与 `Codex + AGY` 多配额池本地监控语义。项目主标识为独立几何设计，与 OpenAI / ChatGPT 及 Google / Antigravity 官方标识区分；官方品牌图标仅在鼠标点击展开的弹窗详情中用于区分各自对应的本地数据源。

## 素材

- [彩色 SVG](../../icons/logo.svg)：项目文档与宣传使用，深海蓝 `#102d4f` + 青绿 `#00a08b`，透明背景。
- [深色背景 SVG](../../icons/logo-dark.svg)：浅灰 `#e3eaf4` + 青绿 `#39d5bc`，适合深色背景。
- [顶栏 SVG](../../icons/quota-mark.svg)：GNOME 顶栏使用，单色 `#cdd6f4`，`32 × 32` viewBox，在现有 `16 × 16 px` 区域显示。
- [512px 透明 PNG](logo.png)：彩色 SVG 的确定性导出。
- [实际尺寸预览](preview.png)：浅色、深色背景、16 / 24 / 32 px 顶栏单色图标与弹窗来源图标预览。
- 弹窗数据源图标（仅用于弹出菜单标题左侧区分本地数据来源）：
  - [Codex / OpenAI 图标](../../icons/codex.svg)：OpenAI 六瓣结矢量标（`#10a37f`），用于标识 Codex 与 GPT Reserve 等 Codex 本地配额池。
  - [AGY / Antigravity 图标](../../icons/agy.svg)：基于 Google Antigravity 官方矢量路径与 Google 四色渐变重建的纯矢量 SVG，用于标识 AGY 本地配额池。

## 制作与版权说明

- 更新日期：2026-12-04。
- 主标识制作：纯手工编写的简洁几何 SVG（无外部网络依赖或位图原稿），并通过本机 `librsvg` + `cairo` 确定性导出 `logo.png` 与 `preview.png`；运行时仅加载本地 SVG，不产生任何网络请求。
- 许可与商标：项目原创主标识（`logo.svg`、`logo-dark.svg`、`quota-mark.svg` 及导出 PNG）随项目按 MIT 许可证提供。`icons/codex.svg` 与 `icons/agy.svg` 分别为 OpenAI 与 Google Antigravity 的品牌标识，仅作本地数据源指代展示；OpenAI、ChatGPT、Codex 为 OpenAI 商标，Google 与 Antigravity 为 Google LLC 商标。
