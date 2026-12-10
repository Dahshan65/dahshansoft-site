// واجهة بوابة ذاكرلي للمدارس
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = { teacher: null, ai: false, plans: [], plan: null, dirty: false, config: {} };

// ---------- اتصال بالخادم ----------
async function api(path, options = {}) {
  const init = { method: options.method || "GET", headers: {}, credentials: "same-origin" };
  if (init.method !== "GET") {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body ?? {});
  }
  const res = await fetch(path, init);
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const err = new Error(data.error || "تعذر الاتصال، تحقق من الإنترنت.");
    err.status = res.status;
    throw err;
  }
  return data;
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2600);
}

function show(view) {
  $("#loading").hidden = true;
  renderAccess(view);
  for (const v of $$(".view")) v.hidden = v.id !== `view-${view}`;
  $("#user-box").hidden = !state.teacher;
  if (state.teacher) $("#user-name").textContent = state.teacher.name;
  window.scrollTo(0, 0);
}

// ---------- الاشتراك ----------
function renderAccess(view) {
  const box = $("#access-banner");
  const access = state.teacher && state.teacher.access;
  if (!access || view === "auth" || access.status === "paid") { box.hidden = true; return; }
  const days = Math.max(0, Math.ceil((access.until * 1000 - Date.now()) / 86400000));
  const cfg = state.config;
  const wa = cfg.whatsapp ? `https://wa.me/${cfg.whatsapp}?text=${encodeURIComponent(
    `السلام عليكم، أود الاشتراك في ذاكرلي للمدارس (تحضير الدروس).\nالاسم: ${state.teacher.name}\nالبريد: ${state.teacher.email}`)}` : "";
  box.replaceChildren();
  box.className = "access-banner no-print " + access.status;
  const text = document.createElement("span");
  if (access.status === "trial") {
    text.textContent = days <= 1 ? "تنتهي فترتك التجريبية المجانية اليوم." : `أنت في الفترة التجريبية المجانية. متبقٍ ${days} يوما.`;
  } else {
    text.textContent = "انتهت الفترة التجريبية. يمكنك عرض خططك وطباعتها، ولإنشاء خطط جديدة أو تعديلها فعّل اشتراكك.";
  }
  box.append(text);
  if (cfg.price) {
    const price = document.createElement("b");
    price.textContent = ` الاشتراك: ${cfg.price}.`;
    box.append(price);
  }
  if (wa) {
    const a = document.createElement("a");
    a.className = "button compact " + (access.status === "expired" ? "" : "ghost");
    a.href = wa; a.target = "_blank"; a.rel = "noopener";
    a.textContent = "اشترك عبر واتساب";
    box.append(a);
  }
  box.hidden = false;
}

// ---------- الدخول ----------
function setupAuth() {
  for (const tab of $$(".tab")) {
    tab.addEventListener("click", () => {
      for (const t of $$(".tab")) t.classList.toggle("active", t === tab);
      $("#login-form").hidden = tab.dataset.tab !== "login";
      $("#register-form").hidden = tab.dataset.tab !== "register";
      $("#auth-error").textContent = "";
    });
  }
  const submit = (form, path) => form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const button = $("button[type=submit]", form);
    button.disabled = true;
    $("#auth-error").textContent = "";
    try {
      const data = await api(path, { method: "POST", body: Object.fromEntries(new FormData(form)) });
      state.teacher = data.teacher;
      form.reset();
      await openList();
    } catch (err) {
      $("#auth-error").textContent = err.message;
    } finally {
      button.disabled = false;
    }
  });
  submit($("#login-form"), "/api/login");
  submit($("#register-form"), "/api/register");
  $("#logout").addEventListener("click", async () => {
    if (state.dirty && !confirm("لديك تعديلات غير محفوظة. هل تريد الخروج؟")) return;
    await api("/api/logout", { method: "POST", body: {} }).catch(() => {});
    state.teacher = null;
    state.dirty = false;
    history.replaceState(null, "", "/");
    show("auth");
  });
}

