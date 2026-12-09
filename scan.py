#!/usr/bin/env python3
"""List running headless Claude runs (claude -p / --print) on this Mac as JSON.

For each: pid, how long it has run, its folder, the start of its prompt, and how
long since its own transcript last changed (the "quiet" time that shows a stall).
"""
import glob, json, os, re, subprocess, sys, time


def secs(etime):
    # ps etime: [[dd-]hh:]mm:ss
    days, _, rest = etime.strip().rpartition("-")
    parts = [int(p) for p in rest.split(":")]
    while len(parts) < 3:
        parts.insert(0, 0)
    h, m, s = parts
    return (int(days) if days else 0) * 86400 + h * 3600 + m * 60 + s


def cwd_of(pid):
    out = subprocess.run(["lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"],
                         capture_output=True, text=True).stdout
    for line in out.splitlines():
        if line.startswith("n"):
            return line[1:]
    return ""


SESSIONS = {}  # pid -> session record (~/.claude/sessions/<pid>.json: sessionId, name)
for _f in glob.glob(os.path.expanduser("~/.claude/sessions/*.json")):
    try:
        _s = json.load(open(_f))
        SESSIONS[int(_s["pid"])] = _s
    except (OSError, ValueError, KeyError):
        pass
BY_ID = {s.get("sessionId"): s for s in SESSIONS.values()}
PARENT = {}

# claude flags that take one value, and the ones that take a list until the next flag
ONE_VALUE = {"--settings", "--model", "--permission-mode", "--output-format", "--input-format", "--max-turns",
             "--append-system-prompt", "--system-prompt", "--mcp-config", "--session-id", "--resume", "-r",
             "--agent", "--agents", "--fallback-model", "--effort", "--max-budget-usd", "--name", "-n", "--plugin-dir"}
LIST_VALUE = {"--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools", "--tools", "--add-dir"}


def plain(needs, limit=160):
    """What a waiting session needs from you, without the commands to type. Agents write that note as
    instructions ("run /grant git-push, then `! git push`"); the card should say what the OK is for."""
    parts = []
    aside = r"\([^()\d][^()]*\)|\(\d\w[^()]*\)"  # bracketed asides; "(1)" stays
    for part in re.sub(aside, "", needs).split(";"):
        # a shell line to paste ("! cmd", in backticks or bare), with the "then" that leads into it
        part = re.sub(r"(,?\s*(\band\s+)?\bthen\b)?\s*(`!\s[^`]*`|(?<!\S)!\s.*$)", "", part)
        part = part.replace("`", "")
        grant = r"(?:\b(?:please\s+)?(?:run|type)\s+)?/grant\s+([\w-]+)"
        part = re.sub(grant + r",?\s+so\s+(?:that\s+)?I\s+can\s+", "your OK to ", part, flags=re.I)
        part = re.sub(grant, lambda m: "your OK to push code" if m[1] == "git-push" else f"your OK ({m[1].replace('-', ' ')})", part, flags=re.I)
        part = re.sub(r"\s+([,.:])", r"\1", " ".join(part.split())).strip(" ,.:")
        if part:
            parts.append(part[0].upper() + part[1:])
    text = " · ".join(parts) or ("your OK to run a command" if needs.strip() else "")
    return text if len(text) <= limit else text[:limit].rsplit(" ", 1)[0].rstrip(" ,:·") + "…"


def describe(args, cwd):
    """What a headless run was asked, from its command line: the prompt's words without flags, values or paths.
    ps drops the quoting, so this is a best effort; with no words left (prompt sent on stdin) it names the folder."""
    words, skip, in_list = [], False, False
    for t in args.split()[1:]:
        if skip:
            skip = False
        elif t.startswith("-"):
            flag = t.split("=", 1)[0]
            in_list = flag in LIST_VALUE
            skip = flag in ONE_VALUE and "=" not in t
        elif not in_list and "/" not in t and not t.startswith("~"):
            words.append(t)
    text = " ".join(words)
    return text[:300] if len(words) >= 2 else f"in {os.path.basename(cwd) or cwd}"


def owner(pid):
    """The Claude session that started this process: walk up the parent chain to a pid with a session record."""
    for _ in range(12):
        if pid in SESSIONS:
            s = SESSIONS[pid]
            return {"id": s.get("sessionId", ""), "name": s.get("name") or ""}
        pid = PARENT.get(pid)
        if not pid or pid <= 1:
            break
    return {"id": "", "name": ""}


