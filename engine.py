"""Download engine: yt-dlp for media, ffmpeg + libass for burning the post caption in.

Captions here mean the text the uploader wrote on the post (Facebook / Instagram /
TikTok / X caption), not a subtitle track.
"""
import json
import os
import re
import shutil
import subprocess
import threading
import urllib.parse
import zipfile
import urllib.request

from yt_dlp import YoutubeDL
from yt_dlp.extractor.instagram import InstagramIE
from yt_dlp.networking.impersonate import ImpersonateTarget

HERE = os.path.dirname(os.path.abspath(__file__))
FONT_DIR = os.path.join(HERE, "assets", "fonts")
FONT_NAME = "Noto Naskh Arabic"
FFMPEG = shutil.which("ffmpeg") or "/usr/bin/ffmpeg"
FFPROBE = shutil.which("ffprobe") or FFMPEG.replace("ffmpeg", "ffprobe")

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36")

IMAGE_EXT = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".heic")


class EngineError(Exception):
    """code is a stable key the UI turns into Arabic copy."""

    def __init__(self, code, message=""):
        super().__init__(message or code)
        self.code = code
        self.message = message or code


class _InstagramPhotosIE(InstagramIE):
    """Instagram extractor that returns a post's images rather than refusing it.

    yt-dlp only reports video, so it stops a photo post with "There is no video in
    this post" before handing back the media it already read. Silencing that check
    is all it takes to get the post's images; the video path is untouched.
    """

    def raise_no_formats(self, msg=None, **kwargs):
        return None


def _cookies_file():
    """Optional: a cookies.txt exported from his own browser, supplied as COOKIES_TXT."""
    content = os.environ.get("COOKIES_TXT", "").strip()
    if not content:
        return None
    path = os.path.join("/tmp", "cookies.txt")
    if not os.path.exists(path):
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(content + "\n")
        os.chmod(path, 0o600)
    return path


def _base_opts(**extra):
    opts = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "socket_timeout": 25,
        "retries": 3,
        "fragment_retries": 5,
        "nocheckcertificate": True,
        "cachedir": False,
        "impersonate": ImpersonateTarget(client="chrome"),
    }
    cookies = _cookies_file()
    if cookies:
        opts["cookiefile"] = cookies
    opts.update(extra)
    return opts


def _classify(exc):
    msg = str(exc)
    low = msg.lower()
    if "sign in to confirm you" in low or "not a bot" in low:
        return EngineError("youtube_bot", msg)
    if "empty media response" in low or ("instagram" in low and "login" in low):
        return EngineError("login_required", msg)
    if "login" in low or "cookies" in low or "authentication" in low or "logged" in low:
        return EngineError("login_required", msg)
    if "unsupported url" in low or "no suitable" in low or "is not a valid url" in low:
        return EngineError("unsupported", msg)
    if "private" in low or "not available" in low or "removed" in low or "404" in low:
        return EngineError("unavailable", msg)
    if "timed out" in low or "timeout" in low:
        return EngineError("timeout", msg)
    return EngineError("failed", msg)


def _run(opts, fn):
    """Run a yt-dlp call, retrying once without browser impersonation."""
    try:
        with YoutubeDL(opts) as ydl:
            return fn(ydl)
    except Exception as exc:  # noqa: BLE001 - yt-dlp raises DownloadError
        if "impersonate" in str(exc).lower():
            opts = dict(opts)
            opts.pop("impersonate", None)
            try:
                with YoutubeDL(opts) as ydl:
                    return fn(ydl)
            except Exception as exc2:  # noqa: BLE001
                raise _classify(exc2) from exc2
        raise _classify(exc) from exc


def _pick_entry(info):
    if info.get("_type") in ("playlist", "multi_video") and info.get("entries"):
        entries = [e for e in info["entries"] if e]
        if entries:
            return entries[0]
    return info


def _fmt_size(num):
    if not num:
        return None
    for unit in ("B", "KB", "MB", "GB"):
        if num < 1024 or unit == "GB":
            return f"{num:.0f} {unit}" if unit == "B" else f"{num:.1f} {unit}"
        num /= 1024.0


def _is_audio(f):
    """yt-dlp reports audio-only as vcodec 'none'; Facebook leaves vcodec out entirely."""
    return f.get("vcodec") == "none" or f.get("resolution") == "audio only"


