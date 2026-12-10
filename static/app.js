const $ = (id) => document.getElementById(id);

const state = {
  info: null,
  height: null,
  fmtId: null,
  mode: "original",
  job: null,
  fileUrl: null,
  fileName: null,
  caption: "",
  kind: "video",
};

const ERR = {
  bad_url: "اللينك مش صح. تأكد إنه بيبدأ بـ https://",
  unsupported: "اللينك ده مش مدعوم. جرّب لينك بوست فيه فيديو أو صورة.",
  no_media: "مفيش فيديو أو صورة في اللينك ده.",
  unavailable: "المحتوى مش متاح أو اتحذف.",
  login_required: "البوست ده محتاج تسجيل دخول. البوستات العامة بس هي اللي بتشتغل من غير حساب.",
  youtube_bot: "يوتيوب بيرفض التحميل من سيرفرات الاستضافة (بيطلب تأكيد إنك مش بوت). جرّب X أو تيك توك، أو استخدم ملف الكوكيز.",
  timeout: "التحميل استغرق وقت طويل. جرّب جودة أقل أو فيديو أقصر.",
  busy: "فيه تحميل شغال دلوقتي. استنى ثانية وجرّب تاني.",
  burn_failed: "حرق الكابشن فشل. جرّب «الملف زي ما هو».",
  failed: "حصلت مشكلة في التحميل. جرّب تاني.",
  gone: "الملف اتمسح من السيرفر. حمّله تاني.",
};

const show = (id) => {
  for (const s of document.querySelectorAll(".screen")) s.hidden = s.id !== id;
  window.scrollTo({ top: 0 });
};

const showErr = (el, msg) => {
  el.textContent = msg;
  el.hidden = !msg;
};

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data.detail || {};
    throw new Error(ERR[detail.code] || ERR.failed);
  }
  return data;
}

/* ---------- home ---------- */

$("paste").addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) $("url").value = text.trim();
  } catch {
    $("url").focus();
  }
});

$("url").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("go").click();
});

$("go").addEventListener("click", async () => {
  const url = $("url").value.trim();
  showErr($("home-err"), "");
  if (!url) {
    showErr($("home-err"), ERR.bad_url);
    return;
  }
  show("s-load");
  try {
    const info = await api("/api/probe", { url });
    state.info = info;
    state.caption = info.caption || "";
    state.kind = info.kind;
    state.height = info.qualities?.[0]?.height ?? null;
    state.fmtId = info.qualities?.[0]?.fmt_id ?? null;
    state.mode = "original";
    renderResult(url);
    show("s-result");
  } catch (e) {
    show("s-home");
    showErr($("home-err"), e.message);
  }
});

$("back").addEventListener("click", () => {
  state.info = null;
  show("s-home");
});

/* ---------- result ---------- */

function renderResult(url) {
  const info = state.info;
  $("title").textContent = info.title || "بدون عنوان";
  $("uploader").textContent = info.uploader || info.platform || "";
  $("dur").textContent = info.duration_text || (info.kind === "photos" ? `${info.count} صور` : "");

  const img = $("thumb-img");
  const src = info.kind === "photos" && info.photos?.length
    ? info.photos[0].thumb
    : (info.thumbnail || info.image || "");
  img.src = src ? "/api/thumb?u=" + encodeURIComponent(src) : "";
  img.onerror = () => { img.style.display = "none"; };
  img.style.display = src ? "block" : "none";

  const cap = info.caption || "";
  $("caption").textContent = cap;
  $("caption-card").hidden = !cap;
  $("caption").classList.remove("open");
  $("cap-more").hidden = cap.length < 160;
  $("cap-more").textContent = "المزيد";

  const box = $("qualities");
  box.innerHTML = "";
  (info.qualities || []).forEach((q, i) => {
    const b = document.createElement("button");
    b.className = "chip" + (i === 0 ? " is-on" : "");
    b.type = "button";
    b.innerHTML = `${q.label}${q.size ? `<small class="size-ltr">${q.size}</small>` : ""}`;
    b.onclick = () => {
      state.height = q.height;
      state.fmtId = q.fmt_id;
      for (const c of box.children) c.classList.remove("is-on");
      b.classList.add("is-on");
      syncMode();
    };
    box.appendChild(b);
  });

  const isPhoto = info.kind === "photos";
  const isImage = info.kind === "image" || isPhoto;
  $("quality-block").hidden = isImage;
  $("mode-block").hidden = isImage || !cap;
  $("qual-hint").textContent = isImage ? "" : `${(info.qualities || []).length} جودة متاحة`;
  $("start").hidden = isPhoto;
  $("start").textContent = "تنزيل";
  $("photos-block").hidden = !isPhoto;
  if (isPhoto) renderPhotos();
  syncMode();
}

/* ---------- photos ---------- */

const thumbUrl = (u) => "/api/thumb?u=" + encodeURIComponent(u);
const photoUrl = (u) => "/api/photo?u=" + encodeURIComponent(u);

function photoName(i) {
  const base = (state.info?.title || "")
    .replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 40).trim() || "photo";
  return `${base}-${String(i).padStart(2, "0")}.jpg`;
}

function renderPhotos() {
  const photos = state.info?.photos || [];
  const grid = $("photo-grid");
  grid.innerHTML = "";
  photos.forEach((p, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ph";
    b.innerHTML = `<img loading="lazy" src="${thumbUrl(p.thumb)}" alt=""><span class="ph-n">${i + 1}</span>`;
    b.onclick = () => openPhoto(p, i);
    grid.appendChild(b);
  });
  $("photos-hint").textContent = `${photos.length} صور · اضغط على الصورة`;
}

