# APK Hub

منصة ويب متجاوبة (عربي RTL + English LTR) للبحث عن تطبيقات وألعاب أندرويد **المجانية فقط** عبر لصق رابط Google Play أو اسم الحزمة، مع فحص البيانات العامة، حساب بصمة `SHA256`، التخزين المؤقت 24 ساعة، تجميع حزم Split APK / XAPK وملفات OBB، وتكامل Aurora Store و12 مصدراً بديلاً.


رابط الموقع:

https://apkhub-api-fdvw.onrender.com/
---

## المزايا الرئيسية

- **استخراج تلقائي لمعرّف الحزمة**: لصق أي رابط `https://play.google.com/store/apps/details?id=...` أو اسم الحزمة مباشرة مع تحقق صارم ضد الحَقن.
- **التطبيقات المجانية فقط**: يتحقق الخادم من مجانية التطبيق ويرفض أي تطبيق مدفوع دون أي تجاوز للدفع.
- **نظام مزودين قابل للتوسعة (Fallback Chain)** في `/server/providers/`:
  1. `apkeep` (Google Play · APKPure · F-Droid · Huawei AppGallery)
  2. `gplayapi` (بروتوكول Aurora Store بحساب مجهول)
  3. `gplaycli` (Python CLI احتياطي)
  4. `aurora-dispenser` (خادم Aurora Dispenser + مستودع F-Droid الرسمي)
- **دعم Split APK / XAPK / OBB**: تجميع تلقائي للحزم المقسّمة وملفات OBB في ملف `.xapk` واحد مع `manifest.json`.
- **تخزين مؤقت 24 ساعة + SHA256**: تنظيف تلقائي للملفات المنتهية وحساب بصمة `SHA256` لكل ملف.
- **12 مصدراً بديلاً** في ملف إعدادات قابل للتعديل (`/shared/alternativeSources.ts`) تفتح في تبويب جديد دون كشط.
- **تكامل Aurora Store**: روابط `market://` و `intent://` للأندرويد + صفحة مساعدة تشرح أن Aurora تطبيق أندرويد وليس إضافة متصفح.
- **لوحة تحكم للأدمن**: تفعيل/تعطيل المصادر، قائمة الحظر، سجل الأخطاء، إعدادات Proxy حسب الدولة، إدارة الكاش، وبلاغات DMCA.
- **الحماية**: Rate limiting لكل IP، دعم Cloudflare Turnstile Captcha، صفحات الشروط وDMCA وزر إبلاغ.

---

## التشغيل المحلي (Local Development)

```bash
cp .env.example .env
npm install
npm run dev
```

يفتح التطبيق على: `http://localhost:3000`

> ملاحظة: إذا لم تضع `ADMIN_PASSWORD` في ملف `.env`، ستظهر لك شاشة إعداد كلمة مرور الأدمن لأول مرة عند فتح لوحة التحكم.

---

## النشر عبر Docker (Render / Railway / VPS)

يتضمن المشروع `Dockerfile` جاهز يثبّت Node.js 22 و `apkeep` و `gplaycli` تلقائياً:

```bash
docker build -t apk-hub .
docker run -d -p 3000:3000 --env-file .env --name apk-hub apk-hub
```

### 1. النشر على Render
1. ارفع المشروع إلى مستودع GitHub.
2. أنشئ **Web Service** جديد على Render واختر **Docker** كبيئة تشغيل.
3. أضف متغيرات البيئة من `.env.example` (خاصة `ADMIN_PASSWORD` واختيارياً `TURNSTILE_SECRET_KEY` / `VITE_TURNSTILE_SITE_KEY` و `PROXY_*`).
4. تأكد من أن `PORT=3000` أو اتركه لـ Render وسيتم الربط تلقائياً.

### 2. النشر على Railway
1. أنشئ مشروعاً جديداً على Railway من مستودع GitHub.
2. سيتعرف Railway تلقائياً على ملف `Dockerfile`.
3. أضف متغيرات البيئة في تبويب **Variables** (`ADMIN_PASSWORD`, `CACHE_TTL_HOURS=24`, إلخ).
4. أضف Volume اختيارياً للمسار `/app/server/data` للاحتفاظ بإعدادات الأدمن وقائمة الحظر بعد إعادة التشغيل.

### 3. النشر على VPS (Ubuntu / Debian)
```bash
git clone <your-repo-url> apk-hub && cd apk-hub
cp .env.example .env
nano .env   # ضع ADMIN_PASSWORD وإعدادات Proxy / Turnstile
docker build -t apk-hub .
docker run -d --restart unless-stopped -p 3000:3000 \
  -v $(pwd)/server/data:/app/server/data \
  --env-file .env --name apk-hub apk-hub
```
استخدم Nginx أو Caddy كـ Reverse Proxy أمام المنفذ `3000` مع شهادة HTTPS (Let's Encrypt).

---

## متغيرات البيئة (`.env`)

| المتغير | الوصف |
| --- | --- |
| `PORT` | منفذ التشغيل (الافتراضي `3000`) |
| `ADMIN_PASSWORD` | كلمة مرور لوحة الأدمن |
| `TURNSTILE_SECRET_KEY` | مفتاح التحقق السري لـ Cloudflare Turnstile |
| `VITE_TURNSTILE_SITE_KEY` | مفتاح الموقع العام لـ Cloudflare Turnstile |
| `CACHE_TTL_HOURS` | مدة الاحتفاظ بالكاش بالساعات (الافتراضي `24`) |
| `PROXY_DEFAULT` / `PROXY_US` / `PROXY_SA` ... | عناوين HTTP/HTTPS Proxy حسب الدولة لتجاوز القيود الجغرافية للتطبيقات المجانية |
| `AURORA_DISPENSER_URL` | رابط خادم Aurora Dispenser للجلسات المجهولة |
