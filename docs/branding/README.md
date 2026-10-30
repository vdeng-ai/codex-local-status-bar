# 项目视觉标识

设计名称：Local Quota（本地配额）。

终端括号表达本地开发工具，三根递增的柱形表达配额状态。标识与 OpenAI / ChatGPT 的结形图案不采用相同造型。柱形是固定的项目标识，并非实时用量图表。

## 素材

- [彩色 SVG](../../icons/logo.svg)：项目文档与宣传使用，海军蓝 `#102d4f` + 青绿 `#009e8e`，透明背景。
- [深色背景 SVG](../../icons/logo-dark.svg)：浅灰 `#e3eaf4` + 青绿 `#39d5bc`，适合深色背景。
- [顶栏 SVG](../../icons/quota-mark.svg)：GNOME 顶栏使用，单色 `#cdd6f4`，32 × 32 viewBox，在现有 16 × 16 px 区域显示。
- [512px 透明 PNG](logo.png)：彩色 SVG 的确定性导出。
- [实际尺寸预览](preview.png)：浅色、深色背景与 16 / 24 / 32px 图标检查。
- [AI 设计原稿](logo-concept.png)：保存的原始图像生成结果，不用于运行时。

## 生成与制作记录

- 日期：2026-10-30。
- 生成工具：Codex 内置 imagegen（使用 imagegen 技能，非 CLI / API 回退）。
- 输入：项目用途与视觉要求；未输入第三方 Logo 作为参考。
- 制作：根据生成原稿重建简洁的 SVG 几何形状，统一线宽、间距与颜色；运行时仅加载本地 SVG，不增加网络请求或依赖。
- SVG 和导出 PNG 随项目按 MIT 许可证提供。生成记录不构成商标检索或权利保证。

### 原始生成提示词

```text
Use case: logo-brand
Asset type: original project logo for Codex Local Status Bar, an independent GNOME desktop extension that displays local quota status. This is its OWN identity.
Primary request: design ONE beautiful, simple, production-ready geometric emblem: opposing square terminal brackets enclosing THREE chunky vertical quota bars ascending left to right. Brackets imply local code/tooling, bars imply remaining usage.
Composition: square transparent canvas, single isolated centered mark, no text. Very bold uncomplicated geometry, comfortable clear space. Brackets and bars should form a balanced compact silhouette, easy to reconstruct as clean SVG and remain readable at 16px.
Style: flat vector-style professional open-source developer-tool identity. Rounded stroke joins and subtle rounded bar ends. Dark ink navy brackets, rich teal quota bars. No background shape. Consistent visual weights and deliberate open negative space.
Constraints: original design. Absolutely no OpenAI/ChatGPT knot, interlocking loops, sixfold rosettes, hexagonal flower or recognizable existing AI brand. No words, letters, watermarks, shadows, gradients, mockups, board, texture, perspective, or extra dots. Deliver only the emblem on actual transparent background.
```

