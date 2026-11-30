# migration — دلتا المواصفة: ترحيل البوابة الواحدة إلى الاتصال الأول

الأساس: `getGowaConfig`/`setGowaConfig` (`server/db/config-repo.ts:36–64`)؛ مفاتيح `settings`: `gowa_url`/`gowa_username`/`gowa_password`؛ بديل بيئي `GOWA_URL`/`GOWA_USERNAME`/`GOWA_PASSWORD` (`.env.example`)؛ الإقلاع الأولي `server/db/bootstrap-repo.ts:24–25` و`src/pages/setup.tsx:49–57`؛ الجداول الجهازية الـ 21 (`server/db/schema.ts` — الجرد الكامل بفئاته أ/ب/ج في `specs/binding.md`).

## ADDED

### Requirement: ترحيل معاملة واحدة قابل لإعادة التشغيل

- SHALL تُنفَّذ خطوة ترحيل واحدة `migrateSingleGatewayToFirstConnection()` (في `server/db/migrate-multi-gateway.ts` جديد، تُستدعى من بدء التشغيل قبل فتح الـ WS bridge) تقوم بالآتي **داخل معاملة SQLite واحدة**، وتكون idempotent (إعادة تشغيلها بعد نجاحها = لا شيء):
  1. تقرأ الإعداد الحالي عبر `getGowaConfig()` (DB أولاً ثم بيئة)؛ إن لم يوجد URL، لا تنشئ اتصالاً وتتوقف صامتة (تثبيت جديد — يُنشأ الاتصال من `setup.tsx`).
  2. تنشئ اتصالاً واحداً: `name` = hostname من URL (أو `'الخادم الرئيسي'` إن تعذر الاشتقاق)، و`url`/`username`/`password` كما هي (كلمة السر تُعاد تشفيرها بـ `encryptSettingSecret` إن كانت نصية — نفس ترقية `config-repo.ts:47–50`)، و`webhook_secret_enc` من `GOWA_WEBHOOK_SECRET` إن وُجد (مشفراً)، و`enabled=1`، و`status='unknown'`.
  3. تضيف عمود `connection_id` لكل جدول جهازي من الـ 21 (انظر `specs/binding.md`) وتملؤه بمعرّف الاتصال الجديد في **كل** صف موجود؛ تعيد كتابة مفاتيح `account_aliases` بصيغة `connectionId::deviceId`. **آلية التغيير (الترحيل وحده يغيّر قاعدة حية — `schema.ts` لا يفعل):** جداول الفئة أ والفئة ج تُعاد بناؤها (`CREATE TABLE new … → INSERT SELECT → DROP old → RENAME → إعادة إنشاء الفهارس`، مع `PRAGMA foreign_keys=OFF` أثناء إعادة البناء حيث توجد FKs ثم `ON` + `foreign_key_check`)؛ جداول الفئة ب بـ `ALTER TABLE ADD COLUMN` + تعبئة فورية (مفتاحها لا يتغير، ويبقى `DEFAULT ''` في تعريفها — انظر `specs/binding.md`). لا يوجد `PRAGMA user_version` في الكود أصلاً (تحقّق `grep` 2026-11-30) فلا ترقيم مخطط به؛ مفتاح `multi_gateway_migrated_v1` هو آلية عدم التكرار الوحيدة.
  4. تتحقق: عدّ الصفوف في كل جدول قبل/بعد متطابق؛ لا صف بـ `connection_id` فارغ؛ مخطط ما بعد الترحيل يطابق `schema.ts` (`PRAGMA table_info` + `PRAGMA index_list` للـ 21 جدولاً)؛ ثم تحذف مفاتيح `gowa_url`/`gowa_username`/`gowa_password` من `settings` **فقط بعد نجاح التحقق**.
  5. تسجّل نسخة احتياطية: تنسخ ملف DB إلى `<db>.pre-multi-gateway-<timestamp>.bak` قبل المعاملة (نفس مجلد DB، وضع `0600`)، وتسجّل مسارها في السجل.
