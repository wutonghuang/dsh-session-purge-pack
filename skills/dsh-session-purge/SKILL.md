---
name: dsh-session-purge
description: 按 Session ID 彻底删除 DeepSeek Harness 会话：删除会话日志目录、投影缓存记录（含 .bak 备份）并清理 workspace.json 中的会话记账，补足 DSH 只提供「归档」不提供「删除」的缺口；也可只读对账三处漂移（幽灵缓存/幽灵登记）。当用户说「删除会话」「彻底删除某个会话」「根据 session id 删会话」「清理会话缓存」「已归档会话占空间怎么清」「检查会话缓存是否残留」时使用。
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

> DSH 只有「归档」，没有「删除」：会话右键菜单只有置顶、重命名、分叉、复制 Session ID、归档；持久层明说 `The seam has no deletion API`。本技能补这个缺口——一条命令删掉**会话日志目录 + 投影缓存 + workspace 记账**，由 [scripts/purge_session.py](scripts/purge_session.py) 执行。
> 核心原则：**默认 dry run，`--yes` 才动手，删除不可撤销。**

## 快速路径（首选，1 条命令）

用户已经点名了 session id，就直接删：

    python -B scripts/purge_session.py <session-id> --yes --timing

- 不加 `--yes` 就是 dry run，会先打印将删的三处内容和体积（含 `workspace.json` 里 `sessionIds N → M` 的变化），确认无误再加。
- 脚本自己完成定位、备份、删除、复核，**不要**再手工 `Get-ChildItem -Recurse`、`Select-String` 扫盘。
- `--timing` 会把 locate / workspace / delete / verify 各阶段耗时打出来，便于排查。

> 命名形态：日志目录与缓存文件名都存在两种历史形态——旧会话是裸 uuid（如 `1d1a85f1-…`），新会话是 `session-<uuid>`；`workspace.json` 里两种都可能出现。脚本统一归一后匹配，传裸 id 或带前缀 id 都能命同一个会话（实测两者并存，只认一种会漏掉另一批的日志目录）。

## 只读对账（--check，先看有没有要删的）

    python -B scripts/purge_session.py --check          # 加 --json 便于脚本消费

把「日志目录 / 投影缓存 / workspace 登记」对一遍，分四类输出，**不写任何文件**：

| 分类 | 含义 | 处理 |
|---|---|---|
| 幽灵缓存 | 有缓存、没日志（可回收空间） | 传入这些 id 加 `--yes`，只删缓存 |
| 幽灵登记 | workspace.json 有登记、没日志 | 传入 id 加 `--yes`，清掉记账 |
| 日志有、缓存没有 | 常见：缓存随实例重建或清理过 | 一般不用管 |
| 有日志但未登记 | 正常（子代理 / 旧工作区会话） | 一般不用管 |

退出码：`0` 三处一致 / `2` 存在漂移。**不要**手工递归扫盘做对账——同一天三种手工过滤数出 10/8/16 个日志目录，脚本核对是 16 个，手工统计不可靠。

## 标准路径（id 不清楚时）

1. `python -B scripts/purge_session.py --list --details`（只读，不需要提权）
2. 核对 `title` / `cwd` / `mtime`，锁定后再 `--yes`

## 沙箱与提权：耗时主要花在这里

`~/.dsh`（`$DSH_HOME`）在会话工作区之外，行为分两段：

| 操作 | workspace-write 沙箱 | 需要做的事 |
|---|---|---|
| `--list`、dry run | 只读，允许 | 直接跑 |
| `--yes` 真删 | 拒绝（`WinError 5` / `UnauthorizedAccessException`） | 同一条命令提权到 `danger-full-access`，或退出 DSH 在普通终端跑 |

所以最优编排是 **1 次只读预检 + 1 次提权删除**，不要提权后反复试错；也**不要**用递归扫描去"先看看有什么"——那是秒级到十几秒的操作，脚本定位是毫秒级。

## 参数

| 参数 | 说明 |
|---|---|
| `<id> ...` | 一个或多个 session id，带不带 `session-` 前缀都行 |
| `--list` | 列出会话：只 stat，不解析日志；默认按修改时间倒序，`WS` 列是登记它的 workspace 数 |
| `--check` | 只读对账三处（日志/缓存/登记），输出四类漂移，不写任何文件 |
| `--details` | 列表/对账附带明细（标题、cwd、全部 id） |
| `--json` | 列表/对账/删除结果输出 JSON，便于其他脚本消费 |
| `--yes` / `-y` | 真正执行删除（缺省 dry run） |
| `--purge-archived` | 删除 workspace.json 里所有已归档会话；可与 `--yes` 组合 |
| `--prune-backups N` | 只保留最新 N 份 workspace.json 快照（`0`=全删）；默认不清理，与 `--yes` 组合生效 |
| `--no-backup` | 不备份 workspace.json（不推荐） |
| `--force` | 允许删除当前会话（默认用 `DSH_SESSION_ID` 拦住） |
| `--home` | 指定 DSH_HOME，默认 `$DSH_HOME` 或 `~/.dsh`，用于测试夹具 |
| `--limit N` | 列表最多显示多少条，`0` 为全部 |
| `--settle N` | 复核最长等待秒数，跨过 Windows 删除挂起（默认 2.5，0 表示不等） |
| `--timing` | 打印各阶段耗时（含复核重试次数） |
| `-q` / `--quiet` | 只输出结果行 |

