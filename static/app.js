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
  hidePhotoBar();
  show("s-home");
});

/* ---------- result ---------- */

function renderResult(url) {
  const info = state.info;
  $("title").textContent = info.title || "بدون عنوان";
  $("uploader").textContent = info.uploader || info.platform || "";
  $("dur").textContent = info.duration_text || (info.kind === "photos" ? arCount(info.count) : "");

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
  $("photo-bar").hidden = !isPhoto;
  document.body.classList.toggle("has-photo-bar", isPhoto);
  if (isPhoto) renderPhotos();
  syncMode();
}

/* ---------- photos: pick the slides, then download the picked ones ---------- */

const thumbUrl = (u) => "/api/thumb?u=" + encodeURIComponent(u);
const photoUrl = (u) => "/api/photo?u=" + encodeURIComponent(u);

function photoName(i) {
  const base = (state.info?.title || "")
    .replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 40).trim() || "photo";
  return `${base}-${String(i).padStart(2, "0")}.jpg`;
}

/* A phone browser drops a download that no tap started, so the photos are
   fetched while the grid is on screen: the tap then only opens the share
   sheet, and the gallery gets the files the way the phone expects. */
const photoFiles = new Map();          // photo number -> File

function canShareFiles() {
  if (!navigator.canShare || !navigator.share) return false;
  try {
    const probe = new File([new Blob([""], { type: "image/jpeg" })], "a.jpg", { type: "image/jpeg" });
    return navigator.canShare({ files: [probe] });
  } catch (_) {
    return false;
  }
}

