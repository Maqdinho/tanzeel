"""Small web app: paste a link, get the file, optionally with the post caption burned in."""
import ipaddress
import os
import shutil
import socket
import threading
import time
import urllib.parse
import urllib.request
import uuid

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import engine

HERE = os.path.dirname(os.path.abspath(__file__))
WORK_ROOT = os.environ.get("WORK_ROOT", "/tmp/dl-jobs")
JOB_TTL = int(os.environ.get("JOB_TTL_SECONDS", 45 * 60))
MAX_ACTIVE = int(os.environ.get("MAX_ACTIVE_JOBS", 2))

app = FastAPI(title="Tanzeel")
app.mount("/static", StaticFiles(directory=os.path.join(HERE, "static")), name="static")

JOBS = {}
LOCK = threading.Lock()


class ProbeIn(BaseModel):
    url: str


class DownloadIn(BaseModel):
    url: str
    height: int | None = None
    fmt_id: str | None = None
    mode: str = "original"          # original | burn
    caption: str | None = None
    title: str | None = None
    kind: str = "video"


def _cleanup_loop():
    while True:
        time.sleep(120)
        now = time.time()
        for jid, job in list(JOBS.items()):
            if now - job["created"] > JOB_TTL and job["status"] in ("done", "error"):
                shutil.rmtree(job["dir"], ignore_errors=True)
                JOBS.pop(jid, None)


threading.Thread(target=_cleanup_loop, daemon=True).start()


@app.get("/")
def index():
    with open(os.path.join(HERE, "static", "index.html"), "rb") as fh:
        return Response(fh.read(), media_type="text/html; charset=utf-8")


@app.post("/api/probe")
def api_probe(body: ProbeIn):
    url = (body.url or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail={"code": "bad_url"})
    try:
        return engine.probe(url)
    except engine.EngineError as exc:
        raise HTTPException(status_code=422, detail={"code": exc.code, "message": exc.message}) from exc


def _runner(job, url, height, fmt_id, mode, caption, title, kind):
    try:
        job["status"] = "running"
        job["phase"] = "starting"
        path, info = engine.download(url, job["dir"], height=height, fmt_id=fmt_id,
                                     job=job, on_progress=lambda j: None, kind=kind)
        title = title or (info.get("title") if isinstance(info, dict) else "") or ""
        if mode == "burn" and kind == "video":
            job["phase"] = "burning"
            job["pct"] = 0
            burned = os.path.join(job["dir"], "burned.mp4")
            engine.burn_caption(path, burned, caption or title or "", job["dir"],
                                on_progress=lambda d: job.update(d))
            path = burned
            job["file_name"] = engine.safe_name((title or "video") + " - كابشن", "mp4")
        else:
            ext = os.path.splitext(path)[1].lstrip(".") or "mp4"
            if ext == "zip":
                count = (info or {}).get("count") or 0
                job["file_name"] = engine.safe_name(f"{title or 'صور'} - {count} صور", "zip")
            else:
                job["file_name"] = engine.safe_name(title or "download", ext)
        job["path"] = path
        job["size"] = os.path.getsize(path)
        job["status"] = "done"
        job["phase"] = "done"
        job["pct"] = 100
    except engine.EngineError as exc:
        job["status"] = "error"
        job["error"] = {"code": exc.code, "message": exc.message}
    except Exception as exc:  # noqa: BLE001
        job["status"] = "error"
        job["error"] = {"code": "failed", "message": str(exc)}


@app.post("/api/download")
def api_download(body: DownloadIn):
    active = sum(1 for j in JOBS.values() if j["status"] in ("queued", "running"))
    if active >= MAX_ACTIVE:
        raise HTTPException(status_code=429, detail={"code": "busy"})

    jid = uuid.uuid4().hex[:12]
    wdir = os.path.join(WORK_ROOT, jid)
    os.makedirs(wdir, exist_ok=True)
    job = {
        "id": jid, "status": "queued", "phase": "queued", "pct": 0,
        "created": time.time(), "dir": wdir, "size": 0,
        "file_name": None, "error": None, "path": None,
    }
    with LOCK:
        JOBS[jid] = job
    threading.Thread(target=_runner, daemon=True,
                     args=(job, body.url.strip(), body.height, body.fmt_id, body.mode,
                           body.caption, body.title, body.kind)).start()
    return {"id": jid}


@app.get("/api/job/{jid}")
def api_job(jid: str):
    job = JOBS.get(jid)
    if not job:
        raise HTTPException(status_code=404, detail={"code": "gone"})
    return {k: job[k] for k in ("id", "status", "phase", "pct", "size", "file_name", "error")}


@app.get("/api/file/{jid}")
def api_file(jid: str):
    job = JOBS.get(jid)
    if not job or job["status"] != "done" or not job.get("path"):
        raise HTTPException(status_code=404, detail={"code": "gone"})
    name = job.get("file_name") or os.path.basename(job["path"])
    return FileResponse(job["path"], media_type="application/octet-stream",
                        filename=name)


@app.get("/api/thumb")
def api_thumb(u: str):
    parsed = urllib.parse.urlparse(u)
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(status_code=400, detail={"code": "bad_url"})
    try:
        for info in socket.getaddrinfo(parsed.hostname, None):
            ip = ipaddress.ip_address(info[4][0])
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
                raise HTTPException(status_code=400, detail={"code": "bad_url"})
    except socket.gaierror as exc:
        raise HTTPException(status_code=400, detail={"code": "bad_url"}) from exc
    req = urllib.request.Request(u, headers={"User-Agent": engine.UA, "Referer": u})
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = resp.read(8 * 1024 * 1024)
        ctype = resp.headers.get("Content-Type", "image/jpeg")
    return Response(data, media_type=ctype, headers={"Cache-Control": "max-age=3600"})


@app.get("/api/health")
def health():
    return {"ok": True, "jobs": len(JOBS)}