// ---------- قائمة الخطط ----------
async function openList() {
  history.replaceState(null, "", "/");
  const data = await api("/api/plans");
  state.plans = data.plans;
  $("#school-line").textContent = state.teacher.school ? `${state.teacher.name} · ${state.teacher.school}` : state.teacher.name;
  renderList();
  show("list");
}

function renderList() {
  const q = $("#search").value.trim();
  const items = state.plans.filter((p) => !q || `${p.title} ${p.subject} ${p.grade}`.includes(q));
  const box = $("#plans");
  box.replaceChildren(...items.map((p) => {
    const a = document.createElement("a");
    a.className = "plan-item card";
    a.href = `/plan/${p.id}`;
    a.addEventListener("click", (e) => { e.preventDefault(); openPlan(p.id); });
    const title = document.createElement("strong");
    title.textContent = p.title || "بدون عنوان";
    const meta = document.createElement("span");
    meta.className = "muted small";
    meta.textContent = [p.subject, p.grade && `الصف ${p.grade}`, formatDate(p.updated_at)].filter(Boolean).join(" · ");
    a.append(title, meta);
    return a;
  }));
  $("#empty").hidden = state.plans.length > 0;
}

function formatDate(sql) {
  if (!sql) return "";
  const d = new Date(sql.replace(" ", "T") + "Z");
  return d.toLocaleDateString("ar-JO", { day: "numeric", month: "short", year: "numeric" });
}

// ---------- محرر الخطة ----------
function emptyPlan() {
  return {
    subject: "", grade: "", section: "", unit: "", lesson: "", pages: "", periods: "1", dateFrom: "", dateTo: "",
    priorLearning: "", horizontalIntegration: "", verticalIntegration: "",
    outcomes: [], materials: ["الكتاب المدرسي", "السبورة"], strategies: [],
    assessment: { strategy: "", tool: "" },
    procedures: [
      { phase: "التهيئة", step: "", time: "5 د" },
      { phase: "العرض", step: "", time: "25 د" },
      { phase: "التقويم", step: "", time: "10 د" },
      { phase: "الغلق", step: "", time: "5 د" },
    ],
    differentiation: "", homework: "",
    reflection: { satisfied: "", challenges: "", improvements: "" },
    followup: [],
  };
}

async function openPlan(id) {
  if (id) {
    try {
      const data = await api(`/api/plans/${id}`);
      state.plan = data.plan;
    } catch (err) {
      toast(err.message);
      return openList();
    }
    history.replaceState(null, "", `/plan/${id}`);
  } else {
    state.plan = emptyPlan();
    history.replaceState(null, "", "/plan/new");
  }
  fillForm(state.plan);
  aiFiles.length = 0; renderAiFiles();
  $("[name=aiNotes]").value = ""; $("[name=aiLessonText]").value = "";
  state.dirty = false;
  updateSaveState();
  $("#delete").hidden = !state.plan.id;
  $("#duplicate").hidden = !state.plan.id;
  show("editor");
}

function fillForm(plan) {
  const form = $("#plan-form");
  for (const el of $$("input[name], textarea[name]", form)) {
    if (el.name === "aiNotes" || el.name === "aiLessonText") continue;
    const [a, b] = el.name.split(".");
    el.value = (b ? (plan[a] || {})[b] : plan[a]) || "";
  }
  for (const box of $$(".list-field", form)) renderListField(box, plan[box.dataset.list] || []);
  syncChips();
  renderProcedures(plan.procedures || []);
  renderFollowup(plan.followup || []);
}

function readForm() {
  const form = $("#plan-form");
  const plan = { assessment: {}, reflection: {} };
  for (const el of $$("input[name], textarea[name]", form)) {
    if (el.name === "aiNotes" || el.name === "aiLessonText") continue;
    const [a, b] = el.name.split(".");
    if (b) plan[a][b] = el.value;
    else plan[a] = el.value;
  }
  for (const box of $$(".list-field", form)) {
    plan[box.dataset.list] = $$("input", box).map((i) => i.value.trim()).filter(Boolean);
  }
  plan.procedures = $$("#procedures .proc-row").map((row) => ({
    phase: $("[data-k=phase]", row).value, step: $("[data-k=step]", row).value, time: $("[data-k=time]", row).value,
  })).filter((p) => p.step.trim());
  plan.followup = $$("#followup .follow-row").map((row) => Object.fromEntries(
    $$("[data-k]", row).map((i) => [i.dataset.k, i.value])
  )).filter((f) => Object.values(f).some((v) => v.trim()));
  return plan;
}

