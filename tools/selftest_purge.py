#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""selftest_purge.py - purge_session.py 的功能自检（合成 DSH_HOME，不碰真实 ~/.dsh）。

覆盖：
  * --check 三处对账：幽灵缓存 / 幽灵登记 / 缺缓存 / 未登记，以及 exit code
  * dry-run 零副作用（文件、workspace.json、备份目录都不动）
  * 真删三处（日志目录 + 缓存 + workspace 记账），--json 结果对象可解析
  * 残缺状态：只有缓存 / 只有日志
  * 当前会话拦截（DSH_SESSION_ID）与 --force 放行
  * --purge-archived（dry-run 与 --yes）
  * 旧式裸 uuid 会话（目录/缓存/登记都不带 session- 前缀）也能被定位并删干净
  * --prune-backups 保留策略（保持 N 份 / 全删）
  * --list --json 带登记与归档字段
  * --audit 只读体检（空壳/未登记/空目录/空分组/悬挂登记）、--list --orphans
  * --prune-empty（dry-run 与 --yes）与删会话后的自动收尾（只清空目录，不动分组）
  * 只读日志文件（Windows 只读位 / POSIX 444）也能删干净

用法：python -B tools/selftest_purge.py [--keep]
退出码：0 全绿 / 1 有失败
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

LOG_NAME = "session.v4.jsonl.zstd"
PACK = Path(__file__).resolve().parent.parent
SCRIPT = PACK / "skills" / "dsh-session-purge" / "scripts" / "purge_session.py"

RESULTS: list[tuple[bool, str, str]] = []


def ok(name: str, cond: bool, detail: str = "") -> None:
    RESULTS.append((bool(cond), name, detail if not cond else ""))


def equal(name: str, got, want) -> None:
    ok(name, got == want, "got=%r want=%r" % (got, want))


def sids() -> list[str]:
    return ["session-%08d-0000-4000-8000-%012d" % (i, i) for i in range(5)]


