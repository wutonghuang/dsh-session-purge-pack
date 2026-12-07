#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""purge_session.py - 按 Session ID 彻底删除 DSH 会话（零依赖，默认 dry-run）。

一次调用删掉三处：
  1. 会话日志目录  <DSH_HOME>/sessions/<project>/<session-id>/
  2. 投影缓存文件  <DSH_HOME>/storages/session_projcache/sessions/<id>.json（含 .bak）
  3. workspace.json 的记账（workspaces[*].sessionIds / archivedSessionIds / pinnedSessionIds）

只读对账（--check）：把「日志目录 / 投影缓存 / workspace 登记」三处对一遍，
列出幽灵缓存（有缓存没日志，可回收空间）、幽灵登记（有登记没日志）、
缺缓存（有日志没缓存）与未登记会话（正常：子代理/旧工作区），不写任何文件。

只读体检（--audit）：在 --check 之上把「可清理但不会被 --check 判成漂移」的东西
也列出来——空壳会话（日志 < 4 KB）、未登记会话（不在任何 workspace，侧栏看不到）、
空项目目录、空工作区分组、悬挂的 global.workspaceIds，并给出可回收空间与建议命令。

收尾清理（--prune-empty）：删会话之后自动（或单独执行）清掉空项目目录、空的非默认
工作区分组与悬挂 workspaceIds。默认删除后即收尾，用 --keep-empty 关闭。

为什么快（也是本脚本唯一的设计取舍）：
  * 不遍历 DSH_HOME。定位一个会话只需 O(项目数) 次 stat；缓存目录只 scandir 一次。
  * 不读会话日志正文。日志是 zstd 压缩的几 MB 大文件，读它才是所有朴素实现里最慢的一步。
  * --list 只 stat 不解析；只有 --details 才解析缓存 JSON（每个 8~30 KB）。
  * 只备份 workspace.json（KB 级），不复制会话日志本体。
  * 一条命令从定位、校验、删文件到删后复核全部做完，避免反复起进程、反复扫盘。

退出码：0 成功 / 2 未找到或 --check 发现漂移 / 3 拒绝执行 / 4 运行错误
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import stat
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

LOG_NAME = "session.v4.jsonl.zstd"
PREFIX = "session-"
SHELL_BYTES = 4096          # 日志小于 4 KB 视为空壳（只有建会话的头几行，没有实质对话）
VERSION = "2.4.0"


# --------------------------------------------------------------------------- 布局

def sessions_root(home: Path) -> Path:
    return home / "sessions"


def cache_root(home: Path) -> Path:
    return home / "storages" / "session_projcache" / "sessions"


def workspace_file(home: Path) -> Path:
    return home / "storages" / "workspace.json"


def backup_root(home: Path) -> Path:
    return home / "purge-backups"


def norm_sid(text: str) -> str:
    s = (text or "").strip()
    if not s:
        raise ValueError("空的 session id")
    return s if s.startswith(PREFIX) else PREFIX + s


def cache_names(sid: str) -> list[str]:
    bare = sid[len(PREFIX):] if sid.startswith(PREFIX) else sid
    out: list[str] = []
    for base in (sid, bare):
        for suffix in (".json", ".json.bak"):
            name = base + suffix
            if name not in out:
                out.append(name)
    return out


def cache_sid(name: str) -> str:
    """把缓存文件名归一成 session-<uuid>。

    实测缓存落地名是 session-<uuid>.json（带前缀），也可能出现不带前缀的
    <uuid>.json 与 .json.bak；三种都归一到同一种 id，避免对账时漏判。
    """
    base = (name or "").strip()
    for suffix in (".json.bak", ".json"):
        if base.endswith(suffix):
            base = base[: -len(suffix)]
            break
    base = base.strip()
    if not base:
        return ""
    return base if base.startswith(PREFIX) else PREFIX + base


def bare_sid(sid: str) -> str:
    return sid[len(PREFIX):] if sid.startswith(PREFIX) else sid


def dir_names(sid: str) -> list[str]:
    """日志目录的两种命名形态。

    实测同一台机器上并存：旧会话的目录是裸 uuid（如 1d1a85f1-…），新会话是
    session-<uuid>；只按一种形态找会漏掉另一批，表现为 log 定位为空却删了缓存。
    """
    names: list[str] = []
    for name in (sid, bare_sid(sid)):
        if name and name not in names:
            names.append(name)
    return names


def same_sid(a: str, b: str) -> bool:
    """workspace.json 里可能存裸 uuid 也可能存带前缀的 id，统一归一后比较。"""
    return cache_sid(a) == cache_sid(b)


# --------------------------------------------------------------------------- 输出

def configure_output() -> None:
    """stdout 被管道（agent、CI、重定向）捕获时统一按 UTF-8 输出。

    Windows 上 Python 对管道默认用 ANSI 码页（GBK），而 DSH 的 pwsh 捕获按
    UTF-8 解码，中文标题会变成乱码；这里只在非 TTY 时改写编码。
    """
    try:
        if sys.stdout.isatty():
            return
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, OSError, ValueError):
        pass


def emit(text: str = "") -> None:
    try:
        print(text)
    except UnicodeEncodeError:
        enc = sys.stdout.encoding or "utf-8"
        print(text.encode(enc, "replace").decode(enc, "replace"))


def fmt_size(n: int) -> str:
    if n <= 0:
        return "-"
    units = ("B", "KB", "MB", "GB", "TB")
    size = float(n)
    for unit in units:
        if size < 1024 or unit == units[-1]:
            return ("%d %s" % (size, unit)) if unit == "B" else ("%.1f %s" % (size, unit))
        size /= 1024.0
    return "%d B" % n


def fmt_time(ts: float) -> str:
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M")


def _take(items: list, limit: int) -> list:
    return items[:limit] if limit and limit > 0 else items


# --------------------------------------------------------------------------- 定位