退出码：`0` 成功 / `2` 未找到或 `--check` 发现漂移 / `3` 拒绝执行（当前会话、非法参数、没给 id）/ `4` 运行错误或复核失败。

## 删完怎么验

脚本自身已对三处做定向复核（日志目录、缓存、workspace.json 子串），并打印 `释放: 日志 X + 缓存 Y`。

复核带**退避重试**：Windows 上目录删除后会短暂处于 delete-pending（句柄未释放），此时 `Test-Path` / `stat` 仍能看到它，几百毫秒到几秒后才消失。脚本默认最多等 `--settle 2.5` 秒，跨过这个窗口；真残留才报错。看到 `校验: 跨过删除挂起窗口，退避重试 N 次后确认` 属正常现象；若最终仍报残留，通常是运行中的实例正在重建该会话，刷新/重启桌面端后再删一次。

**用界面按钮收尾**：侧栏最下方、既有入口右侧有两个图标按钮，鼠标移入显示名称——
- **刷新界面**：重载页面与客户端插件，Host 与正在跑的回合不中断（界面里残留的旧条目会随之消失）。
- **重启应用**：重启应用与 Host（第一次点击进入「确认重启？」，再点一次执行）。应用若在退出时把投影缓存写回，重启后跑一次 `--check` 清掉新出现的幽灵缓存即可。

**自己复核时不要立刻 `Test-Path`**：刚删完的一两秒内容易误判成"没删掉"，请等 2~3 秒，或直接用 `--list` 的逻辑视图判断。若还要独立确认：

    python -B scripts/purge_session.py --list --json | Select-String <session-id>

应无输出。**注意**：DSH 桌面端/Agent 中心运行中时，界面可能仍留着内存里的条目；而且应用会**依据自身元数据重建投影缓存**——实测 `2026-12-02 23:02:07` 一次性重建了 5 个「日志已删」会话的缓存（约 139 KB，无 `.bak`，当时没有 purge 在跑）。所以「删掉又冒出来」通常不是删除失败，而是应用重建：刷新界面，必要时再跑 `--check`，把新出现的幽灵缓存按上面的命令清掉即可。

## 回滚

- 只有 `workspace.json` 可回滚：删除前会备份到 `~/.dsh/purge-backups/<yyyyMMdd-HHmmss>-workspace.json`，直接覆盖回去即可恢复登记。
- 备份每真删一次累积一份；要控制数量：`--prune-backups 3 --yes` 只留最新 3 份（默认不自动清）。
- 会话日志与投影缓存**不可恢复**，这也是默认 dry run 的原因。

## 为什么快（实测，400 会话 × 64 KB，Windows）

| 阶段 | 朴素做法（walk 全盘 + 读日志开头 + 解析全部缓存） | 本脚本 |
|---|---|---|
| 建全量索引 | 108~169 ms | 21~23 ms（约 5~8×） |
| 删 1 个会话（含改 ws + 复核） | 197~258 ms | 15~18 ms（约 11~18×） |

真实机器上通常只有个位数到几十个会话，绝对耗时都在几十毫秒级；真正的差距是**不再全盘扫**、**不再读日志正文**，以及 agent 侧从十几次工具调用降到 1~2 次。关键取舍：

1. 不遍历 `DSH_HOME`：定位 = `sessions/` 下每个项目目录一次 `stat`。
2. 不读会话日志：日志是 zstd 压缩的 MB 级文件，读头判断归属是最慢的一步。
3. 缓存目录只 `scandir` 一次并顺手取大小，列表不再逐条 `stat`。
4. 只备份 `workspace.json`（KB 级），不复制日志本体。
5. 原子替换 + 不做 `fsync`：省掉一次刷盘（本机约 100 ms）。

## 不要做的事

- 不要删当前会话：脚本用 `DSH_SESSION_ID` 拦截，确实要删加 `--force`。
- 不要只删文件不改 `workspace.json`（会留幽灵条目），也不要只改 JSON 不删文件。
- 不要 `--purge-archived --yes` 直接一把梭：先跑 `--purge-archived` 看 dry run 清单。
- 不要用递归全盘扫描代替 `--list`，也不要每逢一个 id 就重启一次脚本做两三遍预检。
- 不要手工递归扫盘做三处对账：用 `--check`（手工统计实测会数错）。

## 包内文件

- `scripts/purge_session.py` —— 删除器 + 只读对账（零依赖，Python 3.8+）
- `tools/selftest_purge.py` —— fixture 功能自检：`--check`、试删零副作用、真删三处、当前会话拦截、`--purge-archived`、旧式裸名会话、备份保留（66 项）
- `tools/bench_purge.py` —— 合成夹具基准：朴素实现 vs 本脚本，复现上面的数字
