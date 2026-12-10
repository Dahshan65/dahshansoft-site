// بوابة ذاكرلي للمدارس: خادم Cloudflare Worker
// - حسابات المعلمين (بريد + كلمة مرور) وجلسات بكعكة HttpOnly
// - حفظ خطط الدروس في قاعدة D1
// - مساعد ذكي اختياري يقترح مسودة خطة الدرس (يعمل فقط إذا أُضيف المفتاح ANTHROPIC_API_KEY)
import Anthropic from "@anthropic-ai/sdk";

const SESSION_COOKIE = "zs_session";
const SESSION_DAYS = 30;
const PBKDF2_ITERATIONS = 100000; // أقصى ما يسمح به Workers
const MAX_PLAN_BYTES = 60000;
const LOGIN_MAX_FAILURES = 8;
const LOGIN_WINDOW_SECONDS = 15 * 60;
const DAY = 86400;
// القيم الافتراضية (يمكن تغييرها من متغيرات الـ Worker دون تعديل الكود)
const DEFAULT_PRICE_TEXT = "4 دنانير شهريا أو 30 دينارا للسنة، بالدفع عبر CliQ";
const DEFAULT_WHATSAPP = "962779221235";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await route(request, env, url);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error(error);
      return json({ error: "حدث خطأ غير متوقع، حاول مرة أخرى." }, 500);
    }
  },
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function route(request, env, url) {
  const method = request.method;
  const path = url.pathname;

  // حماية من الطلبات القادمة من مواقع أخرى: كل تعديل يجب أن يكون JSON
  if (method !== "GET" && method !== "HEAD") {
    const type = request.headers.get("content-type") || "";
    if (!type.includes("application/json")) throw new HttpError(415, "نوع الطلب غير مدعوم.");
  }

  if (path === "/api/config" && method === "GET") {
    return json({
      ai: Boolean(env.ANTHROPIC_API_KEY),
      trialDays: trialDays(env),
      price: env.PRICE_TEXT ?? DEFAULT_PRICE_TEXT,
      whatsapp: env.WHATSAPP ?? DEFAULT_WHATSAPP,
    });
  }
  if (path.startsWith("/api/admin/")) return admin(request, env, path, method);
  if (path === "/api/register" && method === "POST") return register(request, env);
  if (path === "/api/login" && method === "POST") return login(request, env);
  if (path === "/api/logout" && method === "POST") return logout(request, env);

  const teacher = await currentTeacher(request, env);
  if (!teacher) throw new HttpError(401, "يجب تسجيل الدخول.");

  if (path === "/api/me" && method === "GET") return json({ teacher: publicTeacher(teacher) });
  if (path === "/api/plans" && method === "GET") return listPlans(env, teacher);
  if (path === "/api/plans" && method === "POST") return requireActive(teacher) || createPlan(request, env, teacher);
  if (path === "/api/generate" && method === "POST") return requireActive(teacher) || generatePlan(request, env, teacher);

  const match = path.match(/^\/api\/plans\/(\d+)$/);
  if (match) {
    const id = Number(match[1]);
    if (method === "GET") return getPlan(env, teacher, id);
    if (method === "PUT") return requireActive(teacher) || updatePlan(request, env, teacher, id);
    if (method === "DELETE") return deletePlan(env, teacher, id);
  }
  throw new HttpError(404, "غير موجود.");
}

// ---------- الحسابات ----------