@dataclass
class Plan:
    sid: str
    dirs: list[Path] = field(default_factory=list)
    caches: list[Path] = field(default_factory=list)
    workspaces: list[dict] = field(default_factory=list)   # [{"id", "before", "after"}]
    archived: bool = False
    pinned: bool = False
    title: str = ""
    cwd: str = ""
    log_bytes: int = 0
    cache_bytes: int = 0

    @property
    def found(self) -> bool:
        return bool(self.dirs or self.caches or self.workspaces or self.archived or self.pinned)

    def as_dict(self) -> dict:
        return {
            "sid": self.sid,
            "title": self.title,
            "cwd": self.cwd,
            "log_dirs": [str(p) for p in self.dirs],
            "caches": [str(p) for p in self.caches],
            "log_bytes": self.log_bytes,
            "cache_bytes": self.cache_bytes,
            "workspaces": self.workspaces,
            "archived": self.archived,
            "pinned": self.pinned,
        }


def iter_projects(home: Path) -> list[Path]:
    try:
        with os.scandir(sessions_root(home)) as it:
            return [Path(e.path) for e in it if e.is_dir(follow_symlinks=False)]
    except FileNotFoundError:
        return []
    except OSError:
        return []


def locate(home: Path, sid: str) -> Plan:
    plan = Plan(sid=sid)
    for proj in iter_projects(home):
        for name in dir_names(sid):
            cand = proj / name
            try:
                if cand.is_dir():
                    plan.dirs.append(cand)
            except OSError:
                continue
    for name in cache_names(sid):
        p = cache_root(home) / name
        try:
            if p.is_file():
                plan.caches.append(p)
        except OSError:
            continue
    return plan


def cache_index(home: Path) -> dict[str, tuple[Path, int]]:
    """一次 scandir 拿到缓存文件名和大小，后续列表不再逐条 stat。"""
    idx: dict[str, tuple[Path, int]] = {}
    try:
        with os.scandir(cache_root(home)) as it:
            for e in it:
                if e.is_file(follow_symlinks=False):
                    try:
                        size = e.stat(follow_symlinks=False).st_size
                    except OSError:
                        size = 0
                    idx.setdefault(e.name, (Path(e.path), size))
    except (FileNotFoundError, OSError):
        pass
    return idx


def dir_size(path: Path) -> int:
    try:
        total = 0
        for root, _dirs, files in os.walk(path):
            for name in files:
                try:
                    total += os.stat(os.path.join(root, name)).st_size
                except OSError:
                    pass
        return total
    except OSError:
        return 0