def qualities(info):
    """Group the video formats into the resolutions a phone user can understand.

    Vertical posts (TikTok, Reels, Shorts) are labelled by their short side, so a
    1080x1920 clip reads as 1080p, not 1920p. Facebook often reports no resolution
    at all, only "hd"/"sd", so those keep their own label.
    """
    fmts = info.get("formats") or []
    duration = info.get("duration") or 0
    audio = [f for f in fmts if _is_audio(f) and f.get("acodec") not in (None, "none")]
    audio_size = max((f.get("filesize") or f.get("filesize_approx") or 0) for f in audio) if audio else 0

    def estimate(f):
        size = f.get("filesize") or f.get("filesize_approx") or 0
        if not size and f.get("tbr") and duration:
            size = int(f["tbr"] * 1000 / 8 * duration)
        return size

    buckets = {}
    for f in fmts:
        if _is_audio(f):
            continue
        h, w = f.get("height"), f.get("width")
        size = estimate(f)
        vcodec = (f.get("vcodec") or "").lower()
        h264 = vcodec.startswith(("avc", "h264"))
        if h and w:
            short = min(h, w)
            key = f"s{short}"
            label = f"{short}p" + ("60" if (f.get("fps") or 0) > 45 else "")
            rank = short
        else:
            note = (f.get("format_note") or "").strip().lower()
            if note not in ("hd", "sd"):
                fid = (f.get("format_id") or "").strip().lower()
                note = fid if fid in ("hd", "sd") else ""
            if not note:                     # skip watermark copies and odd streams
                continue
            key = f"n:{note}"
            label = note.upper()
            rank = 0
        cur = buckets.get(key)
        if cur is None or (h264 and not cur["h264"]) or (h264 == cur["h264"] and size > cur["size"]):
            buckets[key] = {
                "height": h, "size": size, "fps": f.get("fps") or 0,
                "fmt_id": f.get("format_id"), "h264": h264, "rank": rank,
                "label": label, "tbr": f.get("tbr") or 0,
            }

    rows = sorted(buckets.values(), key=lambda r: (r["rank"], r["tbr"]), reverse=True)
    out = []
    for row in rows:
        total = (row["size"] + audio_size) if row["size"] else None
        out.append({
            "height": row["height"],
            "label": row["label"],
            "bytes": total,
            "size": _fmt_size(total),
            "ext": "mp4",
            "fmt_id": row["fmt_id"],
        })
    return out


def _caption_of(info):
    for key in ("description", "fulltitle", "title"):
        val = (info.get(key) or "").strip()
        if val:
            return val
    return ""


def probe(url):
    """Read the link and return what the UI needs: title, uploader, caption, qualities."""
    if not re.match(r"^https?://", url or "", re.I):
        raise EngineError("bad_url")

    if urllib.parse.urlparse(url).path.lower().endswith(IMAGE_EXT):
        return probe_image(url)

    is_instagram = "instagram.com" in urllib.parse.urlparse(url).netloc.lower()
    opts = _base_opts(skip_download=True)
    try:
        info = _pick_entry(_run(opts, lambda ydl: ydl.extract_info(url, download=False)))
    except EngineError as exc:
        # A photo post has no video stream. Instagram carousels come back as image
        # entries, which yt-dlp reports as "no video formats", so try the photos.
        if is_instagram:
            try:
                return probe_photos(url)
            except EngineError:
                pass
        if exc.code in ("unsupported", "unavailable", "failed"):
            try:
                return probe_image(url)
            except EngineError:
                raise exc
        raise

    quals = qualities(info)
    if not quals:
        if is_instagram:
            try:
                return probe_photos(url)
            except EngineError:
                pass
        try:
            return probe_image(url)
        except EngineError:
            raise EngineError("no_media", "no video formats")

    duration = info.get("duration") or 0
    return {
        "kind": "video",
        "id": info.get("id") or "",
        "platform": (info.get("extractor_key") or info.get("extractor") or "").lower(),
        "title": (info.get("title") or "").strip(),
        "uploader": (info.get("uploader") or info.get("channel") or info.get("uploader_id") or "").strip(),
        "caption": _caption_of(info),
        "thumbnail": info.get("thumbnail") or "",
        "duration": int(duration),
        "duration_text": _dur_text(duration),
        "width": info.get("width"),
        "height": info.get("height"),
        "qualities": quals,
    }


def _dur_text(sec):
    sec = int(sec or 0)
    if not sec:
        return ""
    m, s = divmod(sec, 60)
    h, m = divmod(m, 60)
    if h:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


# ---------------------------------------------------------------- images