async function register(request, env) {
  const body = await readJson(request);
  const name = clean(body.name, 80);
  const school = clean(body.school, 120);
  const email = normalizeEmail(body.email);
  const password = String(body.password || "");
  if (name.length < 2) throw new HttpError(400, "اكتب اسمك.");
  if (!email) throw new HttpError(400, "البريد الإلكتروني غير صحيح.");
  if (password.length < 8) throw new HttpError(400, "كلمة المرور يجب أن تكون 8 أحرف على الأقل.");

  const existing = await env.DB.prepare("SELECT id FROM teachers WHERE email = ?").bind(email).first();
  if (existing) throw new HttpError(409, "هذا البريد مسجل مسبقا. سجّل الدخول بدلا من ذلك.");

  const salt = randomHex(16);
  const hash = await hashPassword(password, salt);
  const trialEnds = Math.floor(Date.now() / 1000) + trialDays(env) * DAY;
  const result = await env.DB.prepare(
    "INSERT INTO teachers (email, name, school, pass_hash, pass_salt, trial_ends) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(email, name, school, hash, salt, trialEnds).run();
  const teacherId = result.meta.last_row_id;
  const teacher = { id: teacherId, email, name, school, trial_ends: trialEnds, paid_until: 0 };
  return withSession(env, teacherId, json({ teacher: publicTeacher(teacher) }, 201));
}

async function login(request, env) {
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  const password = String(body.password || "");
  if (!email || !password) throw new HttpError(400, "اكتب البريد وكلمة المرور.");

  const now = Math.floor(Date.now() / 1000);
  const attempts = await env.DB.prepare("SELECT failures, window_start FROM login_attempts WHERE email = ?")
    .bind(email).first();
  if (attempts && now - attempts.window_start < LOGIN_WINDOW_SECONDS && attempts.failures >= LOGIN_MAX_FAILURES) {
    throw new HttpError(429, "محاولات كثيرة. انتظر ربع ساعة ثم حاول مجددا.");
  }

  const teacher = await env.DB.prepare("SELECT * FROM teachers WHERE email = ?").bind(email).first();
  const ok = teacher && timingSafeEqual(await hashPassword(password, teacher.pass_salt), teacher.pass_hash);
  if (!ok) {
    const fresh = !attempts || now - attempts.window_start >= LOGIN_WINDOW_SECONDS;
    await env.DB.prepare(
      `INSERT INTO login_attempts (email, failures, window_start) VALUES (?, 1, ?)
       ON CONFLICT(email) DO UPDATE SET
         failures = CASE WHEN ? THEN 1 ELSE failures + 1 END,
         window_start = CASE WHEN ? THEN ? ELSE window_start END`
    ).bind(email, now, fresh ? 1 : 0, fresh ? 1 : 0, now).run();
    throw new HttpError(401, "البريد أو كلمة المرور غير صحيحة.");
  }
  await env.DB.prepare("DELETE FROM login_attempts WHERE email = ?").bind(email).run();
  return withSession(env, teacher.id, json({ teacher: publicTeacher(teacher) }));
}

async function logout(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  const response = json({ ok: true });
  response.headers.append("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
  return response;
}

async function withSession(env, teacherId, response) {
  const token = randomHex(32);
  const expires = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  await env.DB.prepare("INSERT INTO sessions (token_hash, teacher_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256(token), teacherId, expires).run();
  response.headers.append(
    "Set-Cookie",
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`
  );
  return response;
}

async function currentTeacher(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const now = Math.floor(Date.now() / 1000);
  return env.DB.prepare(
    `SELECT t.id, t.email, t.name, t.school, t.trial_ends, t.paid_until FROM sessions s JOIN teachers t ON t.id = s.teacher_id
     WHERE s.token_hash = ? AND s.expires_at > ?`
  ).bind(await sha256(token), now).first();
}

function publicTeacher(t) {
  return { id: t.id, name: t.name, email: t.email, school: t.school || "", access: accessOf(t) };
}

// ---------- الاشتراك: فترة تجريبية ثم تفعيل يدوي بعد الدفع ----------

function trialDays(env) {
  return Number(env.TRIAL_DAYS || 14);
}

function accessOf(t) {
  const now = Math.floor(Date.now() / 1000);
  const paid = Number(t.paid_until || 0);
  const trial = Number(t.trial_ends || 0);
  if (paid > now) return { status: "paid", until: paid };
  if (trial > now) return { status: "trial", until: trial };
  return { status: "expired", until: Math.max(paid, trial) };
}

function requireActive(teacher) {
  if (accessOf(teacher).status !== "expired") return null;
  return json({ error: "انتهت الفترة التجريبية. فعّل اشتراكك لتتمكن من إنشاء الخطط وتعديلها.", expired: true }, 402);
}

async function admin(request, env, path, method) {
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!env.ADMIN_TOKEN || !token || !timingSafeEqual(await sha256(token), await sha256(env.ADMIN_TOKEN))) {
    throw new HttpError(401, "رمز الإدارة غير صحيح.");
  }
  if (path === "/api/admin/teachers" && method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT t.id, t.name, t.email, t.school, t.created_at, t.trial_ends, t.paid_until,
              (SELECT COUNT(*) FROM plans p WHERE p.teacher_id = t.id) AS plans
       FROM teachers t ORDER BY t.id DESC LIMIT 1000`
    ).all();
    return json({ teachers: results.map((t) => ({ ...t, access: accessOf(t) })) });
  }
  if (path === "/api/admin/activate" && method === "POST") {
    const body = await readJson(request);
    const id = Number(body.id);
    const days = Math.round(Number(body.days));
    if (!id || !(days > 0 && days <= 800)) throw new HttpError(400, "بيانات غير صحيحة.");
    const now = Math.floor(Date.now() / 1000);
    const result = await env.DB.prepare(
      "UPDATE teachers SET paid_until = MAX(paid_until, ?) + ? WHERE id = ?"
    ).bind(now, days * DAY, id).run();
    if (!result.meta.changes) throw new HttpError(404, "المعلم غير موجود.");
    return json({ ok: true });
  }
  if (path === "/api/admin/deactivate" && method === "POST") {
    const body = await readJson(request);
    await env.DB.prepare("UPDATE teachers SET paid_until = 0 WHERE id = ?").bind(Number(body.id)).run();
    return json({ ok: true });
  }
  throw new HttpError(404, "غير موجود.");
}

// ---------- خطط الدروس ----------

async function listPlans(env, teacher) {
  const { results } = await env.DB.prepare(
    "SELECT id, title, subject, grade, updated_at FROM plans WHERE teacher_id = ? ORDER BY updated_at DESC LIMIT 500"
  ).bind(teacher.id).all();
  return json({ plans: results });
}

async function getPlan(env, teacher, id) {
  const row = await env.DB.prepare("SELECT * FROM plans WHERE id = ? AND teacher_id = ?").bind(id, teacher.id).first();
  if (!row) throw new HttpError(404, "الخطة غير موجودة.");
  return json({ plan: { id: row.id, updated_at: row.updated_at, ...JSON.parse(row.data) } });
}

async function createPlan(request, env, teacher) {
  const plan = sanitizePlan(await readJson(request));
  const result = await env.DB.prepare(
    "INSERT INTO plans (teacher_id, title, subject, grade, data) VALUES (?, ?, ?, ?, ?)"
  ).bind(teacher.id, plan.lesson, plan.subject, plan.grade, JSON.stringify(plan)).run();
  return json({ id: result.meta.last_row_id }, 201);
}

async function updatePlan(request, env, teacher, id) {
  const plan = sanitizePlan(await readJson(request));
  const result = await env.DB.prepare(
    `UPDATE plans SET title = ?, subject = ?, grade = ?, data = ?, updated_at = datetime('now')
     WHERE id = ? AND teacher_id = ?`
  ).bind(plan.lesson, plan.subject, plan.grade, JSON.stringify(plan), id, teacher.id).run();
  if (!result.meta.changes) throw new HttpError(404, "الخطة غير موجودة.");
  return json({ id });
}

async function deletePlan(env, teacher, id) {
  await env.DB.prepare("DELETE FROM plans WHERE id = ? AND teacher_id = ?").bind(id, teacher.id).run();
  return json({ ok: true });
}

// حقول نموذج تخطيط الدرس (مبني على النموذج المعتمد في وزارة التربية والتعليم الأردنية)
const TEXT_FIELDS = {
  subject: 80, grade: 60, section: 40, unit: 200, lesson: 200, pages: 40, periods: 10,
  dateFrom: 20, dateTo: 20, priorLearning: 1500, horizontalIntegration: 600, verticalIntegration: 600,
  homework: 1000, differentiation: 1500,
};
const LIST_FIELDS = { outcomes: 12, materials: 15, strategies: 10 };

function sanitizePlan(input) {
  if (!input || typeof input !== "object") throw new HttpError(400, "بيانات الخطة غير صحيحة.");
  const plan = {};
  for (const [key, max] of Object.entries(TEXT_FIELDS)) plan[key] = clean(input[key], max, true);
  for (const [key, max] of Object.entries(LIST_FIELDS)) {
    plan[key] = (Array.isArray(input[key]) ? input[key] : []).slice(0, max).map((v) => clean(v, 500, true)).filter(Boolean);
  }
  const assessment = input.assessment || {};
  plan.assessment = { strategy: clean(assessment.strategy, 300, true), tool: clean(assessment.tool, 300, true) };
  plan.procedures = (Array.isArray(input.procedures) ? input.procedures : []).slice(0, 30).map((p) => ({
    phase: clean(p && p.phase, 40, true),
    step: clean(p && p.step, 1500, true),
    time: clean(p && p.time, 20, true),
  })).filter((p) => p.step);
  const reflection = input.reflection || {};
  plan.reflection = {
    satisfied: clean(reflection.satisfied, 800, true),
    challenges: clean(reflection.challenges, 800, true),
    improvements: clean(reflection.improvements, 800, true),
  };
  plan.followup = (Array.isArray(input.followup) ? input.followup : []).slice(0, 12).map((f) => ({
    date: clean(f && f.date, 30, true),
    section: clean(f && f.section, 30, true),
    period: clean(f && f.period, 20, true),
    achieved: clean(f && f.achieved, 300, true),
    homework: clean(f && f.homework, 300, true),
  })).filter((f) => f.date || f.section || f.achieved || f.homework);
  if (JSON.stringify(plan).length > MAX_PLAN_BYTES) throw new HttpError(413, "الخطة طويلة جدا.");
  return plan;
}

// ---------- المساعد الذكي ----------

const PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "priorLearning", "horizontalIntegration", "verticalIntegration", "outcomes", "materials",
    "strategies", "assessment", "procedures", "differentiation", "homework",
  ],
  properties: {
    priorLearning: { type: "string" },
    horizontalIntegration: { type: "string" },
    verticalIntegration: { type: "string" },
    outcomes: { type: "array", items: { type: "string" } },
    materials: { type: "array", items: { type: "string" } },
    strategies: { type: "array", items: { type: "string" } },
    assessment: {
      type: "object",
      additionalProperties: false,
      required: ["strategy", "tool"],
      properties: { strategy: { type: "string" }, tool: { type: "string" } },
    },
    procedures: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["phase", "step", "time"],
        properties: { phase: { type: "string" }, step: { type: "string" }, time: { type: "string" } },
      },
    },
    differentiation: { type: "string" },
    homework: { type: "string" },
  },
};

