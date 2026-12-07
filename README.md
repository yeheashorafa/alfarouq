# عمارة الفاروق — اللوحة المالية

مشروعان منفصلان:
- **backend/** — Node.js + Express + SQLite (المدمجة في Node 22، بدون مكتبات native)
- **frontend/** — Next.js + TypeScript. يحوّل طلبات `/api/*` تلقائيًا إلى الباك إند، فلا مشاكل CORS ولا كوكيز.

## النشر على Hostinger (تطبيقان Node.js)

### التطبيق الأول: الباك إند (انشره أولًا)
- الدليل الجذر: `alfarouq/backend`
- إعداد الإطار: Express.js (أو Other)، Node 22.x، أمر التشغيل `npm start` (الملف الرئيسي `src/server.js`)
- النطاق: نطاق فرعي مثل `alfarouq-api.dnine9.com`
- متغيرات البيئة: `JWT_SECRET`, `COOKIE_SECURE=true`, `DATA_DIR`, `ADMIN_USERNAME`, `ADMIN_NAME`, `ADMIN_PASSWORD` (انظر `backend/.env.example`)
- بعد النشر افتح رابط الباك إند، يجب أن تظهر عبارة `alfarouq-api OK`.

### التطبيق الثاني: الواجهة
- الدليل الجذر: `alfarouq/frontend`
- إعداد الإطار: Next.js، Node 22.x، أمر البناء `npm run build`، دليل الإخراج `.next`
- النطاق: `alfarouq.dnine9.com`
- متغير البيئة: `API_URL` = رابط الباك إند كاملًا (مثل `https://alfarouq-api.dnine9.com`) بدون `/` في النهاية.
  لازم يكون موجودًا قبل النشر لأنه يُقرأ أثناء البناء.

### بعد النشر
1. افتح `https://alfarouq.dnine9.com/admin` وسجّل الدخول بالحساب الذي وضعته في المتغيرات.
2. احذف `ADMIN_PASSWORD` من متغيرات الباك إند وأعد تشغيله.
3. من **الإعدادات**: اكتب اسمك كمسؤول مالي والرصيد الافتتاحي، وانسخ رابط الأعضاء وثبّته في المجموعة.
4. حمّل نسخة احتياطية من الإعدادات بين وقت وآخر.