def read_cache_meta(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    record = (data or {}).get("record") or {}
    rows = record.get("rows") or {}
    title = ((rows.get("title") or {}).get("val")) or ""
    cwd = ((record.get("identity") or {}).get("cwd")) or ""
    return {"title": str(title), "cwd": str(cwd)}


# --------------------------------------------------------------------------- workspace.json

def load_workspace(home: Path):
    path = workspace_file(home)
    if not path.is_file():
        return None
    try:
        with path.open("r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def ws_index(data) -> dict[str, list[str]]:
    """会话 → 登记它的 workspace id 列表（key 已归一为 session-<uuid>）。"""
    idx: dict[str, list[str]] = {}
    tables = (data or {}).get("tables") or {}
    for wid, ws in (tables.get("workspaces") or {}).items():
        for sid in ws.get("sessionIds") or []:
            idx.setdefault(cache_sid(sid), []).append(wid)
    return idx


def membership(data, sid: str) -> list[dict]:
    """该会话在每个登记它的 workspace 里的数量变化，dry-run 时直接可见。"""
    out: list[dict] = []
    tables = (data or {}).get("tables") or {}
    for wid, ws in (tables.get("workspaces") or {}).items():
        cur = ws.get("sessionIds") or []
        hits = sum(1 for s in cur if same_sid(s, sid))
        if hits:
            out.append({"id": wid, "before": len(cur), "after": len(cur) - hits})
    return out


def workspace_view(data) -> dict:
    """只读视图：空工作区分组、悬挂 workspaceIds、默认工作区是否还在。"""
    tables = ((data or {}).get("tables") or {}).get("workspaces") or {}
    g = (data or {}).get("global") or {}
    default_id = g.get("defaultWorkspaceId") or ""
    empty = [
        {"id": wid, "title": ws.get("title") or "", "path": ws.get("path") or ""}
        for wid, ws in tables.items()
        if not (ws.get("sessionIds") or []) and wid != default_id
    ]
    dangling = [wid for wid in (g.get("workspaceIds") or []) if wid not in tables]
    return {
        "default": default_id,
        "default_present": (default_id in tables) if default_id else False,
        "empty": empty,
        "dangling": dangling,
    }


def empty_project_dirs(home: Path) -> list[Path]:
    """sessions/ 下已经没有任何条目的项目目录（删会话后留下的空壳）。"""
    out: list[Path] = []
    for proj in iter_projects(home):
        try:
            with os.scandir(proj) as it:
                has_any = any(True for _ in it)
        except OSError:
            continue
        if not has_any:
            out.append(proj)
    return out


def prune_empty(home: Path, *, dry_run: bool, backup: bool, workspaces: bool = True) -> dict:
    """收尾：空项目目录（始终）+ 可选空工作区分组 / 悬挂 workspaceIds。

    只处理没有任何条目的项目目录与 sessionIds 为空的非默认工作区；有会话的分组、
    默认工作区一律不动。dry_run=True 时只统计不落盘。
    删会话后的自动收尾只清空目录（workspaces=False），分组由 --prune-empty 显式清理，
    避免删一个会话就悄悄抹掉用户的分组。
    """
    dirs = empty_project_dirs(home)
    removed_dirs: list[str] = []
    if not dry_run:
        for d in dirs:
            err = _with_retry(lambda path=d: os.rmdir(path))
            if err is None:
                removed_dirs.append(str(d))
    data = load_workspace(home)
    result = {
        "dry_run": dry_run,
        "project_dirs": [str(d) for d in dirs],
        "removed_project_dirs": removed_dirs,
        "empty_workspaces": [],
        "removed_empty_workspaces": [],
        "dangling_workspace_ids": [],
        "fixed_workspace_ids": 0,
        "backup": None,
    }
    if data is None:
        return result
    view = workspace_view(data)
    result["empty_workspaces"] = view["empty"]
    result["dangling_workspace_ids"] = view["dangling"]
    if not workspaces:
        return result
    if dry_run or not (view["empty"] or view["dangling"]):
        return result
    tables = data.setdefault("tables", {}).setdefault("workspaces", {})
    for item in view["empty"]:
        tables.pop(item["id"], None)
        result["removed_empty_workspaces"].append(item["id"])
    keep = set(tables)
    g = data.setdefault("global", {})
    before = len(g.get("workspaceIds") or [])
    g["workspaceIds"] = [wid for wid in (g.get("workspaceIds") or []) if wid in keep]
    result["fixed_workspace_ids"] = before - len(g["workspaceIds"])
    if not (result["removed_empty_workspaces"] or result["fixed_workspace_ids"]):
        return result
    path = workspace_file(home)
    if backup:
        bdir = backup_root(home)
        bdir.mkdir(parents=True, exist_ok=True)
        bp = bdir / (datetime.now().strftime("%Y%m%d-%H%M%S") + "-workspace.json")
        shutil.copy2(path, bp)
        result["backup"] = str(bp)
    tmp = path.with_name(path.name + ".tmp-%d" % os.getpid())
    with tmp.open("w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    os.replace(tmp, path)
    return result


def print_prune_empty(res: dict, as_json: bool) -> None:
    if as_json:
        emit(json.dumps({"prune_empty": res}, ensure_ascii=False, indent=2))
        return
    n_dirs = len(res["project_dirs"])
    n_ws = len(res["empty_workspaces"])
    n_dang = len(res["dangling_workspace_ids"])
    if res["dry_run"]:
        emit("[prune-empty] 空项目目录 %d 个、空工作区分组 %d 个、悬挂 workspaceIds %d 个；加 --yes 执行" % (
            n_dirs, n_ws, n_dang))
        for item in res["empty_workspaces"]:
            emit("  空分组: %s  %s" % (item["id"], item["title"]))
        return
    if not (res["removed_project_dirs"] or res["removed_empty_workspaces"] or res["fixed_workspace_ids"]):
        emit("[prune-empty] 没有需要清理的空目录/空分组")
        return
    emit("[prune-empty] 删除空项目目录 %d 个、空工作区分组 %d 个、同步修正 workspaceIds %d 条；备份 %s" % (
        len(res["removed_project_dirs"]), len(res["removed_empty_workspaces"]),
        res["fixed_workspace_ids"], res["backup"] or "无"))


def unregister(home: Path, sids: set[str], *, backup: bool, dry_run: bool):
    """从 workspace.json 移除会话记账。

    返回 (workspace 变化, global 变化, 备份路径)；workspace 变化形如
    [{"id": wid, "before": 2, "after": 0}]，便于打印「2→0」明细。
    """
    data = load_workspace(home)
    if data is None:
        return [], [], None
    wanted = {cache_sid(s) for s in sids}
    changed: list[dict] = []
    tables = data.setdefault("tables", {}).setdefault("workspaces", {})
    for wid, ws in tables.items():
        cur = ws.get("sessionIds") or []
        keep = [s for s in cur if cache_sid(s) not in wanted]
        if len(keep) != len(cur):
            ws["sessionIds"] = keep
            changed.append({"id": wid, "before": len(cur), "after": len(keep)})
    g = data.setdefault("global", {})
    global_changed: list[dict] = []
    for key in ("archivedSessionIds", "pinnedSessionIds"):
        cur = g.get(key) or []
        keep = [s for s in cur if cache_sid(s) not in wanted]
        if len(keep) != len(cur):
            g[key] = keep
            global_changed.append({"key": key, "before": len(cur), "after": len(keep)})
    if not changed and not global_changed:
        return [], [], None
    if dry_run:
        return changed, global_changed, None
    path = workspace_file(home)
    backup_path = None
    if backup:
        bdir = backup_root(home)
        bdir.mkdir(parents=True, exist_ok=True)
        backup_path = bdir / (datetime.now().strftime("%Y%m%d-%H%M%S") + "-workspace.json")
        shutil.copy2(path, backup_path)
    tmp = path.with_name(path.name + ".tmp-%d" % os.getpid())
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    with tmp.open("w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    os.replace(tmp, path)                     # 原子替换；不再 fsync，省掉一次刷盘（约 100 ms）
    return changed, global_changed, backup_path


# --------------------------------------------------------------------------- 列表

def iter_sessions(home: Path):
    idx = cache_index(home)
    for proj in iter_projects(home):
        try:
            with os.scandir(proj) as it:
                entries = [e for e in it if e.is_dir(follow_symlinks=False)]
        except OSError:
            continue
        for entry in entries:
            try:
                st = entry.stat(follow_symlinks=False)
            except OSError:
                continue
            log = Path(entry.path) / LOG_NAME
            try:
                log_bytes = log.stat().st_size
            except OSError:
                log_bytes = 0
            cache_path = None
            cache_bytes = 0
            for name in cache_names(entry.name):
                hit = idx.get(name)
                if hit is not None:
                    cache_path, cache_bytes = hit
                    break
            yield {
                "sid": entry.name,
                "sid_norm": cache_sid(entry.name),
                "project": proj.name,
                "path": entry.path,
                "mtime": st.st_mtime,
                "log_bytes": log_bytes,
                "cache_bytes": cache_bytes,
                "cache": str(cache_path) if cache_path else "",
            }


def annotate_registration(home: Path, rows: list[dict]) -> None:
    """给 --list 的行补上 workspace 登记与归档/置顶状态，省掉再读一遍 workspace.json。"""
    data = load_workspace(home)
    idx = ws_index(data)
    g = (data or {}).get("global") or {}
    archived = {cache_sid(s) for s in (g.get("archivedSessionIds") or [])}
    pinned = {cache_sid(s) for s in (g.get("pinnedSessionIds") or [])}
    for row in rows:
        key = row.get("sid_norm") or cache_sid(row["sid"])
        row["workspaces"] = idx.get(key, [])
        row["archived"] = key in archived
        row["pinned"] = key in pinned


def print_list(home: Path, rows: list[dict], details: bool, limit: int, as_json: bool) -> None:
    if as_json:
        emit(json.dumps(rows, ensure_ascii=False, indent=2))
        return
    if not rows:
        emit("没有找到任何会话（DSH_HOME=%s）" % home)
        return
    shown = rows[:limit] if limit and limit > 0 else rows
    emit("%-42s %9s %9s %3s  %-16s  %s" % ("SESSION ID", "LOG", "CACHE", "WS", "MTIME", "PROJECT"))
    for row in shown:
        flags = []
        if row.get("archived"):
            flags.append("archived")
        if row.get("pinned"):
            flags.append("pinned")
        if row["log_bytes"] < SHELL_BYTES:
            flags.append("empty")
        if not (row.get("workspaces") or []):
            flags.append("orphan")
        project = row["project"] + (("  [" + ",".join(flags) + "]") if flags else "")
        emit("%-42s %9s %9s %3d  %-16s  %s" % (
            row["sid"], fmt_size(row["log_bytes"]), fmt_size(row["cache_bytes"]),
            len(row.get("workspaces") or []), fmt_time(row["mtime"]), project,
        ))
        if details:
            title = (row.get("title") or "").strip()
            cwd = (row.get("cwd") or "").strip()
            emit("%-42s %s" % ("", ("title=%s" % title) if title else "title=-"))
            if cwd:
                emit("%-42s %s" % ("", "cwd=%s" % cwd))
            if row.get("workspaces"):
                emit("%-42s %s" % ("", "ws=" + ", ".join(row["workspaces"])))
    if len(shown) < len(rows):
        emit("... 还有 %d 个，用 --limit 0 看全部" % (len(rows) - len(shown)))


# --------------------------------------------------------------------------- 三处对账

def audit(home: Path) -> dict:
    """只读对账：日志目录 / 投影缓存 / workspace 登记。不写任何文件。"""
    logs = {(row.get("sid_norm") or cache_sid(row["sid"])): row for row in iter_sessions(home)}
    caches: dict[str, dict] = {}
    for name, (path, size) in cache_index(home).items():
        sid = cache_sid(name)
        if not sid:
            continue
        item = caches.setdefault(sid, {"sid": sid, "json": "", "bak": "", "bytes": 0})
        item["bytes"] += size
        if name.endswith(".bak"):
            item["bak"] = str(path)
        else:
            item["json"] = str(path)

    ws_path = workspace_file(home)
    data = load_workspace(home)
    ws_error = "workspace.json 无法解析（登记视图不可用）: %s" % ws_path if (data is None and ws_path.is_file()) else ""

    reg = ws_index(data)
    g = (data or {}).get("global") or {}
    archived = {cache_sid(s) for s in (g.get("archivedSessionIds") or [])}
    pinned = {cache_sid(s) for s in (g.get("pinnedSessionIds") or [])}
    registered = set(reg) | archived | pinned

    ghost_caches = [caches[s] for s in sorted(caches) if s not in logs]
    ghost_regs = [
        {"sid": sid, "workspaces": reg.get(sid, []), "archived": sid in archived, "pinned": sid in pinned}
        for sid in sorted(registered) if sid not in logs
    ]
    missing_cache = [{"sid": sid, "path": row["path"]} for sid, row in logs.items() if sid not in caches]
    unregistered = sorted(sid for sid in logs if sid not in registered)
    shells = [
        {"sid": sid, "log_bytes": row["log_bytes"], "cache_bytes": row["cache_bytes"],
         "project": row["project"], "path": row["path"]}
        for sid, row in sorted(logs.items()) if row["log_bytes"] < SHELL_BYTES
    ]
    orphans = [
        {"sid": sid, "log_bytes": logs[sid]["log_bytes"], "cache_bytes": logs[sid]["cache_bytes"],
         "project": logs[sid]["project"], "path": logs[sid]["path"]}
        for sid in unregistered
    ]
    view = workspace_view(data)
    empty_dirs = [str(p) for p in empty_project_dirs(home)]

    return {
        "home": str(home),
        "counts": {
            "log_dirs": len(logs),
            "caches": sum(1 for c in caches.values() if c["json"]),
            "cache_bak": sum(1 for c in caches.values() if c["bak"]),
            "registered": len(registered),
        },
        "ghost_caches": ghost_caches,
        "ghost_registrations": ghost_regs,
        "missing_cache": missing_cache,
        "unregistered": unregistered,
        "shells": shells,
        "orphans": orphans,
        "empty_project_dirs": empty_dirs,
        "workspaces": view,
        "reclaim_bytes": sum(c["bytes"] for c in ghost_caches),
        "workspace_error": ws_error,
    }


def print_check(home: Path, result: dict, details: bool, as_json: bool) -> None:
    if as_json:
        emit(json.dumps(result, ensure_ascii=False, indent=2))
        return
    counts = result["counts"]
    limit = 0 if details else 10
    emit("DSH_HOME: %s" % home)
    emit("日志目录 %d / 缓存 %d（另有 .bak %d）/ 会话登记 %d" % (
        counts["log_dirs"], counts["caches"], counts["cache_bak"], counts["registered"]))
    if result["workspace_error"]:
        emit("警告: " + result["workspace_error"])
    emit("")

    ghosts = result["ghost_caches"]
    emit("=== 幽灵缓存（缓存有、日志没有）===")
    if ghosts:
        for c in _take(ghosts, limit):
            emit("  %-44s %9s  %s" % (c["sid"], fmt_size(c["bytes"]), c["json"] or c["bak"]))
        if limit and len(ghosts) > limit:
            emit("  ... 还有 %d 个，用 --details 列全" % (len(ghosts) - limit))
        emit("  小计 %d 个，共 %s；清理: 传入这些 id 加 --yes（可一次多个）" % (
            len(ghosts), fmt_size(result["reclaim_bytes"])))
    else:
        emit("  小计 0 个")
    emit("")

    regs = result["ghost_registrations"]
    emit("=== 幽灵登记（登记有、日志没有）===")
    if regs:
        for item in _take(regs, limit):
            flags = []
            if item["archived"]:
                flags.append("archived")
            if item["pinned"]:
                flags.append("pinned")
            emit("  %-44s ws=%s%s" % (item["sid"], ", ".join(item["workspaces"]) or "-",
                                      ("  [" + ",".join(flags) + "]") if flags else ""))
        if limit and len(regs) > limit:
            emit("  ... 还有 %d 个，用 --details 列全" % (len(regs) - limit))
        emit("  小计 %d 个；清理: 传入这些 id 加 --yes（会一并清掉 workspace 记账）" % len(regs))
    else:
        emit("  小计 0 个")
    emit("")

    miss = result["missing_cache"]
    emit("=== 日志有、缓存没有 ===")
    if miss:
        for item in _take(miss, limit):
            emit("  %-44s %s" % (item["sid"], item["path"]))
        if limit and len(miss) > limit:
            emit("  ... 还有 %d 个，用 --details 列全" % (len(miss) - limit))
        emit("  %d 个（正常：缓存可能随实例重启重建；删会话不受影响）" % len(miss))
    else:
        emit("  0 个")
    emit("")

    unreg = result["unregistered"]
    emit("=== 有日志但未登记（正常：子代理 / 旧工作区会话）===")
    if unreg:
        if details:
            for sid in unreg:
                emit("  %s" % sid)
        emit("  %d 个%s" % (len(unreg), "" if details else "（--details 列出 id）"))
    else:
        emit("  0 个")
    emit("")

    shells = result["shells"]
    orphans = result["orphans"]
    empty_dirs = result["empty_project_dirs"]
    view = result["workspaces"]
    if shells or orphans or empty_dirs or view["empty"] or view["dangling"]:
        emit("=== 可回收（--audit 看明细）===")
        if shells:
            emit("  空壳会话 %d 个" % len(shells))
        if orphans:
            emit("  未登记会话 %d 个（侧栏不可见）" % len(orphans))
        if empty_dirs:
            emit("  空项目目录 %d 个" % len(empty_dirs))
        if view["empty"]:
            emit("  空工作区分组 %d 个" % len(view["empty"]))
        if view["dangling"]:
            emit("  悬挂 workspaceIds %d 条" % len(view["dangling"]))
        emit("  收尾: --prune-empty --yes（清空目录/空分组），或把这些 id 传给本脚本删除")
        emit("")

    drift = len(ghosts) + len(regs)
    if drift:
        emit("结论: 存在漂移 —— 幽灵缓存 %d 个（可回收 %s）/ 幽灵登记 %d 个" % (
            len(ghosts), fmt_size(result["reclaim_bytes"]), len(regs)))
    else:
        emit("结论: 三处一致，无漂移")


# --------------------------------------------------------------------------- 体检

def print_audit(home: Path, result: dict, details: bool, as_json: bool) -> None:
    """只读体检：把 --check 不判漂移、但实际可以清掉的东西一次列全。"""
    if as_json:
        emit(json.dumps(result, ensure_ascii=False, indent=2))
        return
    counts = result["counts"]
    limit = 0 if details else 20
    emit("DSH_HOME: %s" % home)
    emit("日志目录 %d / 缓存 %d（另有 .bak %d）/ 会话登记 %d" % (
        counts["log_dirs"], counts["caches"], counts["cache_bak"], counts["registered"]))
    if result["workspace_error"]:
        emit("警告: " + result["workspace_error"])
    emit("")

    total = 0
    shells = result["shells"]
    emit("=== 空壳会话（日志 < %s，没有实质对话）===" % fmt_size(SHELL_BYTES))
    if shells:
        for item in _take(shells, limit):
            emit("  %-44s %9s  %s" % (item["sid"], fmt_size(item["log_bytes"]), item["project"]))
        if limit and len(shells) > limit:
            emit("  ... 还有 %d 个，用 --details 列全" % (len(shells) - limit))
        total += sum(s["log_bytes"] + s["cache_bytes"] for s in shells)
        emit("  小计 %d 个；清理: 传入这些 id 加 --yes" % len(shells))
    else:
        emit("  小计 0 个")
    emit("")

    orphans = result["orphans"]
    emit("=== 未登记会话（不在任何 workspace，侧栏看不到）===")
    if orphans:
        for item in _take(orphans, limit):
            emit("  %-44s %9s  %s" % (item["sid"], fmt_size(item["log_bytes"]), item["project"]))
        if limit and len(orphans) > limit:
            emit("  ... 还有 %d 个，用 --details 列全" % (len(orphans) - limit))
        total += sum(s["log_bytes"] + s["cache_bytes"] for s in orphans)
        emit("  小计 %d 个；清理: 传入这些 id 加 --yes（或 --orphans --list 查看）" % len(orphans))
    else:
        emit("  小计 0 个")
    emit("")

    dirs = result["empty_project_dirs"]
    emit("=== 空项目目录（sessions/ 下 0 条目）===")
    if dirs:
        for path in _take(dirs, limit):
            emit("  " + path)
        emit("  小计 %d 个；清理: --prune-empty --yes" % len(dirs))
    else:
        emit("  小计 0 个")
    emit("")

    view = result["workspaces"]
    emit("=== 空工作区分组 / 悬挂登记 ===")
    if view["empty"]:
        for item in _take(view["empty"], limit):
            emit("  空分组  %s  %s" % (item["id"], item["title"]))
    if view["dangling"]:
        for wid in _take(view["dangling"], limit):
            emit("  悬挂 id %s（global.workspaceIds 有、tables 没有）" % wid)
    if view["empty"] or view["dangling"]:
        emit("  小计 空分组 %d 个 / 悬挂 %d 条；清理: --prune-empty --yes" % (
            len(view["empty"]), len(view["dangling"])))
    else:
        emit("  小计 0 个")
    emit("")

    drift = result["ghost_caches"] + result["ghost_registrations"]
    emit("=== 另外（会被 --check 判为漂移）===")
    emit("  幽灵缓存 %d 个 / 幽灵登记 %d 个" % (
        len(result["ghost_caches"]), len(result["ghost_registrations"])))
    emit("")
    emit("可回收（空壳 + 未登记会话）: %s" % (fmt_size(total) if total else "无"))
    if total or dirs or view["empty"] or view["dangling"]:
        emit("建议: 先把上面 id 传给本脚本 --yes 删除，再 --prune-empty --yes 收尾")


# --------------------------------------------------------------------------- 删除

def collect(home: Path, sids: list[str], data) -> tuple[list[Plan], list[str]]:
    plans: list[Plan] = []
    missing: list[str] = []
    for sid in sids:
        plan = locate(home, sid)
        plan.workspaces = membership(data, sid)
        g = (data or {}).get("global") or {}
        plan.archived = any(same_sid(s, sid) for s in (g.get("archivedSessionIds") or []))
        plan.pinned = any(same_sid(s, sid) for s in (g.get("pinnedSessionIds") or []))
        if not plan.found:
            missing.append(sid)
            continue
        plan.log_bytes = sum(dir_size(d) for d in plan.dirs)
        plan.cache_bytes = sum(c.stat().st_size for c in plan.caches if c.is_file())
        if plan.caches:
            meta = read_cache_meta(plan.caches[0])
            plan.title = meta.get("title", "")
            plan.cwd = meta.get("cwd", "")
        plans.append(plan)
    return plans, missing


def print_plan(plan: Plan, home: Path) -> None:
    head = "%-44s" % plan.sid
    if plan.title:
        head += "  " + plan.title
    emit(head)
    if not plan.dirs:
        emit("  log   : -")
    for d in plan.dirs:
        emit("  log   : %s  (%s)" % (d, fmt_size(dir_size(d))))
    if not plan.caches:
        emit("  cache : -")
    for c in plan.caches:
        emit("  cache : %s  (%s)" % (c, fmt_size(c.stat().st_size if c.is_file() else 0)))
    if not plan.workspaces:
        emit("  ws    : -")
    for w in plan.workspaces:
        emit("  ws    : %s（sessionIds %d → %d，移除本会话登记）" % (w["id"], w["before"], w["after"]))
    notes = []
    if plan.archived:
        notes.append("archived")
    if plan.pinned:
        notes.append("pinned")
    if notes:
        emit("  notes : %s" % ", ".join(notes))


def _with_retry(action, delays=(0.2, 0.5)):
    """执行一次删除动作，失败则退避重试。

    Windows 上目录删除后可能短暂处于 delete-pending（句柄未释放）：rmtree 报
    PermissionError，或目录仍能被 stat 看到，但几百毫秒后就消失。这类失败重试即可。
    返回最后一次异常；成功、或目标本来就不存在，都返回 None。
    """
    last = None
    for delay in (0.0,) + tuple(delays):
        if delay:
            time.sleep(delay)
        try:
            action()
        except FileNotFoundError:
            return None
        except OSError as exc:
            last = exc
        else:
            return None
    return last


def _rmtree(path: Path) -> None:
    """删除目录；遇到只读文件先补写/执行位再重试，兼容 Windows 只读属性与 POSIX 权限位。"""
    def force_remove(func, target, _exc):
        try:
            mode = os.stat(target).st_mode
            os.chmod(target, mode | stat.S_IWRITE | stat.S_IREAD | stat.S_IEXEC)
        except OSError:
            pass
        func(target)

    if sys.version_info >= (3, 12):
        shutil.rmtree(path, onexc=force_remove)
    else:
        shutil.rmtree(path, onerror=force_remove)


def remove_plan(plan: Plan) -> list[str]:
    errors: list[str] = []
    for d in plan.dirs:
        err = _with_retry(lambda path=d: _rmtree(path))
        if err is not None:
            errors.append("删除日志目录失败 %s: %s" % (d, err))
    for c in plan.caches:
        err = _with_retry(lambda path=c: path.unlink())
        if err is not None:
            errors.append("删除缓存失败 %s: %s" % (c, err))
    return errors


def _residue(home: Path, plans: list[Plan], ws_text: str) -> list[str]:
    problems: list[str] = []
    for plan in plans:
        left = locate(home, plan.sid)
        if left.dirs:
            problems.append("%s 日志目录仍在: %s" % (plan.sid, left.dirs[0]))
        if left.caches:
            problems.append("%s 缓存仍在: %s" % (plan.sid, left.caches[0]))
        if bare_sid(plan.sid) in ws_text:      # 裸 uuid 是带前缀 id 的子串，两种形态一次覆盖
            problems.append("%s 仍登记在 workspace.json" % plan.sid)
    return problems


def verify(home: Path, plans: list[Plan], settle: float = 2.5):
    """复核日志目录、缓存、workspace.json 三处是否真的清干净。

    删除刚落地时目录可能仍处于 delete-pending，stat 还能看见它但马上会消失，
    所以这里带指数退避重试，直到干净或超时，避免把挂起状态误报成"没删掉"。
    返回 (problems, attempts)；attempts > 1 表示跨过了挂起窗口。
    """
    path = workspace_file(home)
    deadline = time.perf_counter() + max(float(settle), 0.0)
    delay = 0.05
    attempts = 0
    problems: list[str] = []
    while True:
        attempts += 1
        ws_text = ""
        if path.is_file():
            try:
                ws_text = path.read_text(encoding="utf-8")   # 只做子串检查，不解析 JSON
            except OSError:
                ws_text = ""
        problems = _residue(home, plans, ws_text)
        if not problems or time.perf_counter() >= deadline:
            return problems, attempts
        time.sleep(delay)
        delay = min(delay * 2.0, 0.5)


# --------------------------------------------------------------------------- 备份保留

def prune_backups(home: Path, keep: int, dry_run: bool) -> dict:
    """只保留最新 keep 份 workspace.json 快照（keep=0 表示全删）。默认不清理。"""
    bdir = backup_root(home)
    items: list[dict] = []
    if bdir.is_dir():
        try:
            with os.scandir(bdir) as it:
                for e in it:
                    if not e.is_file(follow_symlinks=False) or not e.name.endswith("-workspace.json"):
                        continue
                    try:
                        st = e.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    items.append({"path": e.path, "bytes": st.st_size, "mtime": st.st_mtime})
        except OSError:
            pass
    items.sort(key=lambda i: i["mtime"], reverse=True)
    keep = max(int(keep), 0)
    targets = items[keep:]
    freed = sum(i["bytes"] for i in targets)
    removed = 0
    if not dry_run:
        for item in targets:
            try:
                os.unlink(item["path"])
                removed += 1
            except OSError:
                pass
    return {
        "dir": str(bdir),
        "total": len(items),
        "keep": keep,
        "targets": [i["path"] for i in targets],
        "removed": removed,
        "freed_bytes": freed,
        "dry_run": dry_run,
    }


def print_prune(result: dict, as_json: bool) -> None:
    if as_json:
        emit(json.dumps({"backups": result}, ensure_ascii=False, indent=2))
        return
    if result["total"] == 0:
        emit("[prune] 备份目录为空或不存在: %s" % result["dir"])
        return
    if result["dry_run"]:
        emit("[prune] 备份 %d 份，保留最新 %d 份，将删除 %d 份（释放 %s）；加 --yes 执行" % (
            result["total"], min(result["keep"], result["total"]), len(result["targets"]),
            fmt_size(result["freed_bytes"])))
    else:
        emit("[prune] 删除 %d 份旧备份（释放 %s），保留 %d 份；目录 %s" % (
            result["removed"], fmt_size(result["freed_bytes"]),
            result["total"] - result["removed"], result["dir"]))


# --------------------------------------------------------------------------- CLI

def build_args(argv):
    ap = argparse.ArgumentParser(
        prog="purge_session.py",
        description="按 Session ID 彻底删除 DSH 会话（日志目录 + 投影缓存 + workspace 记账）。默认 dry-run。",
        epilog="示例: purge_session.py --list   /   purge_session.py session-5504025c --yes   /   purge_session.py --check",
    )
    ap.add_argument("ids", nargs="*", help="要删除的 session id，可带或不带 session- 前缀，可多个")
    ap.add_argument("--home", default=None, help="DSH_HOME，默认取环境变量或 ~/.dsh")
    ap.add_argument("--list", action="store_true", help="列出会话（只 stat，不解析日志）")
    ap.add_argument("--check", action="store_true",
                    help="只读对账：日志目录 / 投影缓存 / workspace 登记三处漂移，不写任何文件")
    ap.add_argument("--audit", action="store_true",
                    help="只读体检：空壳会话 / 未登记会话 / 空项目目录 / 空工作区 / 悬挂登记，附可回收空间")
    ap.add_argument("--orphans", action="store_true", help="与 --list 组合：只列不在任何 workspace 的会话")
    ap.add_argument("--prune-empty", action="store_true",
                    help="清理空项目目录、空的非默认工作区分组与悬挂 workspaceIds（默认 dry-run）")
    ap.add_argument("--keep-empty", action="store_true", help="删完不自动收尾清理空目录/空分组")
    ap.add_argument("--details", action="store_true", help="列表/对账/体检附带明细（标题、cwd、全部 id）")
    ap.add_argument("--json", action="store_true", help="列表/对账/删除结果输出 JSON")
    ap.add_argument("--yes", "-y", action="store_true", help="真正执行删除（不加则 dry-run）")
    ap.add_argument("--purge-archived", action="store_true", help="删除 workspace.json 中所有已归档会话")
    ap.add_argument("--prune-backups", type=int, default=None, metavar="N",
                    help="只保留最新 N 份 workspace.json 快照（0=全删）；默认不清理，与 --yes 组合生效")
    ap.add_argument("--no-backup", action="store_true", help="不改写前备份 workspace.json")
    ap.add_argument("--force", action="store_true", help="允许删除当前会话（DSH_SESSION_ID）")
    ap.add_argument("--limit", type=int, default=50, help="--list 最多显示多少条，0 表示全部")
    ap.add_argument("--timing", action="store_true", help="打印各阶段耗时")
    ap.add_argument("--settle", type=float, default=2.5,
                    help="复核最长等待秒数，用于跨过 Windows 删除挂起（默认 2.5，0 表示不等）")
    ap.add_argument("--quiet", "-q", action="store_true", help="只输出结果行")
    ap.add_argument("--version", action="version", version="purge_session.py " + VERSION)
    return ap.parse_args(argv)


def resolve_home(args) -> Path:
    if args.home and args.home.strip():          # 空串会被 Path('') 解释成当前目录，这里明确忽略
        return Path(args.home).expanduser()
    env = os.environ.get("DSH_HOME")
    if env:
        return Path(env).expanduser()
    return (Path.home() / ".dsh")


def main(argv=None) -> int:
    configure_output()
    args = build_args(argv)
    t_all = time.perf_counter()
    home = resolve_home(args)
    if not home.exists():
        emit("DSH_HOME 不存在: %s" % home)
        return 4

    if args.audit:
        result = audit(home)
        print_audit(home, result, args.details, args.json)
        return 0

    if args.check:
        result = audit(home)
        print_check(home, result, args.details, args.json)
        if result["workspace_error"]:
            return 4
        return 2 if (result["ghost_caches"] or result["ghost_registrations"]) else 0

    if args.details and not (args.list or args.check or args.audit):
        args.list = True                      # --details 单独使用时等同 --list --details

    if args.list:
        rows = list(iter_sessions(home))
        annotate_registration(home, rows)
        if args.orphans:
            rows = [r for r in rows if not (r.get("workspaces") or [])]
        rows.sort(key=lambda r: r["mtime"], reverse=True)
        if args.details:
            for row in rows:
                if row["cache"]:
                    row.update(read_cache_meta(Path(row["cache"])))
        if args.orphans and not rows and not args.json:
            emit("没有未登记的会话（全部会话都登记在某个 workspace 里）")
        else:
            print_list(home, rows, args.details, args.limit, args.json)
        if args.timing and not args.json:
            emit("elapsed %.1f ms" % ((time.perf_counter() - t_all) * 1000))
        return 0

    # 只收尾（没给 id 也没 --purge-archived）：清空项目目录 / 空分组 / 悬挂登记
    if args.prune_empty and not args.ids and not args.purge_archived:
        res = prune_empty(home, dry_run=not args.yes, backup=not args.no_backup)
        print_prune_empty(res, args.json)
        return 0

    # 只清备份（没给 id 也没 --purge-archived）
    if args.prune_backups is not None and not args.ids and not args.purge_archived:
        res = prune_backups(home, args.prune_backups, dry_run=not args.yes)
        print_prune(res, args.json)
        return 0

    data = load_workspace(home)
    sids: list[str] = []
    for raw in args.ids:
        try:
            sids.append(norm_sid(raw))
        except ValueError:
            emit("非法的 session id: %r" % raw)
            return 3
    if args.purge_archived:
        g = (data or {}).get("global") or {}
        for sid in (g.get("archivedSessionIds") or []):
            if sid not in sids:
                sids.append(sid)
    if not sids:
        emit("没有指定会话。用 --list 看候选，或传入 session id。")
        return 3

    current = (os.environ.get("DSH_SESSION_ID") or "").strip()
    if current and not args.force:
        blocked = [s for s in sids if s == norm_sid(current)]
        if blocked:
            emit("拒绝删除当前正在运行的会话 %s（确实要删请加 --force）" % blocked[0])
            return 3

    t0 = time.perf_counter()
    plans, missing = collect(home, sids, data)
    t_locate = time.perf_counter() - t0

    if not args.json:
        for sid in missing:
            emit("未找到: %s" % sid)
    if not plans:
        if args.json:
            emit(json.dumps({"dry_run": not args.yes, "home": str(home), "plans": [], "missing": missing},
                            ensure_ascii=False, indent=2))
        return 2

    if not args.yes:
        if args.json:
            emit(json.dumps({
                "dry_run": True,
                "home": str(home),
                "plans": [p.as_dict() for p in plans],
                "missing": missing,
                "backups": (prune_backups(home, args.prune_backups, dry_run=True)
                            if args.prune_backups is not None else None),
            }, ensure_ascii=False, indent=2))
            return 0
        for plan in plans:
            print_plan(plan, home)
        emit("")
        if not args.keep_empty:
            preview = prune_empty(home, dry_run=True, backup=False)
            if preview["project_dirs"]:
                emit("收尾（--yes 时自动执行; --keep-empty 关闭）: 空项目目录 %d 个" % len(preview["project_dirs"]))
            if preview["empty_workspaces"] or preview["dangling_workspace_ids"]:
                emit("另有空工作区分组 %d 个 / 悬挂登记 %d 条，需要时加 --prune-empty --yes 清理" % (
                    len(preview["empty_workspaces"]), len(preview["dangling_workspace_ids"])))
        emit("[dry-run] 以上为将删除的内容；加 --yes 执行（不可撤销，workspace.json 会先备份）。")
        if args.prune_backups is not None:
            print_prune(prune_backups(home, args.prune_backups, dry_run=True), False)
        return 0

    t0 = time.perf_counter()
    total_log = sum(p.log_bytes for p in plans)
    total_cache = sum(p.cache_bytes for p in plans)
    changed, global_changed, backup_path = unregister(
        home, {p.sid for p in plans}, backup=not args.no_backup, dry_run=False)
    t_ws = time.perf_counter() - t0

    t0 = time.perf_counter()
    errors: list[str] = []
    for plan in plans:
        errs = remove_plan(plan)
        if errs:
            errors.extend(errs)
        elif not args.quiet and not args.json:
            emit("deleted %s%s" % (plan.sid, ("  " + plan.title) if plan.title else ""))
    t_del = time.perf_counter() - t0

    t0 = time.perf_counter()
    problems, attempts = verify(home, plans, settle=args.settle)
    t_ver = time.perf_counter() - t0

    prune_res = None
    if args.prune_backups is not None:
        prune_res = prune_backups(home, args.prune_backups, dry_run=False)

    prune_empty_res = None
    if not args.keep_empty:
        prune_empty_res = prune_empty(home, dry_run=False, backup=not args.no_backup, workspaces=False)

    timing = {
        "locate_ms": round(t_locate * 1000, 1),
        "workspace_ms": round(t_ws * 1000, 1),
        "delete_ms": round(t_del * 1000, 1),
        "verify_ms": round(t_ver * 1000, 1),
        "total_ms": round((time.perf_counter() - t_all) * 1000, 1),
    }

    if args.json:
        emit(json.dumps({
            "dry_run": False,
            "home": str(home),
            "plans": [p.as_dict() for p in plans],
            "missing": missing,
            "workspace_changes": changed,
            "global_changes": global_changed,
            "backup": str(backup_path) if backup_path else None,
            "freed": {"log_bytes": total_log, "cache_bytes": total_cache},
            "problems": problems,
            "errors": errors,
            "verify_attempts": attempts,
            "backups": prune_res,
            "prune_empty": prune_empty_res,
            "timing": timing,
        }, ensure_ascii=False, indent=2))
        return 4 if (errors or problems) else 0

    if changed:
        emit("workspace.json: %d 个 workspace 的 sessionIds 已更新（%s）；备份 %s" % (
            len(changed),
            ", ".join("%s %d→%d" % (c["id"], c["before"], c["after"]) for c in changed),
            backup_path or "无"))
    elif global_changed:
        emit("workspace.json: 已从 %s 移除登记；备份 %s" % (
            ", ".join(c["key"] for c in global_changed), backup_path or "无"))
    else:
        emit("workspace.json: 无会话记账需要清理")
    emit("释放: 日志 %s + 缓存 %s" % (fmt_size(total_log), fmt_size(total_cache)))
    if prune_empty_res and (prune_empty_res["removed_project_dirs"]
                            or prune_empty_res["removed_empty_workspaces"]
                            or prune_empty_res["fixed_workspace_ids"]):
        emit("收尾: 空项目目录 %d 个、空工作区分组 %d 个、悬挂登记 %d 条；workspace.json 备份 %s" % (
            len(prune_empty_res["removed_project_dirs"]),
            len(prune_empty_res["removed_empty_workspaces"]),
            prune_empty_res["fixed_workspace_ids"],
            prune_empty_res["backup"] or "无"))
    if attempts > 1:
        emit("校验: 跨过删除挂起窗口，退避重试 %d 次后确认%s" % (
            attempts - 1, "（仍有残留）" if problems else ""))
    for msg in problems:
        emit("校验: " + msg)
    for msg in errors:
        emit("错误: " + msg)
    if problems:
        emit("提示: 重试后仍残留，通常是运行中的实例正在重建该会话；刷新/重启桌面端后再删一次。")
    if prune_res is not None:
        print_prune(prune_res, False)
    if args.timing:
        emit("timing: locate %.1f ms / workspace %.1f ms / delete %.1f ms / verify %.1f ms (%d 次) / total %.1f ms" % (
            t_locate * 1000, t_ws * 1000, t_del * 1000, t_ver * 1000, attempts,
            (time.perf_counter() - t_all) * 1000))
    if errors or problems:
        return 4
    return 0


if __name__ == "__main__":
    sys.exit(main())