const SYSTEM_PROMPT = `أنت مشرف تربوي خبير يساعد معلمي المدارس العربية (وخاصة الأردنية) في تحضير الدروس.
اكتب مسودة خطة درس بالعربية الفصحى وفق نموذج تخطيط الدرس المعتمد في وزارة التربية والتعليم الأردنية:
- النتاجات الخاصة: من 3 إلى 5 نتاجات سلوكية قابلة للقياس، تبدأ كل منها بفعل إجرائي (يعدد، يوضح، يحل، يقارن، يستنتج...) ومرتبطة مباشرة بالدرس.
- المواد والأدوات ومصادر التعلم: الكتاب المدرسي وما يناسب الدرس فعلا.
- استراتيجيات التدريس من المسميات المعتمدة: التدريس المباشر (أسئلة وأجوبة، العرض التوضيحي، المحاضرة)، حل المشكلات والاستقصاء، التعلم في مجموعات، التعلم من خلال النشاط، التفكير الناقد.
- استراتيجيات التقويم وأدواته من المسميات المعتمدة: التقويم المعتمد على الأداء، الورقة والقلم، الملاحظة، التواصل، مراجعة الذات؛ والأدوات: قائمة الرصد (الشطب)، سلم التقدير، سلم التقدير اللفظي، سجل وصف سير التعلم، السجل القصصي.
- الإجراءات مرتبة حسب المراحل: "التهيئة"، ثم "العرض" (عدة خطوات)، ثم "التقويم"، ثم "الغلق". كل خطوة جملة أو جملتان واضحتان تصف ما يفعله المعلم والطلبة، والزمن بالدقائق (مثل "5 د"). مجموع الأزمنة يساوي 45 دقيقة لكل حصة.
- مراعاة الفروق الفردية: نشاط علاجي ونشاط إثرائي.
- التكامل الأفقي (مع مباحث أخرى في الصف نفسه) والرأسي (مع دروس سابقة أو لاحقة في المبحث نفسه) بإيجاز.
اكتب محتوى دقيقا علميا ومناسبا لعمر الطلبة، دون حشو. إذا لم تعرف محتوى الكتاب المدرسي بدقة فاعتمد على المعرفة العامة بالموضوع ولا تخترع أرقام صفحات.`;