def build_fixture(home: Path) -> list[str]:
    """ids[0..1] 正常；ids[2] 正常但已归档；ids[3] 只有缓存；ids[4] 只有日志。"""
    shutil.rmtree(home, ignore_errors=True)
    ids = sids()
    proj = home / "sessions" / "--D-fixture--"
    proj.mkdir(parents=True)
    cache = home / "storages" / "session_projcache" / "sessions"
    cache.mkdir(parents=True)
    for i in (0, 1, 2, 4):
        d = proj / ids[i]
        d.mkdir()
        (d / LOG_NAME).write_bytes(b"Z" * 2048)
    for i in (0, 1, 2, 3):
        meta = {"version": 7, "record": {
            "identity": {"cwd": "D:\\fixture"},
            "rows": {"title": {"ver": 1, "seq": 1, "val": "夹具会话 %d" % i}},
        }}
        (cache / (ids[i] + ".json")).write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (home / "storages" / "workspace.json").write_text(json.dumps({
        "unit": {"name": "workspace", "version": 2},
        "global": {"archivedSessionIds": [ids[2]], "pinnedSessionIds": []},
        "tables": {"workspaces": {
            "w1": {"path": "D:\\fixture", "sessionIds": [ids[0], ids[1]]},
            "w2": {"path": "D:\\fixture", "sessionIds": [ids[2], ids[4]]},
        }},
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    return ids


def run(home: Path, *args: str, env_extra: dict | None = None):
    env = dict(os.environ)
    env.pop("DSH_SESSION_ID", None)
    env.setdefault("PYTHONIOENCODING", "utf-8")
    if env_extra:
        env.update(env_extra)
    proc = subprocess.run(
        [sys.executable, "-B", str(SCRIPT), "--home", str(home), *args],
        capture_output=True, text=True, encoding="utf-8", errors="replace", env=env, timeout=120,
    )
    return proc.returncode, proc.stdout, proc.stderr


def json_of(stdout: str):
    text = stdout.strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except ValueError:
        pass
    for opener in ("[", "{"):                    # 容忍 stdout 前面的文本行
        pos = text.find(opener)
        if pos < 0:
            continue
        try:
            return json.loads(text[pos:])
        except ValueError:
            continue
    return None


def ws_data(home: Path) -> dict:
    return json.loads((home / "storages" / "workspace.json").read_text(encoding="utf-8"))


def backup_files(home: Path) -> list[Path]:
    bdir = home / "purge-backups"
    return sorted(bdir.glob("*-workspace.json")) if bdir.is_dir() else []


def build_legacy_fixture(home: Path) -> list[str]:
    """旧式命名：目录、缓存、workspace 记账全是裸 uuid（无 session- 前缀）。"""
    shutil.rmtree(home, ignore_errors=True)
    bare = "1d1a85f1-ab44-4c5d-8623-1cd51d4c676b"
    proj = home / "sessions" / "--D-legacy--" / bare
    proj.mkdir(parents=True)
    (proj / LOG_NAME).write_bytes(b"L" * 1024)
    cache = home / "storages" / "session_projcache" / "sessions"
    cache.mkdir(parents=True)
    meta = {"version": 7, "record": {
        "identity": {"cwd": "D:\\legacy"},
        "rows": {"title": {"ver": 1, "seq": 1, "val": "旧式裸名会话"}},
    }}
    (cache / (bare + ".json")).write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (home / "storages" / "workspace.json").write_text(json.dumps({
        "unit": {"name": "workspace", "version": 2},
        "global": {"archivedSessionIds": [], "pinnedSessionIds": []},
        "tables": {"workspaces": {"w9": {"path": "D:\\legacy", "sessionIds": [bare]}}},
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    return ["session-" + bare]


def case_legacy(home: Path, ids: list[str]) -> None:
    bare = ids[0][len("session-"):]
    code, out, _err = run(home, bare)                 # 用裸 id 传入
    equal("裸名会话 dry-run exit=0", code, 0)
    ok("裸名会话定位到日志目录", "log   :" in out and "log   : -" not in out, out[:300])
    ok("裸名会话定位到缓存", "cache :" in out and "cache : -" not in out, out[:300])
    ok("裸名会话 dry-run 标出 ws 变化", "sessionIds 1 → 0" in out, out[:400])
    code, out, _err = run(home, ids[0], "--yes", "--json")   # 带前缀删同一个会话
    data = json_of(out) or {}
    equal("裸名会话真删 exit=0", code, 0)
    equal("裸名会话释放日志字节", data.get("freed", {}).get("log_bytes"), 1024)
    ok("裸名日志目录已删", not (home / "sessions" / "--D-legacy--" / bare).exists())
    ok("裸名缓存已删",
       not (home / "storages" / "session_projcache" / "sessions" / (bare + ".json")).exists())
    equal("裸名 workspace 记账已清", ws_data(home)["tables"]["workspaces"]["w9"]["sessionIds"], [])


def case_check(home: Path, ids: list[str]) -> None:
    code, out, _err = run(home, "--check", "--json")
    data = json_of(out) or {}
    equal("--check 有漂移时 exit=2", code, 2)
    equal("--check 日志目录数", data.get("counts", {}).get("log_dirs"), 4)
    equal("--check 缓存数", data.get("counts", {}).get("caches"), 4)
    equal("--check 登记数", data.get("counts", {}).get("registered"), 4)
    equal("--check 幽灵缓存", [c["sid"] for c in data.get("ghost_caches", [])], [ids[3]])
    equal("--check 幽灵登记为空", data.get("ghost_registrations"), [])
    equal("--check 缺缓存", [c["sid"] for c in data.get("missing_cache", [])], [ids[4]])
    ok("--check 可回收空间 > 0", data.get("reclaim_bytes", 0) > 0)
    code2, out2, _ = run(home, "--check")
    ok("--check 文本模式提到幽灵缓存", code2 == 2 and "幽灵缓存" in out2, out2[:200])


def case_dry_run(home: Path, ids: list[str]) -> None:
    before_ws = ws_data(home)
    code, out, _err = run(home, ids[0])
    equal("dry-run exit=0", code, 0)
    ok("dry-run 打印 log 行", "log   :" in out, out[:200])
    ok("dry-run 打印 ws 变化明细", "sessionIds 2 → 1" in out, out[:400])
    ok("dry-run 日志目录仍在", (home / "sessions" / "--D-fixture--" / ids[0]).is_dir())
    ok("dry-run 缓存仍在",
       (home / "storages" / "session_projcache" / "sessions" / (ids[0] + ".json")).is_file())
    equal("dry-run workspace.json 未改", ws_data(home), before_ws)
    equal("dry-run 不产生备份", backup_files(home), [])


def case_guard(home: Path, ids: list[str]) -> None:
    code, out, _err = run(home, ids[1], "--yes", env_extra={"DSH_SESSION_ID": ids[1]})
    equal("当前会话被拦截 exit=3", code, 3)
    ok("拦截提示", "拒绝删除当前正在运行的会话" in out, out[:200])
    ok("拦截后日志目录仍在", (home / "sessions" / "--D-fixture--" / ids[1]).is_dir())
    code, _out, _err = run(home, ids[1], "--yes", "--force", env_extra={"DSH_SESSION_ID": ids[1]})
    equal("--force 放行 exit=0", code, 0)
    ok("--force 后日志目录消失", not (home / "sessions" / "--D-fixture--" / ids[1]).exists())


def case_purge(home: Path, ids: list[str]) -> None:
    code, out, _err = run(home, ids[0], "--yes", "--json")
    data = json_of(out) or {}
    equal("真删 exit=0", code, 0)
    ok("--json 结果可解析", bool(data), out[:300])
    equal("--json freed.log_bytes", data.get("freed", {}).get("log_bytes"), 2048)
    equal("--json workspace 变化", data.get("workspace_changes"),
          [{"id": "w1", "before": 2, "after": 1}])
    ok("--json 备份路径存在", bool(data.get("backup")) and Path(data["backup"]).is_file())
    ok("真删后日志目录消失", not (home / "sessions" / "--D-fixture--" / ids[0]).exists())
    ok("真删后缓存消失",
       not (home / "storages" / "session_projcache" / "sessions" / (ids[0] + ".json")).exists())
    equal("workspace 记账已清", ws_data(home)["tables"]["workspaces"]["w1"]["sessionIds"], [ids[1]])
    equal("备份文件 1 份", len(backup_files(home)), 1)


def case_partial(home: Path, ids: list[str]) -> None:
    code, out, _err = run(home, ids[3], "--yes", "--json")      # 只有缓存
    data = json_of(out) or {}
    equal("仅缓存会话 exit=0", code, 0)
    equal("仅缓存会话 freed.log_bytes=0", data.get("freed", {}).get("log_bytes"), 0)
    ok("仅缓存会话缓存已删",
       not (home / "storages" / "session_projcache" / "sessions" / (ids[3] + ".json")).exists())
    code, out, _err = run(home, ids[4], "--yes", "--json")      # 只有日志
    data = json_of(out) or {}
    equal("仅日志会话 exit=0", code, 0)
    equal("仅日志会话 freed.cache_bytes=0", data.get("freed", {}).get("cache_bytes"), 0)
    ok("仅日志会话日志已删", not (home / "sessions" / "--D-fixture--" / ids[4]).exists())
    equal("workspace w2 记账已清", ws_data(home)["tables"]["workspaces"]["w2"]["sessionIds"], [ids[2]])


def case_archived(home: Path, ids: list[str]) -> None:
    code, out, _err = run(home, "--purge-archived", "--json")
    data = json_of(out) or {}
    equal("--purge-archived dry-run exit=0", code, 0)
    equal("--purge-archived 命中归档会话", [p["sid"] for p in data.get("plans", [])], [ids[2]])
    ok("归档会话 dry-run 仍在", (home / "sessions" / "--D-fixture--" / ids[2]).is_dir())
    code, out, _err = run(home, "--purge-archived", "--yes", "--json")
    data = json_of(out) or {}
    equal("--purge-archived 真删 exit=0", code, 0)
    ok("归档会话已消失", not (home / "sessions" / "--D-fixture--" / ids[2]).exists())
    equal("archivedSessionIds 已清空", ws_data(home)["global"]["archivedSessionIds"], [])
    equal("全局变化记录", [g["key"] for g in data.get("global_changes", [])], ["archivedSessionIds"])


def case_list(home: Path, ids: list[str]) -> None:
    code, out, _err = run(home, "--list", "--json")
    rows = json_of(out) or []
    equal("--list --json exit=0", code, 0)
    by = {r["sid"]: r for r in rows}
    ok("--list 行含 workspaces 字段", bool(rows) and all("workspaces" in r for r in rows))
    ok("--list 行含 archived 字段", by.get(ids[2], {}).get("archived") is True)
    code, out, _err = run(home, "--list", "--limit", "0")
    ok("--list 文本含 WS 列", " WS " in out and "SESSION ID" in out, out[:200])


def case_prune(home: Path, _ids: list[str]) -> None:
    bdir = home / "purge-backups"
    bdir.mkdir(parents=True, exist_ok=True)
    for name in bdir.glob("*"):                 # 清掉运行时产生的快照，改造成固定 5 份
        name.unlink()
    for i in range(5):
        p = bdir / ("2026010%d-000000-workspace.json" % i)
        p.write_text("{}", encoding="utf-8")
        ts = time.time() - (10 - i) * 60
        os.utime(p, (ts, ts))
    code, out, _err = run(home, "--prune-backups", "2")
    equal("prune dry-run exit=0", code, 0)
    ok("prune dry-run 提示将删除", "将删除 3 份" in out, out[:200])
    equal("prune dry-run 不删文件", len(backup_files(home)), 5)
    code, out, _err = run(home, "--prune-backups", "2", "--yes", "--json")
    data = json_of(out) or {}
    equal("prune --yes exit=0", code, 0)
    equal("prune 保留 2 份", len(backup_files(home)), 2)
    names = [p.name for p in backup_files(home)]
    ok("prune 保留的是最新 2 份（03/04）",
       len(names) == 2 and names[0].startswith("20260103") and names[1].startswith("20260104"),
       str(names))
    ok("prune 报告释放字节", data.get("backups", {}).get("freed_bytes", 0) > 0)
    code, _out, _err = run(home, "--prune-backups", "0", "--yes")
    equal("prune 0 全删 exit=0", code, 0)
    equal("prune 0 后无备份", len(backup_files(home)), 0)


def build_messy_fixture(home: Path) -> list[str]:
    """1 个正常会话 + 1 个未登记会话 + 空项目目录 + 空分组 + 悬挂 workspaceIds。"""
    shutil.rmtree(home, ignore_errors=True)
    ids = sids()
    proj = home / "sessions" / "--D-messy--"
    proj.mkdir(parents=True)
    for idx in (0, 1):
        d = proj / ids[idx]
        d.mkdir()
        (d / LOG_NAME).write_bytes(b"M" * 1024)
    (home / "sessions" / "--D-empty--").mkdir(parents=True)
    cache = home / "storages" / "session_projcache" / "sessions"
    cache.mkdir(parents=True)
    for idx in (0, 1):
        meta = {"version": 7, "record": {
            "identity": {"cwd": "D:\\messy"},
            "rows": {"title": {"ver": 1, "seq": 1, "val": "杂乱会话 %d" % idx}},
        }}
        (cache / (ids[idx] + ".json")).write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (home / "storages" / "workspace.json").write_text(json.dumps({
        "unit": {"name": "workspace", "version": 2},
        "global": {
            "defaultWorkspaceId": "wdef",
            "workspaceIds": ["wdef", "w0", "w1", "w-dangling"],
            "archivedSessionIds": [], "pinnedSessionIds": [],
        },
        "tables": {"workspaces": {
            "wdef": {"path": "D:\\default", "title": "default-workspace", "sessionIds": []},
            "w0": {"path": "D:\\m", "title": "工作区", "sessionIds": [ids[0]]},
            "w1": {"path": "D:\\m", "title": "空分组", "sessionIds": []},
        }},
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    return ids


def case_audit_prune(home: Path, _ids: list[str]) -> None:
    ids = build_messy_fixture(home)
    code, out, _err = run(home, "--audit", "--json")
    data = json_of(out) or {}
    equal("--audit exit=0", code, 0)
    equal("--audit 空壳会话", [s["sid"] for s in data.get("shells", [])], [ids[0], ids[1]])
    equal("--audit 未登记会话", [s["sid"] for s in data.get("orphans", [])], [ids[1]])
    ok("--audit 空项目目录",
       any("--D-empty--" in p for p in data.get("empty_project_dirs", [])), str(data.get("empty_project_dirs")))
    equal("--audit 空分组", [w["id"] for w in data.get("workspaces", {}).get("empty", [])], ["w1"])
    equal("--audit 悬挂登记", data.get("workspaces", {}).get("dangling"), ["w-dangling"])

    code, out, _err = run(home, "--list", "--orphans", "--json")
    rows = json_of(out) or []
    equal("--list --orphans exit=0", code, 0)
    equal("--list --orphans 只留未登记", [r["sid"] for r in rows], [ids[1]])
    code, out, _err = run(home, "--details", "--limit", "0")
    ok("--details 单独使用等同 --list", code == 0 and "SESSION ID" in out, out[:200])

    code, out, _err = run(home, "--prune-empty")
    equal("prune-empty dry-run exit=0", code, 0)
    ok("prune-empty dry-run 提示 --yes", "--yes" in out, out[:200])
    ok("prune-empty dry-run 未删空目录", (home / "sessions" / "--D-empty--").is_dir())

    code, out, _err = run(home, "--prune-empty", "--yes", "--json")
    data = json_of(out) or {}
    equal("prune-empty --yes exit=0", code, 0)
    ok("prune-empty 删掉空项目目录", not (home / "sessions" / "--D-empty--").exists())
    equal("prune-empty 删掉空分组", data.get("prune_empty", {}).get("removed_empty_workspaces"), ["w1"])
    equal("prune-empty 修掉悬挂登记", data.get("prune_empty", {}).get("fixed_workspace_ids"), 2)
    ws = ws_data(home)["tables"]["workspaces"]
    ok("prune-empty 保留默认工作区", "wdef" in ws)
    ok("prune-empty 保留有会话的工作区", ws.get("w0", {}).get("sessionIds") == [ids[0]])
    ok("prune-empty 备份存在", bool(data.get("prune_empty", {}).get("backup")))

    code, out, _err = run(home, ids[0], ids[1], "--yes", "--json")
    data = json_of(out) or {}
    equal("自动收尾 purge exit=0", code, 0)
    ok("自动收尾删掉空项目目录", not (home / "sessions" / "--D-messy--").exists())
    ws2 = ws_data(home)["tables"]["workspaces"]
    ok("自动收尾不删空分组", "w0" in ws2 and ws2["w0"]["sessionIds"] == [], str(ws2.keys()))


def case_readonly(home: Path, _ids: list[str]) -> None:
    """日志文件是只读属性/权限时，删除仍应成功（Windows 只读位 / POSIX 444）。"""
    ids = sids()
    shutil.rmtree(home, ignore_errors=True)
    proj = home / "sessions" / "--D-ro--" / ids[0]
    proj.mkdir(parents=True)
    log = proj / LOG_NAME
    log.write_bytes(b"R" * 512)
    os.chmod(log, 0o444)
    cache = home / "storages" / "session_projcache" / "sessions"
    cache.mkdir(parents=True)
    (cache / (ids[0] + ".json")).write_text(json.dumps({"version": 7, "record": {
        "identity": {"cwd": "D:\\ro"},
        "rows": {"title": {"ver": 1, "seq": 1, "val": "只读文件会话"}},
    }}), encoding="utf-8")
    (home / "storages" / "workspace.json").write_text(json.dumps({
        "unit": {"name": "workspace", "version": 2},
        "global": {"archivedSessionIds": [], "pinnedSessionIds": []},
        "tables": {"workspaces": {"w-ro": {"path": "D:\\ro", "sessionIds": [ids[0]]}}},
    }, ensure_ascii=False, indent=2), encoding="utf-8")

    code, _out, _err = run(home, ids[0], "--yes", "--json")
    equal("只读文件会话 exit=0", code, 0)
    ok("只读文件会话目录已删", not proj.exists())
    ok("只读文件会话缓存已删",
       not (cache / (ids[0] + ".json")).exists())


def main(argv=None) -> int:
    try:
        if not sys.stdout.isatty():
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, OSError, ValueError):
        pass
    ap = argparse.ArgumentParser(description="purge_session.py 功能自检（合成 home）")
    ap.add_argument("--keep", action="store_true", help="保留夹具目录供排查")
    ap.add_argument("--workdir", default=None, help="夹具父目录，默认系统临时目录")
    args = ap.parse_args(argv)

    if not SCRIPT.is_file():
        print("找不到脚本: %s" % SCRIPT)
        return 4

    parent = Path(args.workdir).resolve() if args.workdir else Path(tempfile.mkdtemp(prefix="purge-selftest-"))
    home = parent / "home"
    ids = build_fixture(home)
    print("夹具: %s（%d 个会话，2 个 workspace，1 个归档）" % (home, len(ids)))

    for fn in (case_check, case_dry_run, case_guard, case_purge, case_partial, case_archived,
               case_list, case_audit_prune, case_readonly, case_legacy, case_prune):
        try:
            if fn is case_prune:
                pass                             # 自己造备份文件，不依赖夹具
            elif fn is case_legacy:
                ids = build_legacy_fixture(home)
            else:                                # 每个用例都在干净夹具上跑，互不污染
                ids = build_fixture(home)
            fn(home, ids)
        except Exception as exc:                 # 单个用例炸掉不影响其余结果汇总
            ok("%s 未抛异常" % fn.__name__, False, repr(exc))

    failed = [r for r in RESULTS if not r[0]]
    for good, name, detail in RESULTS:
        print(("  PASS  " if good else "  FAIL  ") + name + (("   <- " + detail) if detail else ""))
    print("")
    print("%d/%d 通过" % (len(RESULTS) - len(failed), len(RESULTS)))
    if not args.keep:
        shutil.rmtree(parent, ignore_errors=True)
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