function renderListField(box, values) {
  box.replaceChildren();
  const add = (value = "") => {
    const row = document.createElement("div");
    row.className = "list-row";
    const input = document.createElement("input");
    input.value = value;
    input.placeholder = box.dataset.placeholder || "";
    const del = removeButton(() => { row.remove(); markDirty(); if (box.dataset.list === "strategies") syncChips(); });
    row.append(input, del);
    box.insertBefore(row, box.lastElementChild);
    return input;
  };
  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "button ghost compact";
  addBtn.textContent = "+ إضافة";
  addBtn.addEventListener("click", () => add().focus());
  box.append(addBtn);
  box.add = add;
  for (const v of values) add(v);
  if (!values.length && box.dataset.list !== "strategies") add();
}

function removeButton(onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "remove";
  b.setAttribute("aria-label", "حذف");
  b.textContent = "×";
  b.addEventListener("click", onClick);
  return b;
}

function syncChips() {
  const box = $(".list-field[data-list=strategies]");
  const chosen = new Set($$("input", box).map((i) => i.value.trim()));
  for (const chip of $$("[data-chips=strategies] button")) chip.classList.toggle("on", chosen.has(chip.textContent));
}

function setupChips() {
  for (const chip of $$("[data-chips=strategies] button")) {
    chip.addEventListener("click", () => {
      const box = $(".list-field[data-list=strategies]");
      const existing = $$("input", box).find((i) => i.value.trim() === chip.textContent);
      if (existing) existing.parentElement.remove();
      else box.add(chip.textContent);
      syncChips();
      markDirty();
    });
  }
}

function renderProcedures(list) {
  const box = $("#procedures");
  box.replaceChildren();
  for (const p of list) addProcedure(p);
  updateTimeTotal();
}

function addProcedure(p = { phase: "العرض", step: "", time: "" }) {
  const row = document.createElement("div");
  row.className = "proc-row";
  const phase = document.createElement("input");
  phase.dataset.k = "phase"; phase.value = p.phase; phase.setAttribute("list", "phases"); phase.setAttribute("aria-label", "المرحلة");
  const step = document.createElement("textarea");
  step.dataset.k = "step"; step.value = p.step; step.rows = 2; step.setAttribute("aria-label", "الإجراءات");
  const time = document.createElement("input");
  time.dataset.k = "time"; time.value = p.time; time.setAttribute("aria-label", "الزمن"); time.placeholder = "5 د";
  row.append(phase, step, time, removeButton(() => { row.remove(); markDirty(); updateTimeTotal(); }));
  $("#procedures").append(row);
  return step;
}

function updateTimeTotal() {
  const minutes = $$("#procedures [data-k=time]").reduce((sum, i) => {
    const n = parseInt(toLatinDigits(i.value), 10);
    return sum + (Number.isFinite(n) ? n : 0);
  }, 0);
  const periods = parseInt(toLatinDigits($("[name=periods]").value), 10) || 1;
  const target = periods * 45;
  $("#time-total").textContent = minutes
    ? `مجموع الزمن: ${minutes} دقيقة من ${target} (${periods} × 45)${minutes !== target ? " ⚠️" : " ✓"}`
    : "";
}

function toLatinDigits(s) {
  return String(s || "").replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
}

function renderFollowup(list) {
  $("#followup").replaceChildren();
  for (const f of list) addFollow(f);
}

function addFollow(f = {}) {
  const row = document.createElement("div");
  row.className = "follow-row";
  const labels = { date: "اليوم والتاريخ", section: "الشعبة", period: "الحصة", achieved: "النتاجات المتحققة", homework: "الواجب البيتي" };
  for (const k of ["date", "section", "period", "achieved", "homework"]) {
    const i = document.createElement("input");
    i.dataset.k = k; i.value = f[k] || ""; i.setAttribute("aria-label", labels[k]); i.placeholder = labels[k];
    row.append(i);
  }
  row.append(removeButton(() => { row.remove(); markDirty(); }));
  $("#followup").append(row);
  return row.firstElementChild;
}