async function generatePlan(request, env, teacher) {
  if (!env.ANTHROPIC_API_KEY) throw new HttpError(503, "المساعد الذكي غير مفعّل بعد.");
  const body = await readJson(request);
  const subject = clean(body.subject, 80);
  const grade = clean(body.grade, 60);
  const lesson = clean(body.lesson, 200);
  const unit = clean(body.unit, 200);
  const periods = clean(body.periods, 10) || "1";
  const notes = clean(body.notes, 800);
  const lessonText = clean(body.lessonText, 20000, true);
  const attachments = readAttachments(body.files);
  const country = clean(body.country, 40) || "الأردن";
  if (!subject || !grade || !lesson) throw new HttpError(400, "اكتب المبحث والصف وعنوان الدرس أولا.");

  const day = new Date().toISOString().slice(0, 10);
  const limit = Number(env.AI_DAILY_LIMIT || 15);
  const usage = await env.DB.prepare(
    `INSERT INTO ai_usage (teacher_id, day, count) VALUES (?, ?, 1)
     ON CONFLICT(teacher_id, day) DO UPDATE SET count = count + 1 RETURNING count`
  ).bind(teacher.id, day).first();
  if (usage.count > limit) throw new HttpError(429, `وصلت إلى الحد اليومي (${limit}) لاقتراحات المساعد. جرّب غدا.`);

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL || undefined });
  const userText = [
    `الدولة/المنهاج: ${country}`,
    `المبحث: ${subject}`,
    `الصف: ${grade}`,
    unit && `الوحدة: ${unit}`,
    `عنوان الدرس: ${lesson}`,
    `عدد الحصص: ${periods}`,
    notes && `ملاحظات المعلم: ${notes}`,
    attachments.length && "مرفق صفحات الدرس من الكتاب المدرسي: اعتمد على محتواها في النتاجات والأمثلة والأنشطة، واذكر أرقام الصفحات إن ظهرت.",
    lessonText && `نص الدرس كما كتبه المعلم:\n"""\n${lessonText}\n"""`,
  ].filter(Boolean).join("\n");
  const content = [...attachments, { type: "text", text: userText }];

  let response;
  try {
    response = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: PLAN_SCHEMA } },
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content }],
    });
  } catch (error) {
    await refundUsage(env, teacher.id, day);
    if (error instanceof Anthropic.RateLimitError) throw new HttpError(503, "المساعد مشغول الآن، حاول بعد دقيقة.");
    if (error instanceof Anthropic.AuthenticationError) {
      console.error("Anthropic key rejected");
      throw new HttpError(503, "المساعد الذكي غير متاح حاليا.");
    }
    if (error instanceof Anthropic.APIError) {
      console.error("Anthropic API error", error.status, error.message);
      throw new HttpError(502, "تعذر الوصول إلى المساعد الذكي، حاول مرة أخرى.");
    }
    throw error;
  }

  if (response.stop_reason === "refusal") {
    await refundUsage(env, teacher.id, day);
    throw new HttpError(422, "لم يتمكن المساعد من اقتراح خطة لهذا الطلب.");
  }
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  let draft;
  try {
    draft = JSON.parse(text);
  } catch {
    await refundUsage(env, teacher.id, day);
    throw new HttpError(502, "لم تكتمل إجابة المساعد، حاول مرة أخرى.");
  }
  return json({ draft: sanitizePlan({ ...draft, subject, grade, lesson, unit, periods }), remaining: Math.max(0, limit - usage.count) });
}

