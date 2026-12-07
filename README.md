# dsh-session-purge-pack

DSH 只有「归档」没有「删除」。本插件补上删除：一次清掉**会话日志目录、投影缓存、`workspace.json` 里的会话登记**，并在侧栏提供收尾入口。

## 安装

- 插件页 → 添加插件 → 选本目录；或调 `plugin_manager` 的 `install_bundle`，`target` 填本目录绝对路径。
- 装完**重启一次应用**：Host 侧新增了路由，纯刷新不会挂载。
- 改过 `cordis.patch.yml` 跑 `node tools/check-patch.mjs`：只允许 `name: './index.js'` 这类相对挂载。

## 使用

| 场景 | 操作 |
|---|---|
| 界面删除 | **已归档**会话右键 →「删除会话…」→ 二次确认 →「彻底删除」 |
| 命令行删除 | `node skills/dsh-session-purge/scripts/purge.js <id> --yes --timing` |
| 只看不删 | 上一条去掉 `--yes`（默认 dry run） |
| 列表 / 对账 / 体检 | `… --list --details` / `… --check` / `… --audit` |
| 收尾清理空目录、空分组 | `… --prune-empty` 预览，`--yes` 执行 |
| 备份保留份数 | `… --prune-backups 5 --yes` |

完整参数、退出码、沙箱说明见 [技能说明](skills/dsh-session-purge/SKILL.md)。

## 侧栏入口

- **刷新界面**：重载页面与客户端插件；Host 不重读会话清单。
- **重启应用**：二次确认后重启应用与 Host，用于清掉已删会话的残留条目（仅 Windows 支持；其他系统提示手动重启）。
- 两个按钮在侧栏底部、既有入口右侧，悬停显示名称。
- **删除会话…** 只出现在**已归档**会话的右键菜单；当前会话与非归档会话不显示。弹窗会说明日志/缓存的永久性与 `workspace.json` 备份。

## 平台

| 能力 | Windows | macOS | Linux |
|---|---|---|---|
| 删除 / 对账 / 体检 | ✅ | ✅ | ✅ |
| 一键重启 | ✅ | 提示手动重启 | 提示手动重启 |

删除与 `--prune-empty` 不依赖 Python：启动器优先用 `--python` / `PURGE_PYTHON` / PATH / DSH 自带解释器，**全都没有时自动改用内置 Node 删除器**（同一套三处删除 + 备份 + 复核）。只有只读命令 `--list` / `--check` / `--audit` 仍需要 Python 3.8+。

## 注意

- 默认 dry run；加 `--yes` 后**不可撤销**——日志与缓存永久删除。
- 只备份 `workspace.json`（分组/归档/置顶登记，KB 级）：界面删除自动保留最新 10 份，CLI 可用 `--prune-backups N` 调整。
- 删除成功后 Host 会广播 `api-session/removed`，侧栏条目即时消失；只有广播没生效（例如旧 Host 尚未重启）时才需要**重启应用**，提示气泡里有「重启应用清理侧栏」按钮。刷新界面不会让 Host 重读清单。
- 应用可能按自身元数据重建投影缓存；「删掉又冒出来」跑 `--check` 看幽灵缓存，再清一次。
- Windows 删除后目录会短暂 delete-pending；脚本按 `--settle`（默认 2.5 s）退避复核，别在 1~2 秒内手工 `Test-Path`。
- `~/.dsh` 在工作区外：只读操作可直接跑；真删需 `danger-full-access`，或退出应用在普通终端执行。
- 删会话后会自动清掉空的项目目录；空的非默认分组**不自动删**，需要时 `--prune-empty --yes`。

## 维护

结构、自检、基准与开发约定见 [DEVELOPING.md](DEVELOPING.md)。
