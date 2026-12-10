# بوابة ذاكرلي للمدارس (schools.zakerlee.com)

بوابة للمعلمين لتحضير خطط الدروس وفق نموذج تخطيط الدرس المعتمد في المدارس الأردنية:
بيانات الدرس، التعلم القبلي، التكامل الأفقي والرأسي، النتاجات الخاصة، المواد والأدوات،
استراتيجيات التدريس، التقويم (الاستراتيجية والأداة)، التنفيذ (الإجراءات والزمن)،
مراعاة الفروق الفردية، الواجب، التأمل الذاتي، وجدول متابعة التنفيذ. تُطبع الخطة على A4 بالعرض.

- دخول المعلم ببريد وكلمة مرور خاصة بالبوابة (لا يحتاج حساب ChatGPT).
- الخطط محفوظة في قاعدة Cloudflare D1، ولكل معلم خططه فقط.
- مساعد ذكي اختياري (Claude) يقترح مسودة كاملة للخطة. لا يظهر إلا بعد إضافة المفتاح، وله حد يومي لكل معلم (`AI_DAILY_LIMIT`).

## التشغيل على Cloudflare (مرة واحدة)

```bash
cd schools-portal
npm install
npx wrangler login
npx wrangler d1 create zakerlee-schools      # انسخ database_id إلى wrangler.jsonc
npm run db:init                              # إنشاء الجداول
npx wrangler secret put ANTHROPIC_API_KEY    # اختياري: لتفعيل المساعد الذكي
npm run deploy
```

بعدها فعّل سطر `routes` في `wrangler.jsonc` ليعمل العنوان `schools.zakerlee.com` (النطاق zakerlee.com على Cloudflare نفسه)، ثم `npm run deploy` مرة أخرى.

## التجربة محليا

```bash
npm run db:init:local
echo "ANTHROPIC_API_KEY=..." > .dev.vars   # اختياري
npm run dev                                # http://localhost:8787
```

## النشر من لوحة Cloudflare (بدون wrangler)

`dist/worker-single.js` ملف واحد فيه الخادم والواجهة معا، يُلصق في محرر Worker على لوحة Cloudflare.
أعد بناءه بعد أي تعديل: `node scripts/build-single.mjs --no-ai` (أو بدون `--no-ai` لتضمين المساعد الذكي).
يحتاج ربط قاعدة D1 باسم `DB` من إعدادات الـ Worker.
