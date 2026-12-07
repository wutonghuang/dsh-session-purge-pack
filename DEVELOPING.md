# 开发与维护

面向改代码/跑测试的人；日常使用看 [README.md](README.md)，操作细节看 [skills/dsh-session-purge/SKILL.md](skills/dsh-session-purge/SKILL.md)。

## 结构

```
cordis.patch.yml   一行相对挂载：name: './index.js'（不许绝对路径）
index.js           Host 入口：一个 apply 挂 3 个 Host 插件
                   ① 技能 provider（本包 skills/）
                   ② /desktop-restart/*（host/desktop-restart.js，vendored）
                   ③ POST /session-purge/delete（host/session-purge-route.js）
client.js          Client：sidebar.footer.action 两个按钮（order 10）
                   + contextMenus session target（仅已归档会话）
                   + contextMenu.icon / shell.overlay 确认弹窗
host/
  desktop-restart.js      重启路由（上游 v0.1.8，MIT；非 Windows 返回 unsupported-platform）
  session-purge-route.js  删除路由：复用 purge.js，不另写删除逻辑
skills/dsh-session-purge/
  SKILL.md                操作手册（技能目录只扫一层）
  scripts/purge_session.py 核心：定位/备份/删除/复核/对账/体检/收尾
  scripts/purge.js         启动器：按平台找 Python 3.8+
tools/
  check-patch.mjs        patch 门禁（相对 name、文件存在）
  selftest_purge.py      删除器自检（合成夹具）
  selftest_launcher.mjs  启动器候选链自检（按平台断言）
  selftest_host_route.mjs 删除路由端到端（真实 spawn 删除夹具）
  bench_purge.py         朴素实现 vs 本脚本
```

## 约定

- `cordis.patch.yml` 只写相对挂载；所有路径从 `import.meta.url` 推导，换目录/换机器不失效。
- 客户端只依赖 `react`；插件 id `@local/dsh-session-purge-pack`，`dsh.client.inject` 声明 sidebar / workspace / context-menu。
- 删除只有一条链：界面路由与 CLI 都走 `purge.js` → `purge_session.py`，别为界面另写删除代码。
- 界面删除自动保留最新 10 份 `workspace.json` 快照（路由里的 `KEEP_BACKUPS`）。
- 文档分工：README 面向使用者，SKILL 面向执行者，本文件面向维护者。

## 自检

```
node tools/check-patch.mjs
python -B tools/selftest_purge.py        # 91 项
node tools/selftest_launcher.mjs         # 8 项
node tools/selftest_host_route.mjs       # 11 项（真实 spawn + 合成 DSH_HOME）
```

删除路由自检会临时设置 `DSH_HOME` 到系统临时目录，验证后恢复；不碰真实 `~/.dsh`。

## 基准

`python -B tools/bench_purge.py --sessions 400 --log-kb 64 --reps 5`（Windows，5 次中位数）：

| 阶段 | 朴素实现 | 本脚本 |
|---|---|---|
| 建全量索引 | 108~169 ms | 21~23 ms |
| 删 1 个会话（含改 ws + 复核） | 197~258 ms | 15~18 ms |

快的原因：不遍历 `DSH_HOME`、不读 zstd 日志正文、缓存目录只 scandir 一次、只备份 KB 级 `workspace.json` 且不 `fsync`。
