# تنزيل — video and photo downloader

Paste a link, pick a quality, and get the file. If the post has a caption (the text the
uploader wrote on X / Instagram / Facebook / TikTok), the app shows it with the video and
can also burn it into the top band of the file itself.

Mobile-first, Arabic RTL, built for a 366 px viewport.

## What is proven to work (tested 10 Dec 2026, from a datacenter host)

| Platform | Without an account | Notes |
| --- | --- | --- |
| X / Twitter | **Works** | Real 720p mp4 downloaded (1280x720 + audio). Caption comes from the post text. |
| Facebook | **Works** for public videos | Real 720p mp4 downloaded. Formats are labelled HD / SD; FB reports no resolution. |
| TikTok | **Works** | Real 1080x1920 mp4 downloaded. Requires `curl_cffi` impersonation (pinned in requirements). |
| Instagram | **Public posts only** | Photo posts work: every image in a carousel is shown in the result, one tap per photo to save it to the phone (no zip). Videos/reels as before. Private posts still need a login. |
| YouTube | **Does not work from a host** | Every player client returns "Sign in to confirm you're not a bot". Datacenter IP problem, not a code problem. |
| Any page with an image | **Works** | og:image / twitter:image extraction, tested on Wikipedia. |

YouTube: the only free workaround is cookies exported from his own browser, supplied as the
`COOKIES_TXT` env var (contents of a `cookies.txt`). That is his call, and it means his
YouTube session lives on the server. Without it, YouTube stays unsupported on free hosting.

## Run on the phone itself (Android, Termux)

YouTube blocks datacenter IPs ("Sign in to confirm you're not a bot") no matter which
yt-dlp client or PO token you use. The phone's own IP is not blocked, so running the app
on the phone is the free route that actually works. `requirements-termux.txt` skips
curl_cffi (no Android wheel); the app falls back without impersonation, which Instagram,
X and Facebook do not need.

## Run locally

```bash
pip install -r requirements.txt      # needs ffmpeg on PATH with libass
uvicorn app:app --host 127.0.0.1 --port 8000
```

## Deploy free (Render)

The app needs a server: yt-dlp and ffmpeg cannot run in a static page. Render's free web
service needs no credit card and supports Docker, which is the only way to get ffmpeg there.

1. Put this folder in a GitHub repository.
2. Render → New → Web Service → connect the repo.
3. Language: **Docker**. Instance type: **Free**. Region: Frankfurt.
4. Deploy. First build takes a few minutes; you get `https://<name>.onrender.com`.

`render.yaml` in this folder also works as a Blueprint.

### What free hosting actually costs in behaviour

- **0.1 CPU, 512 MB RAM.** Merging (no re-encode) is fine. Burning the caption re-encodes,
  so it is slow: expect minutes for a one-minute clip, and use "as-is" for anything longer.
- **Spins down after 15 minutes idle, ~1 minute cold start** on the next request.
- **Ephemeral disk**: a restart or redeploy deletes downloaded files. Jobs live in memory and
  are cleaned after 45 minutes anyway; the phone must save the file before then.
- **750 instance hours/month**, and a bandwidth allowance. If it runs out and no card is on
  file, Render suspends the service until the next month.
- **Service-initiated traffic**: Render may suspend a free service that pulls unusually heavy
  traffic from the public internet. Heavy downloading is exactly that, so this is the one
  limit that could bite.
- Hugging Face Spaces is no longer an option: Docker/Gradio Spaces now require a paid plan.

## Notes

- Caption burn uses libass + an ASS file (not drawtext), so Arabic shaping and RTL come from
  HarfBuzz. The font is bundled in `assets/fonts` (Noto Naskh Arabic, OFL).
- Burn output is capped at 720p so the free CPU can finish.
- Captions longer than 4 lines are truncated with an ellipsis on the burned copy; the app
  always shows the full caption.
- `MAX_ACTIVE_JOBS` (default 1 in Docker) caps concurrent downloads.

## تشغيل التطبيق على التليفون نفسه (Android)

يوتيوب بيرفض سيرفرات الاستضافة ("تأكد إنك مش بوت") مهما جرّبت من عميل أو توكن،
لكن شبكة تليفونك مش مرفوضة. فالحل المجاني اللي بيشتغل: التطبيق يشتغل على التليفون
نفسه، وتفتحه من كروم على `127.0.0.1:8000`. كل باكدجات المشروع ليها نسخة جاهزة
لمعالج التليفون (aarch64)، فمفيش أي بناء من السورس.

1. نزّل **Termux** من F-Droid (مش من Play Store، نسخة المتجر قديمة):
   `https://f-droid.org/packages/com.termux/`
2. في Termux:
   ```
   pkg update -y && pkg install -y proot-distro
   proot-distro install debian
   proot-distro login debian
   ```
3. جوّه Debian (هتلاقي السطر بدأ بـ `root@localhost`):
   ```
   apt update && apt install -y python3 python3-pip git ffmpeg
   git clone https://github.com/Maqdinho/tanzeel
   cd tanzeel
   pip install --break-system-packages -r requirements.txt
   ```
4. شغّل التطبيق:
   ```
   python3 -m uvicorn app:app --host 127.0.0.1 --port 8000
   ```
5. افتح كروم على التليفون: `http://127.0.0.1:8000`

ملاحظات: أول تثبيت بياخد شوية وقت وحجمه حوالي 1 جيجا، فخليه على الواي فاي.
سيب Termux شغّال وقت التحميل، ولو النظام بيهدّي التطبيقات اكتب في Termux
`termux-wake-lock`. الملفات بتنزل في مجلد Download بتاع التليفون زي أي تحميل عادي.
يوتيوب هنا بيشتغل لأن الطلب خارج من شبكة تليفونك مش من سيرفر استضافة.

## خطوات النشر (بالعربي)

1. اعمل حساب GitHub، وارفع محتويات الفولدر في ريبو جديد (من موقع GitHub نفسه، بالسحب والتنزيل).
2. اعمل حساب على Render وسجّل دخول بـ GitHub (مجاني، من غير كارت).
3. من Render: New → Web Service → اختار الريبو → Language: Docker → Instance: Free → Deploy.
4. استنى البيلد يخلص، وهتاخد لينك زي `https://اسم-الخدمة.onrender.com` تفتحه من تليفونك.