function markDirty() {
  state.dirty = true;
  updateSaveState();
}

function updateSaveState() {
  $("#save-state").textContent = state.dirty ? "تعديلات غير محفوظة" : (state.plan && state.plan.id ? "محفوظة ✓" : "");
}

async function savePlan() {
  const plan = readForm();
  if (!plan.lesson.trim()) { toast("اكتب عنوان الدرس أولا."); $("[name=lesson]").focus(); return false; }
  const button = $("#save");
  button.disabled = true;
  try {
    if (state.plan.id) {
      await api(`/api/plans/${state.plan.id}`, { method: "PUT", body: plan });
    } else {
      const data = await api("/api/plans", { method: "POST", body: plan });
      state.plan.id = data.id;
      history.replaceState(null, "", `/plan/${data.id}`);
      $("#delete").hidden = false;
      $("#duplicate").hidden = false;
    }
    Object.assign(state.plan, plan);
    state.dirty = false;
    updateSaveState();
    toast("تم حفظ الخطة");
    return true;
  } catch (err) {
    if (err.status === 401) { state.teacher = null; show("auth"); }
    if (err.status === 402) await refreshMe();
    toast(err.message);
    return false;
  } finally {
    button.disabled = false;
  }
}

// ---------- مرفقات المساعد: صور الصفحات أو PDF ----------
const aiFiles = [];
const MAX_PDF_BYTES = 9 * 1024 * 1024;

function renderAiFiles() {
  $("#ai-file-list").replaceChildren(...aiFiles.map((f, i) => {
    const chip = document.createElement("span");
    chip.className = "file-chip";
    chip.textContent = f.name;
    chip.append(removeButton(() => { aiFiles.splice(i, 1); renderAiFiles(); }));
    return chip;
  }));
}

function readAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

// تصغير الصورة لتسريع الرفع وتقليل التكلفة، مع بقاء النص مقروءا
async function shrinkImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url;
    });
    const scale = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    return { type: "image/jpeg", data: dataUrl.split(",")[1] };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function addAiFiles(list) {
  for (const file of list) {
    if (aiFiles.length >= 4) { toast("يمكن رفع 4 ملفات على الأكثر."); break; }
    try {
      if (file.type === "application/pdf") {
        if (file.size > MAX_PDF_BYTES) { toast("ملف PDF كبير. ارفع صفحات الدرس فقط (أقل من 9 ميغابايت)."); continue; }
        const data = (await readAsDataUrl(file)).split(",")[1];
        aiFiles.push({ name: file.name, type: "application/pdf", data });
      } else if (file.type.startsWith("image/")) {
        aiFiles.push({ name: file.name, ...(await shrinkImage(file)) });
      } else {
        toast("ارفع صورا أو ملف PDF فقط.");
      }
    } catch {
      toast(`تعذرت قراءة الملف ${file.name}`);
    }
  }
  renderAiFiles();
}

