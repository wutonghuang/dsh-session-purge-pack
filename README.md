# 会话彻底删除技能包

一个 DeepSeek Harness **bundle**：把 `dsh-session-purge` 技能装进每个会话，用来按 Session ID **真正删除**一个会话——会话日志目录、投影缓存、以及 `workspace.json` 里登记它的记账；并顺手提供删完之后最常用的两个动作：**刷新界面**与**重启应用**——侧栏最下方、既有入口右侧的两个图标按钮，悬停显示名称。

DSH 本身只有「归档」没有「删除」，归档会话的日志仍留在 `~/.dsh/sessions` 下。本技能补这个缺口。它从 `qa-skill-pack` 里拆出来，方便单独安装、单独停用。

## 包里有什么

```
dsh-session-purge-pack/
├── cordis.patch.yml            # 一行相对挂载 './index.js'（它再挂技能 provider 与重启端点）
├── index.js                    # 用 import.meta.url 算出包目录；一个 apply 里挂 skills/ 与重启路由
├── client.js                   # 客户端半边：侧栏底部两个图标按钮（刷新界面 / 重启应用，悬停提示）
├── host/desktop-restart.js     # Host 半边：/desktop-restart/* 路由（自 @moonsand/dsh-desktop-restart 引入，MIT）
├── LICENSE-desktop-restart     # 上述引入代码的上游 MIT 许可证
├── package.json                # bundle 清单（dsh.bundle.patch + dsh.client）
├── locale/{en,zh}.json         # 插件面板标题/描述
├── icon.svg                    # 插件图标
├── skills/dsh-session-purge/
│   ├── SKILL.md                # 技能说明（快速路径、只读对账、沙箱提权、参数、回滚）
│   └── scripts/purge_session.py # 零依赖删除器 + 三处对账：默认 dry run，--yes 才删
└── tools/
    ├── check-patch.mjs         # 门禁：patch 里不许出现绝对路径
    ├── selftest_purge.py       # fixture 功能自检（对账/试删/真删/拦截/归档/裸名/备份保留）
    └── bench_purge.py          # 合成夹具基准：朴素实现 vs 本脚本
```

## 安装

不需要改任何文件，直接装：patch 里只有一行相对挂载（`name: './index.js'`）。`index.js` 用 `import.meta.url` 算出包目录，然后在**同一个 `apply`** 里用 `ctx.plugin` 挂两个 Host 插件——技能 provider（`skills/`）与重启端点（`host/desktop-restart.js`），所以 bundle 始终只有一个加载条目、一处可读的组装逻辑。搬目录、换机器都不用重新生成路径；`node tools/check-patch.mjs` 会拦住任何写死路径的改动。

然后在 **插件** → **添加插件** 中选择本目录；或让 Agent 调用 `plugin_manager` 的 `install_bundle`，`target` 填本目录的绝对路径。

## 用法

一条命令（用户已点名 id）：

```powershell
python -B skills/dsh-session-purge/scripts/purge_session.py <session-id> --yes --timing
```

不确定删哪个时：

```powershell
python -B skills/dsh-session-purge/scripts/purge_session.py --list --details
```

先看有没有「该删没删干净」的：

```powershell
python -B skills/dsh-session-purge/scripts/purge_session.py --check
```

只读对账，不写任何文件；列出幽灵缓存（有缓存没日志，可回收空间）、幽灵登记（有登记没日志）、缺缓存与未登记会话，退出码 `0` 一致 / `2` 有漂移。

## 侧栏底部两个图标按钮：刷新界面 / 重启应用

删掉会话后界面仍可能留着旧条目，本包把这两个动作放回**侧栏最下方、既有入口（如「更多」）的右侧**，用紧凑的图标按钮呈现；**鼠标移入即显示名称**（纯 CSS 提示，不依赖外壳的 Tooltip 组件，键盘聚焦同样可见）。