def main():
    now = time.time()
    ps = subprocess.run(["ps", "-axo", "pid=,ppid=,etime=,args="], capture_output=True, text=True).stdout
    rows = []
    for line in ps.splitlines():
        m = re.match(r"\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)", line)
        if m:
            PARENT[int(m[1])] = int(m[2])
            rows.append((int(m[1]), m[3], m[4]))
    jobs = []
    for pid, etime, args in rows:
        exe = os.path.basename(args.split(" ", 1)[0])
        if exe != "claude":
            continue  # skips the zsh -c wrappers and the interactive sessions
        p = re.search(r"\s(?:-p|--print)(?:\s|$)", args)
        if not p:
            continue
        ran = secs(etime)
        cwd = cwd_of(pid)
        proj = os.path.expanduser("~/.claude/projects/" + re.sub(r"[^A-Za-z0-9]", "-", cwd))
        started = now - ran
        # shortcut: newest transcript in the run's folder since it started; two runs in one folder at once share it
        mtimes = [os.path.getmtime(f) for f in glob.glob(proj + "/*.jsonl") if os.path.getmtime(f) >= started - 60]
        quiet = int(now - max(mtimes)) if mtimes else ran
        o = owner(PARENT.get(pid, 0))
        jobs.append({"pid": pid, "ran": ran, "cwd": cwd, "prompt": describe(args, cwd), "quiet": quiet, "sessionId": o["id"], "session": o["name"]})
    me = owner(os.getpid())  # the panel's own session: this scanner runs under it
    print(json.dumps({"me": me, "sessions": sessions(now), "jobs": jobs, "agents": agents(now), "workers": workers(rows), "handoffs": handoffs(now)}))


def sessions(now):
    """Every open Claude session on this Mac with its own status (busy | shell | idle | ...), from
    ~/.claude/sessions/<pid>.json. Skips the pre-started spare session Claude Code keeps warm."""
    out = []
    for s in SESSIONS.values():
        if s.get("spare"):
            continue
        sid = s.get("sessionId", "")
        name = s.get("name") or ""
        if not name or name == s.get("jobId"):
            files = glob.glob(os.path.expanduser(f"~/.claude/projects/*/{sid}.jsonl"))
            name = (session_title(files[0]) if files else "") or name or sid[:8]
        since = s.get("statusUpdatedAt") or s.get("updatedAt") or 0
        job = job_state(s.get("jobId", ""))
        out.append({"id": sid, "name": name, "status": s.get("status", ""), "since": int(now - since / 1000) if since else -1,
                    # the job list's own state (working | done | blocked | failed) and, when blocked, what it asks
                    "state": job.get("state", ""), "needs": plain(job.get("needs") or s.get("waitingFor") or ""),
                    "app": "desktop app" if s.get("entrypoint") == "claude-desktop" else ""})
    return out


def job_state(job_id):
    """~/.claude/jobs/<jobId>/state.json: the job list's state for a background session ({} if none)."""
    try:
        return json.load(open(os.path.expanduser(f"~/.claude/jobs/{job_id}/state.json"))) if job_id else {}
    except (OSError, ValueError):
        return {}


# Non-Claude workers Claude hands work to, by program name -> the name the hand-off log uses
WORKERS = {"codex": "codex", "agy": "gemini", "mlx-skill": "mlx-skill", "mlx-agent": "mlx-agent", "apfel-try": "apfel"}


def worker_of(args):
    """The worker a process is, from its program or (for bash/python scripts) its script path."""
    t = args.split()
    for tok in t[:2]:  # `codex exec ...`, or `bash /…/mlx-skill ...` / `Python /…/mlx-agent ...`
        name = WORKERS.get(os.path.basename(tok))
        if name:
            return name
    if t and os.path.basename(t[0]) == "curl" and ":8321" in args:
        return "qwen-mlx"  # a request to a local MLX server
    return ""


def workers(rows):
    """Codex / Gemini / MLX / apfel processes running now, each under the Claude session that started it."""
    found = {pid: (worker_of(args), etime, args) for pid, etime, args in rows}
    out = []
    for pid, (tool, etime, args) in found.items():
        if not tool or found.get(PARENT.get(pid, 0), ("",))[0]:
            continue  # not a worker, or a child of one already listed (codex starts helpers of its own)
        o = owner(PARENT.get(pid, 0))
        out.append({"pid": pid, "tool": tool, "ran": secs(etime), "command": args[:200], "sessionId": o["id"], "session": o["name"]})
    return out


RECENT = 30 * 60  # hand-offs older than this drop off the panel