async function generateWithAI() {
  const plan = readForm();
  if (!plan.subject || !plan.grade || !plan.lesson) {
    toast("اكتب المبحث والصف وعنوان الدرس أولا.");
    return;
  }
  const hasContent = plan.outcomes.length || plan.procedures.some((p) => p.step.trim());
  if (hasContent && !confirm("سيستبدل المساعد النتاجات والإجراءات الحالية بمسودة جديدة. هل تريد المتابعة؟")) return;
  const button = $("#ai-generate");
  button.disabled = true;
  const label = button.textContent;
  button.textContent = "جار التحضير… (قد يستغرق دقيقة)";
  try {
    const data = await api("/api/generate", {
      method: "POST",
      body: {
        subject: plan.subject, grade: plan.grade, lesson: plan.lesson, unit: plan.unit,
        periods: plan.periods, notes: $("[name=aiNotes]").value,
        lessonText: $("[name=aiLessonText]").value,
        files: aiFiles.map(({ type, data }) => ({ type, data })),
      },
    });
    const merged = {
      ...plan, ...data.draft,
      section: plan.section, pages: plan.pages, dateFrom: plan.dateFrom, dateTo: plan.dateTo,
      reflection: plan.reflection, followup: plan.followup,
    };
    fillForm(merged);
    markDirty();
    toast(`جاهزة. راجع المسودة ثم احفظ. (متبقٍ اليوم: ${data.remaining})`);
  } catch (err) {
    toast(err.message);
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

// ---------- الطباعة ----------
function esc(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const nl = (s) => esc(s).replace(/\n/g, "<br>");
const ol = (arr) => arr.length ? `<ol>${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>` : "";

function buildPrint(plan) {
  const t = state.teacher || {};
  const procs = plan.procedures.map((p) => `<tr><td class="phase">${esc(p.phase)}</td><td>${nl(p.step)}</td><td class="time">${esc(p.time)}</td></tr>`).join("");
  const followRows = (plan.followup.length ? plan.followup : [{}, {}, {}]).map((f) =>
    `<tr><td>${esc(f.date)}</td><td>${esc(f.section)}</td><td>${esc(f.period)}</td><td>${esc(f.achieved)}</td><td>${esc(f.homework)}</td></tr>`).join("");
  return `
  <div class="sheet-head">
    <div><b>المدرسة:</b> ${esc(t.school)}</div>
    <h2>خطة درس</h2>
    <div><b>المعلم/ة:</b> ${esc(t.name)}</div>
  </div>
  <table class="info">
    <tr><td><b>المبحث:</b> ${esc(plan.subject)}</td><td><b>الصف:</b> ${esc(plan.grade)} ${esc(plan.section)}</td><td><b>عدد الحصص:</b> ${esc(plan.periods)}</td></tr>
    <tr><td><b>عنوان الوحدة:</b> ${esc(plan.unit)}</td><td><b>عنوان الدرس:</b> ${esc(plan.lesson)}</td><td><b>الصفحات:</b> ${esc(plan.pages)}</td></tr>
    <tr><td colspan="2"><b>الفترة الزمنية:</b> من ${esc(plan.dateFrom)} إلى ${esc(plan.dateTo)}</td><td></td></tr>
    <tr><td colspan="3"><b>التعلم القبلي:</b> ${nl(plan.priorLearning)}</td></tr>
    <tr><td colspan="3"><b>التكامل الأفقي:</b> ${nl(plan.horizontalIntegration)} &nbsp; <b>التكامل الرأسي:</b> ${nl(plan.verticalIntegration)}</td></tr>
  </table>
  <table class="main">
    <thead>
      <tr>
        <th rowspan="2">النتاجات الخاصة</th>
        <th rowspan="2">المواد والأدوات ومصادر التعلم</th>
        <th rowspan="2">استراتيجيات التدريس</th>
        <th colspan="2">التقويم</th>
        <th colspan="2">التنفيذ</th>
      </tr>
      <tr><th>الاستراتيجية</th><th>الأداة</th><th>الإجراءات</th><th>الزمن</th></tr>
    </thead>
    <tbody>
      <tr>
        <td>${ol(plan.outcomes)}</td>
        <td>${ol(plan.materials)}</td>
        <td>${ol(plan.strategies)}</td>
        <td>${esc(plan.assessment.strategy)}</td>
        <td>${esc(plan.assessment.tool)}</td>
        <td colspan="2" class="procs"><table>${procs}</table></td>
      </tr>
    </tbody>
  </table>
  ${plan.differentiation || plan.homework ? `<table class="info"><tr><td><b>مراعاة الفروق الفردية:</b> ${nl(plan.differentiation)}</td><td><b>الواجب البيتي:</b> ${nl(plan.homework)}</td></tr></table>` : ""}
  <div class="bottom">
    <table class="reflect">
      <tr><th>التأمل الذاتي</th></tr>
      <tr><td><b>أشعر بالرضا عن:</b> ${nl(plan.reflection.satisfied)}</td></tr>
      <tr><td><b>تحديات واجهتني:</b> ${nl(plan.reflection.challenges)}</td></tr>
      <tr><td><b>اقتراحات للتحسين:</b> ${nl(plan.reflection.improvements)}</td></tr>
    </table>
    <table class="follow">
      <tr><th colspan="5">جدول متابعة التنفيذ</th></tr>
      <tr><th>اليوم والتاريخ</th><th>الشعبة</th><th>الحصة</th><th>النتاجات المتحققة</th><th>الواجب البيتي</th></tr>
      ${followRows}
    </table>
  </div>
  <div class="sign"><span>إعداد المعلم/ة: ${esc(t.name)}</span><span>مدير/ة المدرسة: ..............</span><span>المشرف/ة التربوي/ة: ..............</span></div>
  <p class="foot">ذاكرلي للمدارس · schools.zakerlee.com</p>`;
}

// ---------- التشغيل ----------
function setupEditor() {
  const form = $("#plan-form");
  form.addEventListener("input", (e) => {
    if (e.target.name === "aiNotes" || e.target.name === "aiLessonText" || e.target.id === "ai-files") return;
    markDirty();
    if (e.target.dataset.k === "time" || e.target.name === "periods") updateTimeTotal();
    if (e.target.closest(".list-field[data-list=strategies]")) syncChips();
  });
  form.addEventListener("submit", (e) => e.preventDefault());
  $("#add-proc").addEventListener("click", () => { addProcedure().focus(); markDirty(); });
  $("#add-follow").addEventListener("click", () => { addFollow().focus(); markDirty(); });
  $("#save").addEventListener("click", savePlan);
  $("#back").addEventListener("click", () => {
    if (state.dirty && !confirm("لديك تعديلات غير محفوظة. هل تريد الرجوع دون حفظ؟")) return;
    state.dirty = false;
    openList();
  });
  $("#print").addEventListener("click", () => {
    const plan = readForm();
    $("#print-sheet").innerHTML = buildPrint(plan);
    window.print();
  });
  $("#duplicate").addEventListener("click", async () => {
    if (state.dirty && !(await savePlan())) return;
    const copy = readForm();
    copy.lesson = `${copy.lesson} (نسخة)`;
    copy.followup = [];
    copy.reflection = { satisfied: "", challenges: "", improvements: "" };
    try {
      const data = await api("/api/plans", { method: "POST", body: copy });
      toast("تم إنشاء نسخة");
      openPlan(data.id);
    } catch (err) { toast(err.message); }
  });
  $("#delete").addEventListener("click", async () => {
    if (!confirm("هل تريد حذف هذه الخطة نهائيا؟")) return;
    try {
      await api(`/api/plans/${state.plan.id}`, { method: "DELETE" });
      state.dirty = false;
      toast("تم الحذف");
      openList();
    } catch (err) { toast(err.message); }
  });
  $("#ai-generate").addEventListener("click", generateWithAI);
  $("#ai-files").addEventListener("change", async (e) => { await addAiFiles([...e.target.files]); e.target.value = ""; });
  $("#new-plan").addEventListener("click", () => openPlan(null));
  $("#search").addEventListener("input", renderList);
  setupChips();
  window.addEventListener("beforeunload", (e) => { if (state.dirty) e.preventDefault(); });
}

async function refreshMe() {
  try {
    const me = await api("/api/me");
    state.teacher = me.teacher;
    renderAccess("editor");
  } catch {}
}

async function start() {
  setupAuth();
  setupEditor();
  try {
    const config = await api("/api/config");
    state.config = config;
    state.ai = config.ai;
  } catch {}
  $("#ai-box").hidden = !state.ai;
  $("#pitch-ai").hidden = !state.ai;
  try {
    const me = await api("/api/me");
    state.teacher = me.teacher;
  } catch {
    show("auth");
    return;
  }
  const m = location.pathname.match(/^\/plan\/(\d+|new)$/);
  if (m) openPlan(m[1] === "new" ? null : Number(m[1]));
  else openList();
}

start();