def _fetch_html(url, limit=3_000_000):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "ar,en;q=0.8",
    })
    with urllib.request.urlopen(req, timeout=20) as resp:
        raw = resp.read(limit)
    charset = resp.headers.get_content_charset() or "utf-8"
    return raw.decode(charset, "ignore")


def probe_image(url):
    """Best-effort photo extraction: og:image / twitter:image / JSON-LD."""
    try:
        html = _fetch_html(url)
    except Exception as exc:  # noqa: BLE001
        raise EngineError("unavailable", str(exc)) from exc

    def meta(*names):
        for name in names:
            pat = (r'<meta[^>]+(?:property|name)=["\']' + re.escape(name) +
                   r'["\'][^>]*content=["\']([^"\']+)')
            m = re.search(pat, html, re.I)
            if not m:
                pat2 = (r'<meta[^>]+content=["\']([^"\']+)["\'][^>]*'
                        r'(?:property|name)=["\']' + re.escape(name) + r'["\']')
                m = re.search(pat2, html, re.I)
            if m:
                return m.group(1).replace("&amp;", "&")
        return ""

    image = meta("og:image:secure_url", "og:image", "twitter:image", "twitter:image:src")
    if not image:
        m = re.search(r'"contentUrl"\s*:\s*"([^"]+\.(?:jpg|jpeg|png|webp))"', html, re.I)
        if m:
            image = m.group(1).replace("\\/", "/")
    if not image:
        raise EngineError("unsupported", "no image found on the page")

    image = urllib.parse.urljoin(url, image)
    title = meta("og:title", "twitter:title") or ""
    caption = meta("og:description", "twitter:description") or ""
    return {
        "kind": "image",
        "platform": urllib.parse.urlparse(url).netloc.replace("www.", ""),
        "title": title.strip(),
        "uploader": meta("og:site_name") or "",
        "caption": caption.strip(),
        "thumbnail": image,
        "image": image,
        "duration": 0,
        "duration_text": "",
        "qualities": [{"height": 0, "label": "الصورة الأصلية", "bytes": None, "size": None, "ext": "jpg"}],
    }


# ---------------------------------------------------------------- photo posts

def _image_score(url):
    """Rank one Instagram image candidate: the untouched original wins.

    Instagram hands back every size of the same picture - square crops (c0...),
    downscales (..._s1080x1080...) and one entry with no size at all, which is the
    file the uploader posted. Take that one, else the biggest downscale.
    """
    stp = urllib.parse.parse_qs(urllib.parse.urlparse(url).query).get("stp", [""])[0]
    m = re.search(r"_s(\d+)x\d+", stp)
    if m:
        return int(m.group(1))
    m = re.search(r"_p(\d+)x\d+", stp)
    if m:
        return 5000 + int(m.group(1))
    return 30000                     # no size constraint: the original


def _photo_post(url):
    """Read a photo post through yt-dlp: (post info, one image URL per slide).

    yt-dlp's Instagram extractor builds every slide of a post from the post's own
    media list, so the image URLs come from the same request the video path makes.
    It refuses a post with no video stream ("There is no video in this post"), and
    that is exactly a photo post, so the refusal is turned off here instead of
    fetching the page and hoping for an og:image tag Instagram does not serve.
    """
    if "instagram.com" not in urllib.parse.urlparse(url).netloc.lower():
        raise EngineError("unsupported", "photo posts are read from Instagram")

    def run(opts):
        with YoutubeDL(opts) as ydl:
            return _InstagramPhotosIE(ydl).extract(url)

    opts = _base_opts(skip_download=True)
    try:
        info = run(opts)
    except Exception as exc:  # noqa: BLE001 - yt-dlp raises ExtractorError
        if "impersonate" not in str(exc).lower():
            raise _classify(exc) from exc
        opts = dict(opts)
        opts.pop("impersonate", None)
        try:
            info = run(opts)
        except Exception as exc2:  # noqa: BLE001
            raise _classify(exc2) from exc2

    if not isinstance(info, dict):
        raise EngineError("no_media", "no images in this post")
    entries = [e for e in (info.get("entries") or []) if isinstance(e, dict)] or [info]
    urls = []
    for entry in entries:
        if entry.get("formats"):     # a video slide inside a mixed carousel
            continue
        cands = [t.get("url") for t in (entry.get("thumbnails") or []) if t.get("url")]
        if cands:
            urls.append(max(cands, key=_image_score))
    if not urls:
        raise EngineError("no_media", "no images in this post")
    return info, urls


