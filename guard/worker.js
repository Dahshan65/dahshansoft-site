/* Dahshan Soft – حارس صفحة الإدارة
   يتحقق من الرقم السري ويعطي مفتاح فتح الصفحة فقط عند صحته.
   5 محاولات خاطئة من نفس الجهاز = قفل ساعة، و20 خطأ في اليوم من الجميع = قفل يوم كامل.
   الربط المطلوب: KV namespace باسم المتغير  KV  →  ds-admin-guard
   الأسرار (Settings → Variables and Secrets): ADMIN_PIN و PAGE_KEY — لا تكتبها هنا لأن المستودع عام */
const ORIGINS = ['https://dahshansoft.com', 'https://www.dahshansoft.com'];
const IP_MAX = 5, IP_LOCK = 3600e3, DAY_MAX = 20, DAY = 864e5;

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const okOrigin = ORIGINS.includes(origin);
    const cors = { 'Access-Control-Allow-Origin': okOrigin ? origin : ORIGINS[0], 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' };
    const j = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST' || !okOrigin) return j({ error: 'forbidden' }, 403);
    if (!env.KV || !env.ADMIN_PIN || !env.PAGE_KEY) return j({ error: 'not_configured' }, 500);
    const PIN = String(env.ADMIN_PIN);

    const now = Date.now();
    const ip = req.headers.get('CF-Connecting-IP') || 'x';
    const g = JSON.parse(await env.KV.get('global') || '{}');
    if (g.until > now) return j({ error: 'locked', wait: Math.ceil((g.until - now) / 60000) }, 429);
    const r = JSON.parse(await env.KV.get('ip:' + ip) || '{}');
    if (r.until > now) return j({ error: 'locked', wait: Math.ceil((r.until - now) / 60000) }, 429);

    let body; try { body = await req.json(); } catch (e) { return j({ error: 'bad' }, 400); }
    const pin = String(body.pin || '');
    let diff = pin.length ^ PIN.length;
    for (let i = 0; i < PIN.length; i++) diff |= (pin.charCodeAt(i) || 0) ^ PIN.charCodeAt(i);
    if (diff === 0) {
      await env.KV.delete('ip:' + ip);
      return j({ key: env.PAGE_KEY });
    }

    r.n = (r.n || 0) + 1;
    if (r.n >= IP_MAX) { r.until = now + IP_LOCK; r.n = 0; }
    await env.KV.put('ip:' + ip, JSON.stringify(r), { expirationTtl: 86400 });
    if (!g.t || now - g.t >= DAY) { g.t = now; g.n = 0; }
    g.n = (g.n || 0) + 1;
    if (g.n >= DAY_MAX) { g.until = now + DAY; g.n = 0; g.t = now; }
    await env.KV.put('global', JSON.stringify(g));
    return j({ error: 'wrong', left: r.until > now ? 0 : IP_MAX - r.n }, 401);
  }
};