| 按钮 | 行为 |
|---|---|
| **刷新界面** | `location.reload()`。只重载页面与客户端插件，Host 与正在跑的回合不中断。 |
| **重启应用** | 向 Host 的 `POST /desktop-restart/restart` 发请求，由看门狗结束本可执行文件的全部进程后从同一路径拉起。第一次点击进入「确认重启？」（6 秒内有效，提示文字同步变化），再点一次才执行；有任务在跑时提示「确认重启？有任务在跑」。 |

- 两个按钮注册为**一个** `sidebar.footer.action` 条目（`order: 10`，排在既有入口右侧），整体只占一个 26px 高、约 54px 宽的位置。
- 非桌面端（`dsh web`）或联系不到 Host 时，「重启应用」会明确提示并**降级为刷新页面**；安装插件进行中会被拒绝并提示稍后再试。
- 重启是**硬杀**：正在进行的回合会中断，会话历史与已落盘内容不受影响。
- 重启链路依赖 Windows 计划任务 / WSH，日志在 `%TEMP%\dsh-desktop-restart.log`。
- 客户端半边只依赖 `react`，不依赖外壳的 primitives 包；Host 半边只依赖 Node 内置模块。
- **不要再同时启用 `@moonsand/dsh-desktop-restart`**：两边都注册 `/desktop-restart` 路由与底部动作，会造成重复入口/路由冲突。当前 profile 已把它从 `dsh.profile.bundles` 移除（仍在 `dependencies` 里，仅未加载）。

## 耗时（实测，400 会话 × 64 KB）

| 阶段 | 朴素做法 | 本脚本 |
|---|---|---|
| 建全量索引 | 108~169 ms | 21~23 ms（约 5~8×） |
| 删 1 个会话（含改 ws + 复核） | 197~258 ms | 15~18 ms（约 11~18×） |

复现：`python -B tools/bench_purge.py --sessions 400 --log-kb 64 --reps 5`。

快在四点：不遍历 `DSH_HOME`（定位只对项目目录 stat）、不读 zstd 日志正文、缓存目录只 scandir 一次、只备份 KB 级的 workspace.json 且不 fsync。

## 使用要点

- **默认 dry run**，`--yes` 才动手，删除不可撤销（只备份 `workspace.json`）。
- `~/.dsh` 在工作区之外：`--list` / `--check` / dry run 在 workspace-write 下可用，真删会被沙箱拒绝（`WinError 5`），需要 `danger-full-access` 提权跑同一条命令，或退出应用后在普通终端执行。
- 应用会**重建**投影缓存：即使日志已删，桌面端/Agent 中心仍可能按自身元数据把缓存写回来（实测 2026-12-02 一次静默重建 5 个，约 139 KB）。这不代表删除失败——跑 `--check` 看幽灵缓存，再按 id 清一次即可。
- 删除后的复核带退避重试（`--settle`，默认等 2.5 秒），专治 Windows 的 delete-pending：目录刚删完仍能被 `Test-Path` 看见一两秒，直接探测会误报。
- 只处理点名的会话（或显式 `--purge-archived`），子智能体、附件、spill 文件不在删除范围内。
- 日志目录与缓存文件名有新旧两种形态（裸 uuid / `session-<uuid>`），脚本归一后匹配，传哪种 id 都能命中。
- 备份每真删一次累积一份，用 `--prune-backups N --yes` 控制保留份数。

## 校验

```powershell
python -B skills/dsh-session-purge/scripts/purge_session.py --check   # 三处一致才算干净
python -B tools/selftest_purge.py                                    # 66 项功能自检（合成夹具，不碰真实 ~/.dsh）
node tools/check-patch.mjs                                           # patch 无绝对路径
```

`--list --json | Select-String <session-id>` 应无输出；脚本自身也会打印三处复核结果与释放空间。

## 限制

- `skills/` 只扫描一层：`<root>/<name>/SKILL.md`，嵌套目录被忽略。
- patch 里没有绝对路径（只有 `name: './index.js'`），换目录只需重装链接，不用重跑任何生成脚本。
- 本包使用独立的 skill provider（`providerName: purgepack`），与原 `qa-skill-pack` 互不影响。
- **不要与 `qa-skill-pack` 同时启用同名技能**：两边都带 `dsh-session-purge` 时，技能目录里会出现两条。
