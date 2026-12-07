---
name: dsh-session-purge
description: 按 Session ID 彻底删除 DeepSeek Harness 会话：删除会话日志目录、投影缓存（含 .bak）并清理 workspace.json 的会话登记，补足 DSH 只有「归档」没有「删除」的缺口；也可只读对账三处漂移与体检可清理项（空壳/未登记会话、空目录、空分组、悬挂登记）。当用户说「删除会话」「彻底删除某个会话」「根据 session id 删会话」「清理会话缓存」「已归档会话占空间怎么清」「检查会话缓存是否残留」「有哪些空的不需要的会话」「清理空目录/空分组」时使用。
whenToUse: "用户要彻底删掉某个 DSH 会话而不是仅归档、要按 session id 清日志与投影缓存、要清已归档会话回收磁盘、或要核对日志/缓存/workspace 登记三处是否一致时使用。"
user-invocable: true
metadata:
  version: 2.5.0
  author: QA Team
triggers:
  - 删除会话
  - 彻底删除会话
  - 投影缓存
  - 已归档会话
  - purge session
---

# 按 Session ID 彻底删除 DSH 会话

DSH 只有「归档」没有「删除」（持久层无删除 API）。本技能用一条命令清掉**会话日志目录 + 投影缓存 + workspace 记账**，由 [scripts/purge_session.py](scripts/purge_session.py) 执行。
**默认 dry run，`--yes` 才动手，删除不可撤销**（只备份 `workspace.json`）。

## 快速路径

    node scripts/purge.js <session-id> [<session-id>...] --yes --timing

- `scripts/purge.js` 只是启动器：按 `--python` → `PURGE_PYTHON` → PATH（python3/python，Windows 加 `py -3`）→ **DSH 自带解释器** 找 Python 3.8+。**全都没有时删除与 `--prune-empty` 自动回退到内置 Node 删除器**（`purge_node.mjs`，同样删三处 + 备份 + 复核）；只有 `--list` / `--check` / `--audit` 仍需 Python，会明确提示。
- 去掉 `--yes` 即 dry run：打印三处内容、体积与 `sessionIds N → M` 变化。
- id 带不带 `session-` 前缀都行；裸 uuid 与 `session-<uuid>` 两种历史命名脚本自动归一。
- id 不清楚先 `--list --details` 核对 `title` / `cwd` / `mtime` 再删。
- 定位、备份、删除、复核都由脚本完成；**不要**手工递归扫盘或逐 id 反复重启脚本。

## 界面删除（侧栏右键）

**只有已归档会话**的右键菜单有 **删除会话…**（普通会话、当前会话不显示）：

1. 点击 → 二次确认弹窗（标题、session id、日志/缓存永久删除的说明）；
2. 确认 → 客户端 `POST /session-purge/delete` → Host 调 `purge.js` 删三处；
3. 成功提示释放体积，Host 广播 `api-session/removed` 让侧栏即时移除；广播未生效时点提示里的「重启应用清理侧栏」。

跨源、非法 id、Host 未挂载路由都会被拒。CLI 与界面共用同一删除链，不要另写一份删除逻辑。

## 只读检查

    node scripts/purge.js --check     # 三处对账；exit 2 = 有漂移
    node scripts/purge.js --audit     # 可清理项体检；--details 列全
    node scripts/purge.js --list --details --orphans

- `--check` 四类：幽灵缓存（有缓存没日志，可回收）、幽灵登记（有登记没日志）、缺缓存、未登记会话；不写文件。幽灵项传 id + `--yes` 即清。
- `--audit` 额外列：空壳会话（日志 < 4 KB）、未登记会话、空项目目录、空非默认分组、悬挂 `workspaceIds`，并给可回收空间。
- `--list` 项目名后标 `[empty]` / `[orphan]`；`--orphans` 只看未登记。
- 手工统计会数错，不要用递归扫描代替。

## 收尾清理

    node scripts/purge.js --prune-empty          # 预览
    node scripts/purge.js --prune-empty --yes    # 执行

清空项目目录、空**非默认**分组、悬挂 `workspaceIds`；有会话的分组和默认工作区不动，改 `workspace.json` 前备份。
删会话时自动清空项目目录（`--keep-empty` 关闭）；空分组不自动删（避免删一个会话就抹掉分组），需要时显式执行。

## 参数