def probe_photos(url):
    """Read a photo post: every image in it, plus the caption the post carries."""
    info, images = _photo_post(url)
    title = (info.get("title") or "").strip()
    if title.startswith("Video by "):      # yt-dlp names a photo post a video
        title = "Post by " + title[len("Video by "):]
    return {
        "kind": "photos",
        "id": info.get("id") or "",
        "platform": (urllib.parse.urlparse(url).netloc or "").replace("www.", ""),
        "title": title,
        "uploader": (info.get("uploader") or info.get("channel") or "").strip(),
        "caption": (info.get("description") or "").strip(),
        "thumbnail": images[0],
        "image": images[0],
        "count": len(images),
        "duration": 0,
        "duration_text": "",
        "qualities": [],
    }


# ---------------------------------------------------------------- download

def download(url, workdir, height=None, fmt_id=None, on_progress=None, job=None, kind=None):
    """Download the media at a chosen height. Returns (path, info)."""
    os.makedirs(workdir, exist_ok=True)

    if (kind in ("image", "photos") or height == 0
            or urllib.parse.urlparse(url).path.lower().endswith(IMAGE_EXT)):
        return _download_images(url, workdir, on_progress, job=job)

    if fmt_id:
        fmt = f"{fmt_id}+ba/{fmt_id}/b"
    elif height:
        fmt = f"bv*[height<={height}]+ba/b[height<={height}]/bv*+ba/b"
    else:
        fmt = "bv*+ba/b"

    def hook(d):
        if job is None:
            return
        if d.get("status") == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            got = d.get("downloaded_bytes") or 0
            job["phase"] = "downloading"
            job["pct"] = round(got / total * 100, 1) if total else None
            job["speed"] = d.get("speed")
            job["eta"] = d.get("eta")
        elif d.get("status") == "finished":
            job["phase"] = "merging"
            job["pct"] = 100
        if on_progress:
            on_progress(job)

    opts = _base_opts(
        format=fmt,
        merge_output_format="mp4",
        outtmpl=os.path.join(workdir, "media.%(ext)s"),
        progress_hooks=[hook],
        concurrent_fragment_downloads=4,
        postprocessors=[{"key": "FFmpegVideoRemuxer", "preferedformat": "mp4"}],
    )

    def run(ydl):
        return ydl.extract_info(url, download=True)

    info = _pick_entry(_run(opts, run))
    path = _find_media(workdir)
    if not path:
        raise EngineError("failed", "download produced no file")
    return path, info


def _find_media(workdir):
    best = None
    for name in os.listdir(workdir):
        if name.startswith("media.") and not name.endswith((".part", ".ytdl", ".temp")):
            p = os.path.join(workdir, name)
            if best is None or os.path.getsize(p) > os.path.getsize(best):
                best = p
    return best


def _download_images(url, workdir, on_progress=None, job=None):
    """Save a photo post: one photo stays a photo, several become a zip."""
    try:
        _info, urls = _photo_post(url)
    except EngineError:
        urls = []
    if not urls:
        # Not a photo post we can read (a bare image link, say): take the page image.
        return _download_image(url, workdir, on_progress)

    files = []
    for i, u in enumerate(urls, 1):
        ext = os.path.splitext(urllib.parse.urlparse(u).path)[1].lower()
        if ext not in IMAGE_EXT:
            ext = ".jpg"
        out = os.path.join(workdir, f"{i:02d}{ext}")
        req = urllib.request.Request(u, headers={"User-Agent": UA,
                                                 "Referer": "https://www.instagram.com/"})
        with urllib.request.urlopen(req, timeout=40) as resp, open(out, "wb") as fh:
            shutil.copyfileobj(resp, fh)
        if not os.path.getsize(out):
            raise EngineError("failed", "empty image")
        files.append(out)
        if job is not None:
            job["phase"] = "downloading"
            job["pct"] = round(i / len(urls) * 100, 1)
        if on_progress:
            on_progress({"phase": "downloading", "pct": round(i / len(urls) * 100, 1)})

    if len(files) == 1:
        return files[0], {"title": "", "count": 1}

    zpath = os.path.join(workdir, "photos.zip")
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_STORED) as z:
        for path in files:
            z.write(path, arcname=os.path.basename(path))
    for path in files:
        os.remove(path)
    return zpath, {"title": "", "count": len(files)}


