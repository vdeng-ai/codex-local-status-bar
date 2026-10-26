# 桌面稳定性防护

2026-10-26 的故障记录指出：周期性的大量会话解析和 UI 组件销毁可能增加 Shell 的垃圾回收压力，并与桌面残留窗口、无法点击的故障时间相关。本项目按这一风险路径增加防护。记录中的具体 libgjs 内部缺陷及历史 GC 时序没有在本仓库重新取证，不能把下列回归测试视作对操作系统缺陷的修复或永不复发的保证。

## 已落实的边界

- **解析进程隔离**：会话 JSONL 解析、目录索引、增量缓存留在独立 GJS 子进程。Shell 导入图测试禁止将解析器重新引入 Shell。
- **复用组件**：配额、颜色、更新时间变化只更新已有标签。配额池或窗口数量变化时才增减必要组件；刷新不再整批销毁顶栏和菜单。最多显示 8 个池、每池 2 个窗口，名称最多 64 个字符。
- **通信限额**：Shell 每次从子进程异步读取最多 16 KiB；没有换行的超大输出也会被拒绝。只接受经过类型、数值范围检查的配额字段，异常、退出或超时后终止并回收子进程。
- **读取时限**：会话 worker 自带 30 秒读取时限；外层每个数据源也有 30 秒看门狗，SQLite 查询另有 15 秒时限。禁用扩展会取消读取、终止 worker、清理定时器、信号和组件；旧读取完成后不能修改重新启用后的 UI。
- **故障退避**：每个故障源分别按 60、120、240、300 秒延迟重试，成功后恢复正常间隔。正常源继续刷新；全部读取失败时保留旧快照并标明错误。手动刷新不会绕过退避。自动刷新不会在慢读取后立即补跑积压的扫描。
- **样式兼容**：移除 `font-feature-settings`、`background-position`，图标背景尺寸使用明确像素值，减少主题解析告警。

这仍是一个运行在 Shell 内的 GNOME 扩展。隔离会话解析并不等于隔离整个扩展；UI 更新、配额摘要合并和 SQLite 配额摘要解析仍在 Shell 中执行。

## 安全更新

源码安装脚本先在同一目录准备完整文件并编译 schema，成功后再停用旧扩展并替换目录。准备失败不影响旧安装；替换失败会恢复旧文件。更新不会自动热启用。

```bash
bash install.sh
```

保存工作，正常注销并重新登录，然后执行：

```bash
gnome-extensions enable codex-local-status-bar@vdeng-ai.github.io
```

仅 disable/enable 不能可靠地加载磁盘上的新 JavaScript 模块。不要为了这次更新执行 `Alt+F2 → r`、替换当前窗口管理器或强制结束 Shell。模块缓存问题可参见 [GNOME 的模块说明](https://gjs.guide/extensions/overview/imports-and-modules.html)及 [GNOME 关于扩展更新缓存的讨论](https://discourse.gnome.org/t/how-to-update-gnome-extensions-via-terminal/7531)。

如果使用 Release zip 更新，也先禁用扩展，再安装 zip，注销登录后再启用。

## 回归验证

```bash
npm test
npm run check
npm run smoke:reader
GNOME_SMOKE_HEADLESS=1 GNOME_SMOKE_LARGE_FIXTURE=1 npm run smoke:gnome
```

最后一项使用约 160 MB 的虚构会话日志和过期的 SQLite 配额，检查实际显示、200 次刷新时组件身份保持不变、设置变更、反复禁用/启用及相关错误日志。独立使用临时 D-Bus、配置、缓存、运行时目录和显示套接字；不执行登录脚本、不加载 Ubuntu 会话默认扩展，不修改当前桌面的扩展设置。需要运行 GNOME Shell 的本地图形依赖及创建套接字的权限。

单元和集成测试还覆盖：2,000 次相同 UI 刷新、配额变化/过期、组件数上限、旧异步回调、worker 卡死/畸形输出/超大输出、故障退避，以及安装准备/替换失败时保留旧版本。

## 再次出现异常时

先禁用扩展，停止它的刷新和 worker：

```bash
gnome-extensions disable codex-local-status-bar@vdeng-ai.github.io
```

如果桌面已有残留，禁用扩展不保证修复已经卡住的窗口动画。保存工作后正常注销登录。排查时保留 GNOME Shell 版本、扩展版本、异常时间和对应日志；不需要提供完整会话文件或账号凭据。