def handoffs(now, limit=8):
    """The newest hand-offs, newest first, from <plugin data folder>/handoffs.jsonl: one JSON line per
    hand-off ({ts, tool, status, secs, command, sessionId}), appended by the panel's own Bash hook."""
    out = []
    data = sys.argv[1] if len(sys.argv) > 1 else ""
    try:
        lines = tail_raw(os.path.join(data, "handoffs.jsonl"), 32_000) if data else []
    except OSError:
        return out
    for line in reversed(lines):
        try:
            row = json.loads(line)
            age = now - float(row["ts"])
        except (ValueError, KeyError, TypeError):
            continue  # the first line of a tail read may be cut in half
        if age > RECENT:
            break
        sid = row.get("sessionId", "")
        out.append({"tool": row.get("tool", ""), "status": row.get("status", ""), "secs": int(row.get("secs", -1)),
                    "command": row.get("command", ""), "age": int(age), "sessionId": sid, **session_of(sid)})
        if len(out) >= limit:
            break
    return out


def session_of(sid):
    """A session's name, and whether it is still open (its ~/.claude/sessions record is removed when it ends)."""
    if not sid:
        return {"session": "", "live": False}
    live = BY_ID.get(sid)
    if live:
        return {"session": live.get("name") or sid[:8], "live": True}
    files = glob.glob(os.path.expanduser(f"~/.claude/projects/*/{sid}.jsonl"))
    return {"session": (session_title(files[0]) if files else "") or sid[:8], "live": False}


def tail_raw(path, size):
    if getattr(os.stat(path), "st_flags", 0) & SF_DATALESS:
        return []
    with open(path, "rb") as fh:
        fh.seek(max(0, os.path.getsize(path) - size))
        return fh.read().decode("utf-8", "ignore").splitlines()


def short_model(model):
    """claude-sonnet-5-5 -> sonnet 5.5; anything else as given."""
    m = re.match(r"claude-([a-z]+)-(\d+)-(\d+)", model or "")
    return f"{m[1]} {m[2]}.{m[3]}" if m else (model or "")


SF_DATALESS = 0x40000000  # macOS: file content is in iCloud only; reading it blocks on a download


def tail_lines(path, size):
    if getattr(os.stat(path), "st_flags", 0) & SF_DATALESS:
        return []  # not on this Mac yet: skip rather than stall the scan
    with open(path, "rb") as fh:
        fh.seek(max(0, os.path.getsize(path) - size))
        return [l for l in fh.read().decode("utf-8", "ignore").splitlines() if l.startswith("{")]


def session_title(session_file, cache={}):
    if session_file not in cache:
        title = ""
        try:
            for line in reversed(tail_lines(session_file, 400_000)):
                m = re.search(r'"(?:customTitle|agentName)":"([^"]+)"', line) or re.search(r'"aiTitle":"([^"]+)"', line)
                if m:
                    title = m[1]
                    break
        except OSError:
            pass
        cache[session_file] = title
    return cache[session_file]


def agents(now):
    """Helper agents of every session on this Mac with activity in the last 2 hours.

    Done = the last conversation entry is a finished reply (stop_reason end_turn);
    anything else (a tool call or tool result last) is still working.
    """
    out = []
    for f in glob.glob(os.path.expanduser("~/.claude/projects/*/*/subagents/agent-*.jsonl")):
        try:
            age = now - os.path.getmtime(f)
            if age > 7200:
                continue
            meta = f[:-6] + ".meta.json"
            m = json.load(open(meta)) if os.path.exists(meta) else {}
            last, ran_on = {}, ""
            lines = tail_lines(f, 60_000)
            handed_back = any('"name":"SubagentHandback"' in l for l in lines[-8:])
            for line in reversed(lines):
                d = json.loads(line)
                if d.get("type") in ("assistant", "user") and not last:
                    last = d
                if d.get("type") == "assistant" and (d.get("message") or {}).get("model", "").startswith("claude"):
                    ran_on = d["message"]["model"]  # the model that actually answered, not the one asked for
                    break
            msg = last.get("message") or {}
            done = bool(m.get("finished")) or handed_back or (last.get("type") == "assistant" and msg.get("stop_reason") == "end_turn")
            if done:
                continue  # active work only: a claim of "ongoing" with nothing listed here is the tell
            session_dir = os.path.dirname(os.path.dirname(f))
            sid = os.path.basename(session_dir)
            live = BY_ID.get(sid, {})
            out.append({
                "sessionId": sid,
                "id": os.path.basename(f)[6:-6],
                "label": m.get("description") or m.get("agentType") or "helper agent",
                # "Reviewer — the Code Reviewer" -> "Reviewer"; "pr-review-toolkit:silent-failure-hunter" -> "silent-failure-hunter"
                "type": (m.get("agentType") or "").split(" — ")[0].split(":")[-1],
                "model": short_model(ran_on or m.get("model", "")),
                "session": live.get("name") or session_title(session_dir + ".jsonl") or sid[:8],
                "done": done,
                "quiet": int(age),
            })
        except (OSError, ValueError):
            continue
    return sorted(out, key=lambda a: (a["done"], a["quiet"]))


if __name__ == "__main__":
    main()
