# dsh-session-purge-pack

按 Session ID **真正删除** DSH 会话（DSH 只有归档、没有删除）：一次清掉会话日志目录、投影缓存、`workspace.json` 里的登记；并在侧栏底部加两个图标按钮——刷新界面、重启应用，方便删完立刻收尾。

## 安装

- 插件页 → **添加插件** → 选本目录；或让 Agent 调 `plugin_manager` 的 `install_bundle`，`target` 填本目录绝对路径。
- 装完**重启一次应用**：Host 侧 `index.js` 与重启路由是新增的，纯刷新不会挂载。
- 改过 `cordis.patch.yml` 后跑 `node tools/check-patch.mjs`：patch 只允许相对挂载（`name: './index.js'`），绝对路径会被拦下。

## 结构

```
index.js          Host：一个 apply 挂技能 provider + 重启路由
client.js         Client：侧栏两个图标按钮（刷新 / 重启）
host/             重启路由（vendored）
skills/           SKILL.md + purge_session.py + purge.js（找 Python 的启动器）
tools/            check-patch / selftest / bench
```

## 用法

| 目的 | 命令 |
|---|---|
| 删除（已点名 id） | `node skills/dsh-session-purge/scripts/purge.js <id> --yes --timing` |
| 只预览 | 同上去掉 `--yes`（默认 dry run） |
| 列表 | `… --list --details` |
| 三处对账 | `… --check`（加 `--json` 便于脚本消费） |
| 已归档会话 | `… --purge-archived` 先预览，再加 `--yes` |
| 控制备份份数 | `… --prune-backups 3 --yes` |

退出码：`0` 成功 / `2` 未找到或 `--check` 有漂移 / `3` 拒绝执行（当前会话、参数非法）/ `4` 运行或复核失败。

`--check` 分四类：幽灵缓存（有缓存没日志，可回收）、幽灵登记（有登记没日志）、日志有缓存缺、有日志未登记（后两类一般不用管）。

## 侧栏图标按钮

侧栏最下方、既有入口右侧有两个图标按钮，悬停显示名称。**会话清单由 Host 提供**：删完会话后侧栏仍显示旧条目时，要用**重启应用**；「刷新界面」只重载页面与客户端插件，Host 的会话清单不会重读。

| 按钮 | 行为 |
|---|---|
| 刷新界面 | `location.reload()`：重载页面与客户端插件，Host 与正在跑的回合不中断 |
| 重启应用 | 二次确认后请求 `/desktop-restart/restart`，由看门狗结束本可执行文件的全部进程，再从同一路径拉起 |

- 两个按钮合并为**一个** `sidebar.footer.action` 条目（`order: 10`），约 54×26 px。
- 分工：**刷新界面** = 改客户端插件/样式/语言后重载页面；**重启应用** = 让 Host 重新读取会话清单，清掉已删会话的残留条目。
- 非桌面端或联系不到 Host：提示后降级为刷新页面；安装插件进行中会被拒绝。
- 重启是**硬杀**：进行中的回合会中断，历史与已落盘内容不受影响；日志在 `%TEMP%\dsh-desktop-restart.log`。

## 注意

- **默认 dry run**，`--yes` 才删，不可撤销（只备份 `workspace.json`）。
- **没有 system Python 也能用**：`scripts/purge.js` 会按 `--python` → `PURGE_PYTHON` → PATH 上的 python/python3 → DSH 自带解释器（`$DSH_HOME/dsh-runtimes/*/dependencies/python`）依次找 Python 3.8+；都找不到时打印两条补救命令并退出 4。
- `~/.dsh` 在工作区外：`--list` / `--check` / dry run 可直接跑；真删需 `danger-full-access` 提权，或退出应用在普通终端执行。
- 应用会按自身元数据**重建**投影缓存（实测一次重建 5 个）。删完又冒出来不等于删除失败：跑 `--check` 看幽灵缓存，再清一次。
- 删除后目录可能短暂处于 delete-pending：脚本按 `--settle`（默认 2.5 s）退避复核；自己别在删完一两秒内 `Test-Path`。
- 只处理点名的会话（或 `--purge-archived`）；子智能体、附件、spill 不在范围内。
- 日志目录与缓存有裸 `uuid` 与 `session-<uuid>` 两种历史命名，脚本归一匹配，传哪种都行。
- `skills/` 只扫描一层：`<root>/<name>/SKILL.md`。

## 自检与基准

`python -B tools/selftest_purge.py` 66 项全过（合成夹具，不碰真实 `~/.dsh`）；真实环境用 `--check` 核对。

基准（400 会话 × 64 KB，Windows，5 次中位数）：

| 阶段 | 朴素实现 | 本脚本 |
|---|---|---|
| 建全量索引 | 108~169 ms | 21~23 ms |
| 删 1 个会话（含改 ws + 复核） | 197~258 ms | 15~18 ms |

复现：`python -B tools/bench_purge.py --sessions 400 --log-kb 64 --reps 5`。

