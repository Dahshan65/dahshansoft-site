// صفحة الإدارة: عرض المعلمين وتفعيل الاشتراك يدويا بعد استلام الدفع
const $ = (s) => document.querySelector(s);
let token = sessionStorage.getItem("zs_admin") || "";
let teachers = [];

async function call(path, body) {
  const init = { headers: { authorization: `Bearer ${token}` } };
  if (body) { init.method = "POST"; init.headers["content-type"] = "application/json"; init.body = JSON.stringify(body); }
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || "خطأ"); e.status = res.status; throw e; }
  return data;
}

function toast(m) {
  const t = $("#toast"); t.textContent = m; t.classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 2500);
}

const fmt = (sec) => new Date(sec * 1000).toLocaleDateString("ar-JO", { day: "numeric", month: "short", year: "numeric" });
const label = { paid: "مشترك", trial: "تجريبي", expired: "منتهٍ" };

async function load() {
  try {
    teachers = (await call("/api/admin/teachers")).teachers;
  } catch (e) {
    if (e.status === 401) { sessionStorage.removeItem("zs_admin"); token = ""; showLogin(e.message); return; }
    toast(e.message); return;
  }
  $("#token-form").hidden = true; $("#panel").hidden = false; $("#logout").hidden = false;
  const c = { paid: 0, trial: 0, expired: 0 };
  for (const t of teachers) c[t.access.status]++;
  $("#summary").textContent = `${teachers.length} معلما: ${c.paid} مشترك، ${c.trial} تجريبي، ${c.expired} منتهٍ`;
  render();
}

function render() {
  const q = $("#q").value.trim().toLowerCase();
  const rows = teachers.filter((t) => !q || `${t.name} ${t.email} ${t.school}`.toLowerCase().includes(q));
  $("#rows").replaceChildren(...rows.map((t) => {
    const tr = document.createElement("tr");
    const cell = (text, cls) => { const td = document.createElement("td"); td.textContent = text; if (cls) td.className = cls; return td; };
    const who = cell(t.name); const small = document.createElement("div"); small.className = "muted small"; small.dir = "ltr"; small.textContent = t.email; who.append(small);
    const status = cell(`${label[t.access.status]} حتى ${fmt(t.access.until)}`, "st-" + t.access.status);
    const actions = document.createElement("td");
    for (const [days, text] of [[30, "+ شهر"], [120, "+ فصل"], [365, "+ سنة"]]) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "button compact"; b.textContent = text;
      b.addEventListener("click", async () => {
        if (!confirm(`تفعيل ${t.name} لمدة ${days} يوما؟`)) return;
        try { await call("/api/admin/activate", { id: t.id, days }); toast("تم التفعيل"); load(); } catch (e) { toast(e.message); }
      });
      actions.append(b, " ");
    }
    if (t.access.status === "paid") {
      const b = document.createElement("button");
      b.type = "button"; b.className = "button ghost compact danger"; b.textContent = "إلغاء";
      b.addEventListener("click", async () => {
        if (!confirm(`إلغاء اشتراك ${t.name}؟`)) return;
        try { await call("/api/admin/deactivate", { id: t.id }); load(); } catch (e) { toast(e.message); }
      });
      actions.append(b);
    }
    tr.append(who, cell(t.school || "—"), cell(String(t.plans)), status, actions);
    return tr;
  }));
}

function showLogin(msg) {
  $("#token-form").hidden = false; $("#panel").hidden = true; $("#logout").hidden = true;
  $("#err").textContent = msg || "";
}

$("#token-form").addEventListener("submit", (e) => {
  e.preventDefault();
  token = new FormData(e.target).get("token").trim();
  sessionStorage.setItem("zs_admin", token);
  load();
});
$("#logout").addEventListener("click", () => { sessionStorage.removeItem("zs_admin"); token = ""; showLogin(); });
$("#q").addEventListener("input", render);
if (token) load(); else showLogin();