async function preparePhotos(list) {
  const todo = list.filter((p) => !photoFiles.has(p.i));
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const p = todo[next++];
      try {
        const res = await fetch(photoUrl(p.full));
        if (!res.ok) continue;
        const blob = await res.blob();
        photoFiles.set(p.i, new File([blob], photoName(p.i), { type: blob.type || "image/jpeg" }));
      } catch (_) { /* the note asks him to tap again */ }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

const allPhotos = () => state.info?.photos || [];
const pickedPhotos = () => allPhotos().filter((p) => p.sel);

function hidePhotoBar() {
  $("photo-bar").hidden = true;
  document.body.classList.remove("has-photo-bar");
}

function renderPhotos() {
  const list = allPhotos();
  const grid = $("photo-grid");
  grid.innerHTML = "";
  list.forEach((p) => {
    if (p.sel === undefined) p.sel = true;      // everything starts selected
    const tile = document.createElement("div");
    tile.className = "ph " + (p.sel ? "is-on" : "is-off");
    tile.innerHTML =
      `<img loading="lazy" src="${thumbUrl(p.thumb)}" alt="">` +
      `<span class="ph-n">${p.i}</span>` +
      `<span class="ph-check">${p.sel ? "\u2713" : ""}</span>` +
      `<button class="ph-eye" type="button" aria-label="شوف الصورة كبيرة">` +
      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5"/><path d="M20 15v5h-5"/><path d="M15 4h5v5"/><path d="M9 20H4v-5"/></svg>` +
      `</button>`;
    tile.addEventListener("click", () => {
      p.sel = !p.sel;
      paintTile(tile, p);
      syncPhotoAll();
      updatePhotoBar();
    });
    tile.querySelector(".ph-eye").addEventListener("click", (e) => {
      e.stopPropagation();
      openPhoto(p);
    });
    grid.appendChild(tile);
  });
  syncPhotoAll();
  updatePhotoBar();
}

function paintTile(tile, p) {
  tile.classList.toggle("is-on", p.sel);
  tile.classList.toggle("is-off", !p.sel);
  const mark = tile.querySelector(".ph-check");
  if (mark) mark.textContent = p.sel ? "\u2713" : "";
}

function syncPhotoAll() {
  const list = allPhotos();
  $("photo-all").textContent = list.every((p) => p.sel) ? "إلغاء الكل" : "تحديد الكل";
}

function arCount(n) {
  if (n === 1) return "صورة واحدة";
  if (n === 2) return "صورتين";
  if (n >= 3 && n <= 10) return `${n} صور`;
  return `${n} صورة`;
}

function arPicked(n) {
  if (n === 1) return "صورة واحدة مختارة";
  if (n === 2) return "صورتين مختارتين";
  return `${arCount(n)} مختارة`;
}

function updatePhotoBar() {
  const total = allPhotos().length;
  const n = pickedPhotos().length;
  $("photos-hint").textContent = `${n} من ${total} مختارة`;
  $("photo-count").textContent = n ? arPicked(n) : "مفيش صور مختارة";
  const btn = $("photo-dl");
  btn.disabled = n === 0;
  btn.textContent = n === 0 ? "حفظ الصور" : `حفظ ${arCount(n)}`;
  preparePhotos(pickedPhotos());
}

$("photo-all").addEventListener("click", () => {
  const list = allPhotos();
  const makeAll = !list.every((p) => p.sel);
  list.forEach((p) => (p.sel = makeAll));
  document.querySelectorAll(".ph").forEach((tile, i) => paintTile(tile, list[i]));
  syncPhotoAll();
  updatePhotoBar();
});

function downloadEach(list, note, btn) {
  note.textContent = "بننزّل " + arCount(list.length) + ". لو المتصفح سألك مرة واحدة، اختار «السماح».";
  list.forEach((p, i) => {
    setTimeout(() => {
      const name = photoName(p.i);
      const a = document.createElement("a");
      a.href = photoUrl(p.full) + "&dl=1&name=" + encodeURIComponent(name);
      a.download = name;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (i === list.length - 1) {
        setTimeout(() => {
          btn.disabled = false;
          note.textContent = "خلص. الصور في مجلد التنزيلات، ومنه بتظهر في الجاليري.";
        }, 1000);
      }
    }, i * 900);
  });
}

async function saveSelected() {
  const list = pickedPhotos();
  if (!list.length) return;
  const note = $("photo-note");
  const btn = $("photo-dl");
  btn.disabled = true;
  note.hidden = false;

  if (canShareFiles()) {
    if (!list.every((p) => photoFiles.has(p.i))) {
      note.textContent = "بنجهّز الصور… استنى ثانية صغيرة ودوس تاني.";
      await preparePhotos(list);
      btn.disabled = false;
      return;
    }
    try {
      await navigator.share({ files: list.map((p) => photoFiles.get(p.i)) });
      note.textContent = "من القائمة اختار «حفظ الصور»، وهي بتنزل في الجاليري على طول.";
      btn.disabled = false;
      return;
    } catch (err) {
      if (err && err.name === "AbortError") {
        note.textContent = "مفيش حاجة اتحفظت. دوس تاني وقت ما تكون جاهز.";
        btn.disabled = false;
        return;
      }
      /* the share sheet is not really there: fall through to plain downloads */
    }
  }

  downloadEach(list, note, btn);
}

$("photo-dl").addEventListener("click", saveSelected);

function openPhoto(p) {
  const name = photoName(p.i);
  state.viewing = p;
  $("p-img").src = photoUrl(p.full);
  $("p-name").textContent = name;
  const save = $("p-save");
  save.href = photoUrl(p.full) + "&dl=1&name=" + encodeURIComponent(name);
  save.setAttribute("download", name);
  $("p-caption").textContent = state.caption || "";
  $("p-caption").hidden = !state.caption;
  syncPickBtn();
  $("pviewer").hidden = false;
}

$("p-save").addEventListener("click", async (e) => {
  const p = state.viewing;
  if (!p || !canShareFiles()) return;      // the plain link still works without sharing
  const file = photoFiles.get(p.i);
  if (!file) {
    e.preventDefault();
    $("p-name").textContent = "بنجهّز الصورة… دوس «حفظ الصورة» تاني.";
    await preparePhotos([p]);
    return;
  }
  e.preventDefault();
  try {
    await navigator.share({ files: [file] });
  } catch (_) {}
});

function syncPickBtn() {
  const p = state.viewing;
  if (!p) return;
  $("p-pick").textContent = p.sel ? "شيلها من الاختيار" : "ضمّها للاختيار";
}

$("p-pick").addEventListener("click", () => {
  const p = state.viewing;
  if (!p) return;
  p.sel = !p.sel;
  syncPickBtn();
  const tile = document.querySelectorAll(".ph")[p.i - 1];
  if (tile) paintTile(tile, p);
  syncPhotoAll();
  updatePhotoBar();
});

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
