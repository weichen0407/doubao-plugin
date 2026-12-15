# DESIGN.md（本项目 UI 设计契约）

设计规范来源：[豆包设计指南](.agents/skills/doubao-plugin-creator/references/guides/ui-design.md)。改界面前先读本文件。

## 本项目设计约定

- **界面形态**：`Workbench Takeover`（自定义首页），不启用 Overlay。
- **工作台首页版心**：M-Size `1000px`，左右边距 `40px`，顶部 `24px`。
- **工作台首页标题**：居左（单行标题 + 右侧操作按钮），标题下距内容区 `28px`，底部为宿主输入框预留 `148px`。
- **品牌强调色**：沿用豆包强调色 `#0066FF`（深色 `#378DFF`），不引入自有品牌色；核心结构元素只用豆包系统颜色。
- **状态色**：完成 `#34C759`、运行中 强调色、待跑 次要文字色、失败 `#FF3B30`，一律用描边胶囊呈现，不用实心底色。
- **字号**：18 / 16 / 14 / 12 四档，仅 400 与 500 两档字重。
- **圆角**：卡片与按钮 12px，小控件与胶囊 6px / 全圆角。
- **窄屏（≤880px）**：指标卡两列，表格收成「课题 + 状态」两列。
- **数据诚实性**：未接入服务时展示示例数据并在右上角标注「示例数据」；同步失败保留上一帧并标注「同步失败」，不伪造数据。

## 技术备忘

- 宿主 CSP 禁 `eval`，`@modelcontextprotocol/ext-apps` 依赖的 zod 会在加载时 `new Function('')` 探测，必然留下 CSP 告警；因此首页**手写 `ui/initialize` 握手并显式应答宿主 ping**，产物约 10 KB。
- 页面禁用 `localStorage` 持久化、`alert/confirm`、`window.open`、相对 `fetch()`；取数走宿主 `doubao/callServerTool`。

本文件不进入上传包。
