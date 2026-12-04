---
name: dsh-session-purge
description: 按 Session ID 彻底删除 DeepSeek Harness 会话：删除会话日志目录、投影缓存记录（含 .bak）并清理 workspace.json 中的会话记账，补足 DSH 只提供「归档」不提供「删除」的缺口；也可只读对账三处漂移（幽灵缓存/幽灵登记）。当用户说「删除会话」「彻底删除某个会话」「根据 session id 删会话」「清理会话缓存」「已归档会话占空间怎么清」「检查会话缓存是否残留」时使用。
whenToUse: "用户要彻底删掉某个 DSH 会话而不是仅归档、要按 session id 清理会话日志与投影缓存、要清掉已归档会话回收磁盘、或要核对日志目录/缓存/workspace 登记三处是否一致时使用。"
user-invocable: true
metadata:
  version: 2.2.0
  author: QA Team
triggers:
  - 删除会话
  - 彻底删除会话
  - 投影缓存
  - 已归档会话
  - purge session
---

# 按 Session ID 彻底删除会话

DSH 只有「归档」没有「删除」（持久层：`The seam has no deletion API`）。本技能用一条命令清掉**会话日志目录 + 投影缓存 + workspace 记账**，由 [scripts/purge_session.py](scripts/purge_session.py) 执行。
**默认 dry run，`--yes` 才动手，删除不可撤销。**

## 快速路径（首选）

用户已点名 session id，直接删：

    node scripts/purge.js <session-id> --yes --timing

`scripts/purge.js` 只是个启动器：按 `--python` → `PURGE_PYTHON` → PATH 上的 python/python3 → **DSH 自带解释器**（`$DSH_HOME/dsh-runtimes/*/dependencies/python`）的顺序找一个 Python 3.8+，找到就执行 `purge_session.py`，找不到会打印两条补救命令并退出 4。**机器上没有 system Python 也能用**。

- 想绕过启动器直接跑也行：`python -B scripts/purge_session.py ...`（仅在 PATH 上有 Python 时需要）。
- 启动器是 Node 写的；若 shell 里没有 `node`，用桌面端自带的 Node 执行同一条命令：`"$DSH_HOME/dsh-runtimes/*/dependencies/node/bin/node.exe" scripts/purge.js ...`。
- 去掉 `--yes` 即 dry run：打印将删的三处内容、体积，以及 `workspace.json` 里 `sessionIds N → M` 的变化。
- 定位、备份、删除、复核都由脚本完成；**不要**再用 `Get-ChildItem -Recurse` / `Select-String` 手工扫盘。
- id 可带或不带 `session-` 前缀：日志与缓存存在裸 uuid 与 `session-<uuid>` 两种历史形态，脚本归一后匹配。

## 只读对账（先看有没有要删的）

    node scripts/purge.js --check          # 加 --json 便于脚本消费

输出四类漂移，**不写任何文件**：幽灵缓存（有缓存没日志，可回收空间，传 id + `--yes` 只删缓存）、幽灵登记（有登记没日志，传 id + `--yes` 清记账）、日志有缓存缺、有日志未登记（后两类一般不用管）。
退出码：`0` 一致 / `2` 有漂移。**不要**手工递归扫盘对账——手工统计实测会数错。

## 标准路径（id 不清楚）

1. `node scripts/purge.js --list --details`（只读，不需提权）
2. 核对 `title` / `cwd` / `mtime`，锁定后再 `--yes`

## 沙箱与提权

`~/.dsh` 在会话工作区之外：

| 操作 | workspace-write 沙箱 | 需要做的事 |
|---|---|---|
| `--list`、`--check`、dry run | 只读，允许 | 直接跑 |
| `--yes` 真删 | 拒绝（`WinError 5` / `UnauthorizedAccessException`） | 同一条命令提权到 `danger-full-access`，或退出 DSH 在普通终端跑 |

最优编排是 **1 次只读预检 + 1 次提权删除**；不要提权后反复试错，也不要用递归扫描「先看看有什么」。

## 参数