// صور صفحات الكتاب أو ملف PDF يرفعها المعلم (base64)
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const MAX_ATTACH_BASE64 = 14 * 1024 * 1024;

function readAttachments(files) {
  if (!Array.isArray(files) || !files.length) return [];
  if (files.length > 4) throw new HttpError(400, "يمكن رفع 4 ملفات على الأكثر.");
  let total = 0;
  return files.map((f) => {
    const type = String(f && f.type || "");
    const data = String(f && f.data || "");
    if (!/^[A-Za-z0-9+/=]+$/.test(data)) throw new HttpError(400, "ملف غير صالح.");
    total += data.length;
    if (total > MAX_ATTACH_BASE64) throw new HttpError(413, "حجم الملفات كبير. ارفع صفحات أقل أو ملف PDF أصغر.");
    if (type === "application/pdf") {
      return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
    }
    if (IMAGE_TYPES.has(type)) return { type: "image", source: { type: "base64", media_type: type, data } };
    throw new HttpError(400, "نوع الملف غير مدعوم. ارفع صورا أو ملف PDF.");
  });
}

async function refundUsage(env, teacherId, day) {
  await env.DB.prepare("UPDATE ai_usage SET count = MAX(0, count - 1) WHERE teacher_id = ? AND day = ?")
    .bind(teacherId, day).run();
}

// ---------- أدوات مساعدة ----------

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, "بيانات غير صحيحة.");
  }
}

function clean(value, max, multiline = false) {
  if (value === undefined || value === null) return "";
  let s = String(value);
  s = multiline ? s.replace(/\r\n/g, "\n") : s.replace(/\s+/g, " ");
  return s.trim().slice(0, max);
}

function normalizeEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  return /^[^\s@]{1,64}@[^\s@]{1,189}\.[^\s@]{2,}$/.test(email) ? email : "";
}

function readCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return "";
}

function randomHex(bytes) {
  const arr = crypto.getRandomValues(new Uint8Array(bytes));
  return [...arr].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256(text) {
  return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS }, key, 256
  );
  return toHex(bits);
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