function openPhoto(p, i) {
  const name = photoName(i + 1);
  $("p-img").src = photoUrl(p.full);
  $("p-name").textContent = name;
  const save = $("p-save");
  save.href = photoUrl(p.full) + "&dl=1&name=" + encodeURIComponent(name);
  save.setAttribute("download", name);
  $("p-caption").textContent = state.caption || "";
  $("p-caption").hidden = !state.caption;
  $("pviewer").hidden = false;
}

function closePhoto() {
  $("pviewer").hidden = true;
  $("p-img").removeAttribute("src");
}

$("p-close").addEventListener("click", closePhoto);
$("p-img").addEventListener("error", () => {
  $("p-name").textContent = "الصورة مش راضية تفتح. اقفل وجرب اللينك تاني.";
});

function syncMode() {
  const cap = state.caption;
  const burnBtn = document.querySelector('[data-mode="burn"]');
  burnBtn.disabled = !cap;
  $("mode-block").hidden = !cap || state.kind !== "video";
  state.mode = cap && state.mode === "burn" ? "burn" : "original";
  for (const b of document.querySelectorAll(".seg-btn")) {
    b.classList.toggle("is-on", b.dataset.mode === state.mode);
  }
}

for (const b of document.querySelectorAll(".seg-btn")) {
  b.addEventListener("click", () => {
    if (b.disabled) return;
    state.mode = b.dataset.mode;
    syncMode();
  });
}

$("cap-more").addEventListener("click", () => {
  const open = $("caption").classList.toggle("open");
  $("cap-more").textContent = open ? "أقل" : "المزيد";
});

$("copy-cap").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(state.caption);
    $("copy-cap").textContent = "تم النسخ";
    setTimeout(() => ($("copy-cap").textContent = "نسخ"), 1600);
  } catch {}
});

/* ---------- download ---------- */

$("start").addEventListener("click", async () => {
  showErr($("result-err"), "");
  const btn = $("start");
  btn.disabled = true;
  try {
    const job = await api("/api/download", {
      url: $("url").value.trim(),
      height: state.height,
      fmt_id: state.fmtId,
      mode: state.mode,
      caption: state.caption,
      title: state.info?.title || "",
      kind: state.kind,
    });
    state.job = job.id;
    $("bar").style.width = "0%";
    $("pct").textContent = "0%";
    $("phase").textContent = "بنبدأ…";
    show("s-progress");
    poll();
  } catch (e) {
    showErr($("result-err"), e.message);
  } finally {
    btn.disabled = false;
  }
});

const PHASE = {
  queued: "في الطابور…",
  starting: "بنجهّز التحميل…",
  downloading: "بننزّل من السيرفر…",
  merging: "بندمج الصوت والصورة…",
  burning: "بنحرق الكابشن جوه الفيديو…",
  done: "خلص",
};

async function poll() {
  let data;
  try {
    data = await api("/api/job/" + state.job);
  } catch (e) {
    show("s-result");
    showErr($("result-err"), e.message);
    return;
  }

  if (data.status === "error") {
    show("s-result");
    const code = data.error?.code;
    showErr($("result-err"), ERR[code] || ERR.failed);
    return;
  }

  if (data.status === "done") {
    state.fileUrl = "/api/file/" + state.job;
    state.fileName = data.file_name || "download.mp4";
    $("save").href = state.fileUrl;
    $("save").setAttribute("download", state.fileName);
    $("done-name").textContent = state.fileName;
    $("done-size").innerHTML = `<span class="size-ltr">${fmtSize(data.size)}</span>`;
    $("watch").hidden = state.kind !== "video";
    show("s-done");
    return;
  }

  const pct = data.pct ?? 0;
  $("phase").textContent = PHASE[data.phase] || PHASE.downloading;
  $("pct").textContent = Math.round(pct) + "%";
  $("bar").style.width = Math.max(4, pct) + "%";
  setTimeout(poll, 900);
}

function fmtSize(bytes) {
  if (!bytes) return "";
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

$("again").addEventListener("click", () => {
  $("url").value = "";
  show("s-home");
});

/* ---------- viewer ---------- */

$("watch").addEventListener("click", () => {
  const v = $("v-video");
  v.src = state.fileUrl;
  $("v-caption").textContent = state.caption || "";
  $("v-caption").hidden = !state.caption;
  $("viewer").hidden = false;
  $("viewer").classList.remove("hide-ui");
  v.play().catch(() => {});
  setPlayIcon(false);
});

const closeViewer = () => {
  const v = $("v-video");
  v.pause();
  v.removeAttribute("src");
  v.load();
  $("viewer").hidden = true;
};

$("v-close").addEventListener("click", closeViewer);

function setPlayIcon(playing) {
  $("v-play").innerHTML = playing
    ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
}

$("v-play").addEventListener("click", () => {
  const v = $("v-video");
  if (v.paused) { v.play(); setPlayIcon(true); } else { v.pause(); setPlayIcon(false); }
});

$("v-fwd").addEventListener("click", () => {
  const v = $("v-video");
  v.currentTime = Math.min((v.duration || 0) - 0.2, v.currentTime + 10);
});

$("v-back").addEventListener("click", () => {
  const v = $("v-video");
  v.currentTime = Math.max(0, v.currentTime - 10);
});

$("v-save").addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = state.fileUrl;
  a.download = state.fileName || "download.mp4";
  a.click();
});

$("v-video").addEventListener("click", () => {
  $("viewer").classList.toggle("hide-ui");
});
