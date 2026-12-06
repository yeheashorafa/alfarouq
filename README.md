# عمارة الفاروق — اللوحة المالية

- **backend/** — Node.js + Express + SQLite (better-sqlite3)
- **frontend/** — Next.js + TypeScript
- قاعدة البيانات ملف واحد (`backend/data/alfarouq.db`) يُنشأ تلقائيًا. لا تحتاج تثبيت أي برنامج قواعد بيانات.

## التشغيل على السيرفر (Ubuntu VPS على Hostinger)

### 1) المتطلبات (مرة واحدة)
```bash
node -v        # يجب أن يكون 20 أو أحدث
sudo npm i -g pm2
sudo apt install -y build-essential python3 nginx certbot python3-certbot-nginx
```

### 2) رفع المشروع
ارفع المجلد إلى `/var/www/alfarouq` (عبر SFTP أو git).

### 3) الباك إند
```bash
cd /var/www/alfarouq/backend
npm install
cp .env.example .env
nano .env        # ضع JWT_SECRET (نص عشوائي طويل)
node scripts/create-admin.js yehea "اسمك" "كلمة_مرور_قوية"
```

### 4) الواجهة
```bash
cd /var/www/alfarouq/frontend
npm install
npm run build
```

### 5) التشغيل الدائم
```bash
cd /var/www/alfarouq
pm2 start ecosystem.config.js
pm2 save && pm2 startup      # نفّذ الأمر الذي يطلبه ليعمل بعد إعادة تشغيل السيرفر
```

### 6) النطاق الفرعي + HTTPS (لا يمس موقعك الحالي)
1. من لوحة النطاق أضف سجل **A** لنطاق فرعي (مثل `building`) يشير إلى IP السيرفر.
2. انسخ `nginx.conf.example` إلى `/etc/nginx/sites-available/alfarouq` وعدّل النطاق، ثم:
```bash
sudo ln -s /etc/nginx/sites-available/alfarouq /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d building.example.com
```
3. بعد تفعيل HTTPS تأكد أن `COOKIE_SECURE=true` ثم `pm2 restart alfarouq-api`.

### 7) النسخ الاحتياطي اليومي
```bash
crontab -e
0 3 * * * cd /var/www/alfarouq/backend && node scripts/backup.js
```
تُحفظ آخر 14 نسخة في `backend/data/backups/`. حمّل نسخة بين وقت وآخر إلى جهازك.

## بعد التشغيل
1. افتح `https://النطاق/admin` وسجّل الدخول.
2. من **الإعدادات**: أدخل اسمك كمسؤول مالي والرصيد الافتتاحي، وانسخ رابط الأعضاء وثبّته في المجموعة.
3. من **المستخدمون** أضف أي مستخدم آخر (محرر أو مدير).

## التحديث لاحقًا
```bash
cd /var/www/alfarouq/frontend && npm run build && pm2 restart all
```