- SHALL تُسجَّل نتيجة الترحيل في جدول `settings` بمفتاح `multi_gateway_migrated_v1` = `{"connection_id": "<uuid>", "migrated_at": "<ISO>", "rows": {<table>: <count>, …}}`؛ SHALL تتخطى إعادة التشغيل إن وُجد المفتاح وصار جدول `gowa_connections` غير فارغ.

#### Scenario: ترحيل قاعدة حية

- Given نسخة من `gowa-lite.db` الحية (إعدادات + 15 جهازاً + محادثات وتعيينات)
- When يُشغَّل الترحيل
- Then اتصال واحد بنفس URL وبيانات الدخول، وكل صف يحمل `connection_id` الجديد، وعدّ الصفوف قبل/بعد متطابق في كل جدول، ومفاتيح `gowa_*` محذوفة، وملف `.bak` موجود

#### Scenario: إعادة تشغيل الترحيل

- Given ترحيل ناجح سابق
- When يُشغَّل الترحيل مرة ثانية
- Then لا اتصال ثانٍ، ولا صفوف معدَّلة، والسجل يقول «already migrated»

### Requirement: ترحيل فاشل = لا شيء يتغير

- SHALL تفشل المعاملة كاملةً (rollback) عند أي خطأ في أي خطوة، وتبقى مفاتيح `gowa_*` والجداول القديمة سليمة؛ SHALL يسجّل الفشل بالخطأ الكامل ويمنع بدء الـ WS bridge حتى يُحسم (بدء التشغيل يفشل بصوت عالٍ لا بصمت).
- SHALL يتحقق الترحيل بعد نجاحه بأن `probeGowa` على الاتصال الجديد ينجح (أو يُسجَّل تحذيراً واضحاً `status='unreachable'` إن كان السيرفر واقعاً لحظتها — الترحيل لا يفشل بسبب شبكة لحظية).

## MODIFIED

### Requirement: `setup.tsx` والإقلاع الأولي ينشئان اتصالاً لا إعدادات مفردة

- SHALL يُحدَّث `src/pages/setup.tsx` و`server/db/bootstrap-repo.ts` لإنشاء اتصال عبر مستودع السجل (اسم افتراضي = hostname) بدل `setGowaConfig`؛ SHALL تبقى حقول الصفحة كما هي (URL + مستخدم + كلمة سر + اختبار) مع إضافة حقل اسم اختياري (افتراضي hostname).
- SHALL يُحدَّث بدء التشغيل (`server.ts`) ليستدعي الترحيل قبل إنشاء `GowaWsBridge`؛ SHALL تُسجَّل حالة الترحيل في السجل عند كل بدء (`migrated` / `fresh-install` / `skipped-no-config`).

### Requirement: البيئة كقيم إقلاع فقط

- SHALL تبقى `GOWA_URL`/`GOWA_USERNAME`/`GOWA_PASSWORD`/`GOWA_WEBHOOK_SECRET` في `.env.example` كقيم إقلاع أولي للتثبيت الجديد فقط (عندما يكون جدول الاتصالات فارغاً)؛ SHALL يُحدَّث تعليق `.env.example` ليقول ذلك صراحةً؛ SHALL لا يقرأها أي كود تشغيلي بعد وجود اتصال واحد على الأقل.

## REMOVED

### Requirement: إزالة توافق البوابة الواحدة بعد الترحيل

- SHALL تُوسم `getGowaConfig`/`setGowaConfig` و`GET/PUT /api/settings/gowa` و`POST /api/settings/gowa/test` بـ `@deprecated` فور نجاح الترحيل؛ SHALL يُزال مسار `/api/settings/gowa` القديم في تنظيف لاحق مسجل (لا في هذه الميزة) بعد تأكيد عدم وجود مستدعين.
- SHALL لا يُحذف ملف `<db>.key` الحالي ولا يُستبدل — يبقى مفتاح تشفير كل أسرار الاتصالات (قرار افتراضي 11).