| 参数 | 说明 |
|---|---|
| `<id> ...` | 一个或多个 session id，带不带前缀都行 |
| `--list` | 列出会话：只 stat，不解析日志；按修改时间倒序，`WS` 列是登记它的 workspace 数 |
| `--check` | 只读对账三处，输出四类漂移，不写任何文件 |
| `--details` | 列表/对账附带明细（标题、cwd、全部 id） |
| `--json` | 列表/对账/删除结果输出 JSON |
| `--yes` / `-y` | 真正执行删除（缺省 dry run） |
| `--purge-archived` | 删除所有已归档会话；可与 `--yes` 组合 |
| `--prune-backups N` | 只保留最新 N 份 workspace.json 快照（`0`=全删）；与 `--yes` 组合生效 |
| `--no-backup` | 不备份 workspace.json（不推荐） |
| `--force` | 允许删除当前会话（默认用 `DSH_SESSION_ID` 拦住） |
| `--home` | 指定 DSH_HOME（默认 `$DSH_HOME` 或 `~/.dsh`），用于测试夹具 |
| `--limit N` | 列表最多显示多少条，`0` 为全部 |
| `--settle N` | 复核最长等待秒数（默认 2.5，`0` 表示不等） |
| `--timing` | 打印各阶段耗时（含复核重试次数） |
| `-q` / `--quiet` | 只输出结果行 |

退出码：`0` 成功 / `2` 未找到或 `--check` 有漂移 / `3` 拒绝执行（当前会话、非法参数、没给 id）/ `4` 运行或复核失败。

## 删完怎么验

脚本已对三处做定向复核并打印 `释放: 日志 X + 缓存 Y`。

- **delete-pending**：Windows 上目录删除后会短暂仍可见（句柄未释放），脚本按 `--settle` 退避重试；看到 `退避重试 N 次后确认` 属正常。自己复核别在删完一两秒内 `Test-Path`，等 2~3 秒或用 `--list --json` 判断。
- **界面收尾**：侧栏最下方（既有入口右侧）两个图标按钮，悬停显示名称。**会话清单是 Host 提供的**——删完侧栏仍显示旧条目时用**重启应用**（二次确认后重启应用与 Host）；**刷新界面**只重载页面与客户端插件，Host 不回读会话清单，残留条目不会因此消失。
- **缓存重建**：桌面端/Agent 中心会按自身元数据把已删会话的缓存写回来（实测一次 5 个）。「删掉又冒出来」不等于删除失败：跑 `--check` 看幽灵缓存，按 id 清一次即可。

独立确认：

    node scripts/purge.js --list --json | Select-String <session-id>

应无输出。

## 回滚

- 只有 `workspace.json` 可回滚：删除前备份到 `~/.dsh/purge-backups/<yyyyMMdd-HHmmss>-workspace.json`，覆盖回去即恢复登记。
- 备份每真删一次累积一份；`--prune-backups 3 --yes` 只留最新 3 份。
- 会话日志与投影缓存**不可恢复**，这也是默认 dry run 的原因。

## 性能

不遍历 `DSH_HOME`（定位只对项目目录 stat）、不读 zstd 日志正文、缓存目录只 scandir 一次、只备份 KB 级的 workspace.json 且不 `fsync`。

| 阶段（400 会话 × 64 KB，5 次中位数） | 朴素实现 | 本脚本 |
|---|---|---|
| 建全量索引 | 108~169 ms | 21~23 ms |
| 删 1 个会话（含改 ws + 复核） | 197~258 ms | 15~18 ms |

## 不要做的事

- 不要删当前会话（`DSH_SESSION_ID` 已拦，确需删加 `--force`）。
- 不要只删文件不改 `workspace.json`，也不要只改 JSON 不删文件。
- 不要 `--purge-archived --yes` 一把梭：先跑 `--purge-archived` 看 dry run 清单。
- 不要用递归全盘扫描代替 `--list` / `--check`，也不要每个 id 反复重启脚本做预检。

## 包内文件

- `scripts/purge_session.py` —— 删除器 + 只读对账（零依赖，Python 3.8+）
- `tools/selftest_purge.py` —— 合成夹具自检（66 项）
- `tools/bench_purge.py` —— 朴素实现 vs 本脚本的基准
- `scripts/purge.js` —— Python 启动器（PATH 上没 Python 时自动用 DSH 自带解释器）
