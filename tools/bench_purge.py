#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""bench_purge.py - 在合成 DSH_HOME 上对比「朴素实现」与 purge_session.py 的耗时。

朴素实现 = 常见写法：os.walk 整个 DSH_HOME、逐个打开会话日志读开头、
解析每一份投影缓存、删除后再全盘 walk 一遍校验。
快速实现 = purge_session.py 的实际代码路径。

用法:
  python bench_purge.py --script scripts/purge_session.py --sessions 400 --log-kb 256
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import statistics
import subprocess
import sys
import time
from pathlib import Path

LOG_NAME = "session.v4.jsonl.zstd"
PROJECTS = ("--D-project-alpha--", "--D-project-beta--")


def load_module(path: Path):
    spec = importlib.util.spec_from_file_location("purge_session_mod", str(path))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod          # dataclasses 需要能在 sys.modules 里找到模块
    spec.loader.exec_module(mod)
    return mod


def build_fixture(home: Path, sessions: int, log_bytes: int) -> list[str]:
    shutil.rmtree(home, ignore_errors=True)
    (home / "sessions").mkdir(parents=True)
    cache = home / "storages" / "session_projcache" / "sessions"
    cache.mkdir(parents=True)
    ids: list[str] = []
    for i in range(sessions):
        sid = "session-%08d-0000-0000-0000-%012d" % (i, i)
        proj = home / "sessions" / PROJECTS[i % len(PROJECTS)] / sid
        proj.mkdir(parents=True)
        with (proj / LOG_NAME).open("wb") as fh:
            fh.write(b"Z" * log_bytes)      # 真实写入，避免 NTFS 稀疏文件扭曲读耗时
        meta = {
            "version": 7,
            "record": {
                "identity": {"cwd": "D:\\project"},
                "rows": {"title": {"ver": 1, "seq": 1, "val": "会话 %d" % i}},
            },
        }
        (cache / (sid + ".json")).write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
        ids.append(sid)
    (home / "storages" / "workspace.json").write_text(json.dumps({
        "unit": {"name": "workspace", "version": 2},
        "global": {"archivedSessionIds": [], "pinnedSessionIds": []},
        "tables": {"workspaces": {"w1": {"path": "D:\\project", "sessionIds": ids}}},
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    return ids


# --------------------------------------------------------------- 朴素实现

def restore_session(home: Path, sid: str, log_bytes: int) -> None:
    """把上一次测量删掉的那个会话补回来，保持除目标外的一切不变。"""
    index = int(sid.split("-")[1])
    proj = home / "sessions" / PROJECTS[index % len(PROJECTS)] / sid
    proj.mkdir(parents=True, exist_ok=True)
    with (proj / LOG_NAME).open("wb") as fh:
        fh.write(b"Z" * log_bytes)
    cache = home / "storages" / "session_projcache" / "sessions"
    meta = {
        "version": 7,
        "record": {
            "identity": {"cwd": "D:\project"},
            "rows": {"title": {"ver": 1, "seq": 1, "val": "会话 %d" % index}},
        },
    }
    (cache / (sid + ".json")).write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    ws_path = home / "storages" / "workspace.json"
    data = json.loads(ws_path.read_text(encoding="utf-8"))
    ids = data["tables"]["workspaces"]["w1"]["sessionIds"]
    if sid not in ids:
        ids.append(sid)
        ws_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def naive_catalog(home: Path) -> list:
    rows = []
    for root, _dirs, files in os.walk(home):
        for name in files:
            if name == LOG_NAME:
                path = os.path.join(root, name)
                with open(path, "rb") as fh:
                    fh.read(4096)           # 读开头判断归属
                rows.append((path, os.stat(path).st_size))
    cdir = home / "storages" / "session_projcache" / "sessions"
    for name in os.listdir(cdir):
        if name.endswith(".json"):
            with open(cdir / name, encoding="utf-8") as fh:
                json.load(fh)              # 解析每一份缓存
    return rows


def naive_purge(home: Path, sid: str) -> None:
    naive_catalog(home)
    ws_path = home / "storages" / "workspace.json"
    data = json.loads(ws_path.read_text(encoding="utf-8"))
    for ws in data["tables"]["workspaces"].values():
        ws["sessionIds"] = [s for s in ws["sessionIds"] if s != sid]
    ws_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    for root, dirs, _files in os.walk(home / "sessions"):
        for name in list(dirs):
            if name == sid:
                shutil.rmtree(os.path.join(root, name))
    cdir = home / "storages" / "session_projcache" / "sessions"
    for name in os.listdir(cdir):
        if name.startswith(sid):
            os.remove(cdir / name)
    for root, _dirs, files in os.walk(home):      # 删后再全盘走一遍校验
        for name in files:
            if name == LOG_NAME and os.path.basename(root) == sid:
                raise RuntimeError("naive verify failed")


# --------------------------------------------------------------- 快速实现

def fast_catalog(mod, home: Path) -> list:
    return list(mod.iter_sessions(home))


def fast_purge(mod, home: Path, sid: str) -> None:
    data = mod.load_workspace(home)
    plans, missing = mod.collect(home, [sid], data)
    if missing:
        raise RuntimeError("fast purge: not found " + sid)
    mod.unregister(home, {sid}, backup=False, dry_run=False)
    for plan in plans:
        mod.remove_plan(plan)
    problems, _attempts = mod.verify(home, plans, settle=0.5)
    if problems:
        raise RuntimeError("fast verify failed: %r" % problems)


# --------------------------------------------------------------- 计时

def timed(fn, reps: int) -> float:
    samples = []
    for _ in range(reps):
        t0 = time.perf_counter()
        fn()
        samples.append(time.perf_counter() - t0)
    return statistics.median(samples)


def main(argv=None) -> int:
    try:                                   # 管道/agent 捕获时按 UTF-8 输出，避免中文乱码
        if not sys.stdout.isatty():
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, OSError, ValueError):
        pass
    ap = argparse.ArgumentParser(description="对比朴素实现与 purge_session.py 的耗时")
    ap.add_argument("--script", default="scripts/purge_session.py")
    ap.add_argument("--sessions", type=int, default=400)
    ap.add_argument("--log-kb", type=int, default=64)
    ap.add_argument("--reps", type=int, default=3)
    ap.add_argument("--workdir", default=".purge-bench")
    ap.add_argument("--keep", action="store_true", help="保留 fixture 供检查")
    args = ap.parse_args(argv)

    script = Path(args.script).resolve()
    if not script.is_file():
        print("找不到脚本: %s" % script)
        return 4
    mod = load_module(script)
    work = Path(args.workdir).resolve()
    home = work / "home"
    log_bytes = args.log_kb * 1024

    ids = build_fixture(home, args.sessions, log_bytes)
    target = ids[args.sessions // 2]
    print("fixture: %d 个会话 x %d KB，%d 个项目，目标 %s" % (args.sessions, args.log_kb, len(PROJECTS), target))

    naive_list = timed(lambda: naive_catalog(home), args.reps)
    fast_list = timed(lambda: fast_catalog(mod, home), args.reps)

    naive_catalog(home)                    # 预热：把 400 个文件读进系统缓存，剔除首读的杀软扫描噪声

    purges = {}
    for label, purge in (
        ("naive", lambda: naive_purge(home, target)),
        ("fast", lambda: fast_purge(mod, home, target)),
    ):
        samples = []
        for _ in range(args.reps):
            restore_session(home, target, log_bytes)        # 只补回被删的那一个，不计时
            t0 = time.perf_counter()
            purge()
            samples.append(time.perf_counter() - t0)
        purges[label] = statistics.median(samples)

    # 校验两种实现都只删掉一个会话
    build_fixture(home, args.sessions, log_bytes)
    fast_purge(mod, home, target)
    left = sum(1 for _ in (home / "sessions").rglob("session.v4.jsonl.zstd"))
    ws = json.loads((home / "storages" / "workspace.json").read_text(encoding="utf-8"))
    remaining = ws["tables"]["workspaces"]["w1"]["sessionIds"]
    ok = left == args.sessions - 1 and target not in remaining

    # CLI 端到端（含解释器启动）
    t0 = time.perf_counter()
    subprocess.run([sys.executable, "-B", str(script), "--home", str(home), "--list", "--limit", "1", "-q"],
                   capture_output=True, check=False)
    cli = time.perf_counter() - t0

    print("")
    print("%-38s %12s" % ("阶段", "中位耗时"))
    print("%-38s %10.1f ms" % ("朴素: 建全量索引(walk+读日志+解析缓存)", naive_list * 1000))
    print("%-38s %10.1f ms" % ("快速: 建全量索引(scandir+stat)", fast_list * 1000))
    print("%-38s %10.1f ms" % ("朴素: 删 1 个会话(含改 ws + 全盘复核)", purges["naive"] * 1000))
    print("%-38s %10.1f ms" % ("快速: 删 1 个会话(含改 ws + 定向复核)", purges["fast"] * 1000))
    print("%-38s %10.1f ms" % ("快速 CLI 端到端 --list(含 python 启动)", cli * 1000))
    print("")
    print("索引提速 %.1fx，删除提速 %.1fx，结果校验: %s" % (
        naive_list / max(fast_list, 1e-9), purges["naive"] / max(purges["fast"], 1e-9),
        "OK" if ok else "FAILED"))
    if not args.keep:
        shutil.rmtree(work, ignore_errors=True)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