def _download_image(url, workdir, on_progress=None):
    if not urllib.parse.urlparse(url).path.lower().endswith(IMAGE_EXT):
        url = probe_image(url)["image"]
    ext = os.path.splitext(urllib.parse.urlparse(url).path)[1].lower() or ".jpg"
    out = os.path.join(workdir, "media" + ext)
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": url})
    with urllib.request.urlopen(req, timeout=30) as resp, open(out, "wb") as fh:
        shutil.copyfileobj(resp, fh)
    if on_progress:
        on_progress({"phase": "done", "pct": 100})
    return out, {"title": "", "description": ""}


# ---------------------------------------------------------------- caption burn

def _wrap(text, width_chars, max_lines=3):
    words = re.sub(r"\s+", " ", text or "").strip().split(" ")
    lines, cur = [], ""
    for w in words:
        cand = (cur + " " + w).strip()
        if len(cand) <= width_chars or not cur:
            cur = cand
        else:
            lines.append(cur)
            cur = w
            if len(lines) == max_lines:
                break
    if cur and len(lines) < max_lines:
        lines.append(cur)
    if len(lines) == max_lines:
        joined = " ".join(lines)
        if len(joined) < len(re.sub(r"\s+", " ", text or "").strip()):
            last = lines[-1]
            lines[-1] = (last[: max(0, width_chars - 1)].rstrip() + "…")
    return lines


def build_ass(caption, width, height, title=""):
    """ASS file with the caption in a top band, Arabic-safe (RLM + Arabic font)."""
    text = (caption or title or "").strip()
    vertical = height > width * 1.2
    font_size = max(18, int(width * (0.062 if vertical else 0.042)))
    margin_v = int(height * 0.035)
    chars = max(14, int((width * 0.86) / (font_size * 0.392)))
    lines = _wrap(text, chars, 4 if vertical else 3)
    body = "\\N".join("\u200f" + ln for ln in lines)

    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {width}
PlayResY: {height}
WrapStyle: 0
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,{FONT_NAME},{font_size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H78000000,0,0,0,0,100,100,0,0,3,{max(6, font_size // 5)},0,8,{int(width * 0.05)},{int(width * 0.05)},{margin_v},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,9:59:59.00,Cap,,0,0,0,,{{\\an8\\q2}}{body}
"""
    return header


def _dimensions(path):
    out = subprocess.run(
        [FFPROBE, "-v", "error", "-select_streams", "v:0",
         "-show_entries", "stream=width,height", "-of", "csv=p=0", path],
        capture_output=True, text=True, check=True).stdout.strip().splitlines()[0]
    w, h = out.split(",")[:2]
    return int(w), int(h)


def burn_caption(src, dst, caption, workdir, on_progress=None, max_height=720):
    """Re-encode once, with the caption drawn into the top band by libass."""
    w, h = _dimensions(src)
    scale = None
    if max_height and h > max_height:
        nh = int(max_height)
        nw = int(round(w * nh / h / 2) * 2)
        scale = (nw, nh)
        w, h = nw, nh
    ass_path = os.path.join(workdir, "caption.ass")
    with open(ass_path, "w", encoding="utf-8") as fh:
        fh.write(build_ass(caption, w, h))

    dur = 0.0
    try:
        dur = float(subprocess.run(
            [FFPROBE, "-v", "error", "-show_entries",
             "format=duration", "-of", "csv=p=0", src],
            capture_output=True, text=True, check=True).stdout.strip())
    except Exception:  # noqa: BLE001
        dur = 0.0

    cmd = [FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-i", src,
           "-vf", (f"scale={scale[0]}:{scale[1]}," if scale else "") +
                  f"ass=filename={ass_path}:fontsdir={FONT_DIR}",
           "-c:v", "libx264", "-preset", "ultrafast", "-crf", "25",
           "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
           "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", dst]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    for line in proc.stdout:
        if line.startswith("out_time_ms=") and dur:
            try:
                ms = int(line.split("=", 1)[1])
            except ValueError:
                continue
            if on_progress:
                on_progress({"phase": "burning", "pct": round(min(99.0, ms / (dur * 1e6) * 100), 1)})
    err = proc.stderr.read()
    proc.wait()
    if proc.returncode != 0:
        raise EngineError("burn_failed", err[-500:])
    if on_progress:
        on_progress({"phase": "done", "pct": 100})
    return dst


def safe_name(title, ext="mp4"):
    base = re.sub(r"[\\/:*?\"<>|]+", " ", title or "download").strip()
    base = re.sub(r"\s+", " ", base)[:80].strip() or "download"
    return f"{base}.{ext.lstrip('.')}"