| 参数 | 说明 |
|---|---|
| `<id> ...` | 一个或多个 session id，带不带前缀都行 |
| `--list` | 列出会话（只 stat）：按 mtime 倒序，`WS` 列为登记它的 workspace 数 |
| `--check` | 只读对账三处，输出四类漂移 |
| `--audit` | 只读体检：空壳/未登记会话、空目录、空分组、悬挂登记 + 可回收空间 |
| `--orphans` | 与 `--list` 组合：只列未登记会话 |
| `--prune-empty` | 清空项目目录 + 空非默认分组 + 悬挂 `workspaceIds`（默认 dry run） |
| `--keep-empty` | 删完不自动收尾空项目目录 |
| `--details` | 列表/对账/体检附带标题、cwd、全部 id；单用等同 `--list --details` |
| `--json` | 列表/对账/删除结果输出 JSON |
| `--yes` / `-y` | 真正执行（缺省 dry run） |
| `--purge-archived` | 删除所有已归档会话 |
| `--prune-backups N` | 只保留最新 N 份 workspace.json 快照（0 = 全删） |
| `--no-backup` | 不备份 workspace.json（不推荐） |
| `--force` | 允许删除当前会话（默认由 `DSH_SESSION_ID` 拦住） |
| `--home` | 指定 DSH_HOME（默认 `$DSH_HOME` 或 `~/.dsh`），用于测试夹具 |
| `--limit N` | 列表最多显示条数，0 = 全部 |
| `--settle N` | 复核最长等待秒数（默认 2.5，0 = 不等） |
| `--timing` | 打印各阶段耗时（含复核重试次数） |
| `-q` / `--quiet` | 只输出结果行 |

## 沙箱与退出码

`~/.dsh` 在会话工作区之外：

| 操作 | workspace-write 沙箱 | 需要做的事 |
|---|---|---|
| `--list` / `--check` / `--audit` / dry run | 允许 | 直接跑 |
| `--yes` 真删 | 拒绝（Windows `WinError 5`；macOS/Linux `PermissionError`） | 提权到 `danger-full-access`，或退出 DSH 在终端执行 |

最优编排：**1 次只读预检 + 1 次提权删除**，不要提权后反复试错。
退出码：`0` 成功 / `2` 未找到或 `--check` 有漂移 / `3` 拒绝执行 / `4` 运行或复核失败。

## 删除后

- 脚本已定向复核三处并打印 `释放: 日志 X + 缓存 Y`；独立确认可跑 `--list --json`，应无输出。
- **delete-pending**：Windows 上目录短暂仍可见，脚本按 `--settle` 退避重试；出现「退避重试 N 次后确认」属正常，别在 1~2 秒内手工 `Test-Path`。
- **界面收尾**：删除路由在成功后发 `api-session/removed`，侧栏即时移除；Host 未挂载新版本时残条用**重启应用**（刷新界面不重读清单）。一键重启仅 Windows，其他系统按提示手动重启。
- **缓存重建**：应用可能按自身元数据写回已删会话的缓存；「删掉又冒出来」跑 `--check` 看幽灵缓存再清一次。

## 回滚

- 只有 `workspace.json` 可回滚：备份在 `~/.dsh/purge-backups/<yyyyMMdd-HHmmss>-workspace.json`，覆盖回去即恢复分组/归档/置顶登记；界面删除自动保留最新 10 份，CLI 用 `--prune-backups N`。
- 会话日志与投影缓存**不可恢复**，这是默认 dry run 的原因。

## 性能

不遍历 `DSH_HOME`、不读 zstd 日志正文、缓存目录只 scandir 一次、只备份 KB 级 `workspace.json` 且不 `fsync`。

| 阶段（400 会话 × 64 KB，5 次中位数） | 朴素实现 | 本脚本 |
|---|---|---|
| 建全量索引 | 108~169 ms | 21~23 ms |
| 删 1 个会话（含改 ws + 复核） | 197~258 ms | 15~18 ms |

## 不要做的事

- 不要删当前会话（`DSH_SESSION_ID` 已拦，确需删加 `--force`）。
- 不要只删文件不改 `workspace.json`，也不要只改 JSON 不删文件。
- 不要 `--purge-archived --yes` 一把梭：先看 dry run 清单。
- 不要用递归全盘扫描代替 `--list` / `--check`；不要每个 id 都重启一次脚本做预检。

## 包内文件

- `scripts/purge_session.py` —— 删除器 + 只读对账/体检（零依赖，Python 3.8+）
- `scripts/purge.js` —— 启动器：优先 Python，缺失时回退 Node（界面删除路由也复用它）
- `scripts/purge_node.mjs` —— 无 Python 时的内置删除器（删除/收尾，只读命令仍需 Python）
- `host/session-purge-route.js` —— `POST /session-purge/delete`（界面删除入口）
- `tools/selftest_purge.py` —— 删除器自检（91 项）
- `tools/selftest_launcher.mjs` —— 启动器跨平台候选链自检（8 项）
- `tools/selftest_host_route.mjs` —— 删除路由端到端自检（11 项）
- `tools/bench_purge.py` —— 朴素实现 vs 本脚本的基准
