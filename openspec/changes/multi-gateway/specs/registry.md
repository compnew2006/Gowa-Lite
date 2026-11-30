# registry — دلتا المواصفة: سجل الاتصالات

الأساس: `server/db/config-repo.ts:36–64` (`getGowaConfig`/`setGowaConfig` على مفاتيح `settings` الثلاثة) و`server/db/crypto.ts:50–73` (`encryptSettingSecret`/`decryptSettingSecret`، AES-256-GCM `enc:v1:`) و`server/db/schema.ts:31–35` (جدول `settings` KV). الأساس يبقى للترحيل فقط؛ لا يُبنى عليه اتصال جديد.

## ADDED

### Requirement: جدول `gowa_connections`

- SHALL يُنشأ جدول `gowa_connections` في `server/db/schema.ts`:
  `id TEXT PRIMARY KEY` (UUID v4، مولّد خادمياً، لا يُعاد استخدامه أبداً بعد حذف الاتصال)،
  `name TEXT NOT NULL` (مطلوب، فريد — عدم حساسية حالة الاسم)،
  `url TEXT NOT NULL`، `username TEXT NOT NULL DEFAULT ''`،
  `password_enc TEXT NOT NULL DEFAULT ''` (قيمة `encryptSettingSecret`، أو `''` بلا كلمة سر)،
  `webhook_secret_enc TEXT NOT NULL DEFAULT ''` (مشفر بالآلية نفسها، أو `''` = ويب هوك معطّل)،
  `enabled INTEGER NOT NULL DEFAULT 1`،
  `status TEXT NOT NULL DEFAULT 'unknown'` CHECK في `('unknown','connected','connecting','unreachable','auth_failed','disabled')`،
  `last_error TEXT NOT NULL DEFAULT ''`، `last_checked_at INTEGER NOT NULL DEFAULT 0`،
  `created_at TEXT NOT NULL`، `updated_at TEXT NOT NULL`.
- SHALL يُنشأ فهرس وحيد `UNIQUE(name COLLATE NOCASE)` عبر قيد الجدول، وفهرس `idx_gowa_connections_enabled` على `(enabled)`.

#### Scenario: إنشاء اتصالين بنفس الاسم

- Given اتصال باسم «الرياض» موجود
- When يُنشأ اتصال ثانٍ باسم «الرياض» (أي حالة أحرف)
- Then يُرفض بـ `400 CONNECTION_NAME_TAKEN` ولا يُدرج صف جديد

### Requirement: مستودع السجل `server/db/gateway-registry-repo.ts`

- SHALL يوفّر المستودع الجديد دوال: `listGowaConnections()` (كل الاتصالات مرتبة بالاسم، مع `has_password` و`has_webhook_secret` كأعلام منطقية فقط — **لا** قيم)، `getGowaConnection(id)`، `getConnectionByName(name)`، `createGowaConnection(input)`، `updateGowaConnection(id, patch)`، `setGowaConnectionEnabled(id, enabled)`، `setGowaConnectionStatus(id, status, error)`، `deleteGowaConnection(id)`.
- SHALL تُشفَّر كلمة السر وسر الويب هوك بـ `encryptSettingSecret` قبل الكتابة، وتُفكّان بـ `decryptSettingSecret` عند القراءة للاستخدام الخادمي فقط؛ SHALL لا تُرجع أي دالة في المستودع كلمة سر أو سر ويب هوك نصاً صريحاً إلى مسار HTTP.
- SHALL تُعاد كتابة كلمة سر نصية قديمة (بلا بادئة `enc:v1:`) مشفرة عند أول قراءة — نفس سلوك الترقية في `server/db/config-repo.ts:47–50`.

#### Scenario: كلمة السر لا تتسرب

- Given اتصال محفوظ بكلمة سر
- When يُستدعى `listGowaConnections()` أو أي مسار GET للاتصالات
- Then الرد يحمل `has_password: true` فقط، ولا يظهر نص كلمة السر في الرد أو في أي سجل خادم (`grep -r` على السجلات بعد اختبار حفظ/قراءة = صفر ظهور لقيمة الاختبار)

### Requirement: مسارات CRUD للاتصالات

- SHALL تُضاف مسارات في `server/routes/auth.ts` (أو وحدة مسارات جديدة `server/routes/gateway-connections.ts` تُسجَّل بجانبها — يختار المنفذ، بشرط بقاء بادئة `/api/settings/gateways`):
  `GET /api/settings/gateways` (`settings:read`)، `POST /api/settings/gateways` (`settings:write`)،
  `PATCH /api/settings/gateways/:id` (`settings:write`)، `DELETE /api/settings/gateways/:id` (`settings:write`)،
  `POST /api/settings/gateways/:id/test` (`settings:write`)، `POST /api/settings/gateways/:id/enable|disable` (`settings:write`).
- SHALL يتحقق POST/PATCH من URL بـ `validateGowaUrl` القائم (`server/gowa-client.ts:149`) قبل أي حفظ.
- SHALL يمنع POST حفظ اتصال جديد لم يجتز اختباراً ناجحاً لقيمه الحالية (انظر Requirement الاختبار أدناه)؛ SHALL يمنع PATCH يغيّر `url`/`username`/`password` دون اختبار ناجح جديد؛ SHALL يسمح بتغيير `name`/`enabled` وحدهما دون اختبار.
- SHALL يرفض DELETE اتصالٍ له أي جهاز معروف (حي أو cached — `listKnownDeviceIds` بعد النطاق بالاتصال) بـ `400 CONNECTION_HAS_DEVICES` يسمّي العدد؛ SHALL يسمح بحذف اتصال بلا أجهزة، ويحذف معه حالته فقط (لا صفوف أجهزة — لا توجد).
- SHALL تُسجَّل كل عملية كتابة على السجل في سجل الخادم بلا أسرار (id + name + العملية فقط).

#### Scenario: حذف اتصال له أجهزة

- Given اتصال B له جهازان معروفان
- When يُستدعى DELETE عليه
- Then `400` + `CONNECTION_HAS_DEVICES` + العدد 2، ويبقى الاتصال وجهازاه

### Requirement: اختبار الاتصال قبل الحفظ (لكل اتصال)

- SHALL يستدعي مسار الاختبار `probeGowa({url, username, password})` القائم (`server/gowa-client.ts:558`) بقيم الاتصال المرشح (لا المحفوظ)، ويعيد `{ok, devicesCount, info?, error?, code?}` كما اليوم (`server/routes/auth.ts:625–669` نمطاً).
- SHALL يحدّث الاختبار الناجح `status='connected'` و`last_checked_at`؛ SHALL يحدّث الفاشل `status` (`'unreachable'` أو `'auth_failed'` حسب `code`: `GOWA_UNAUTHORIZED` → `auth_failed`، غيره → `unreachable`) و`last_error` برسالة الخطأ.
- SHALL يرفض مسار الاختبار URL فارغاً أو غير صالح بـ `400 INVALID_GOWA_URL` قبل أي اتصال شبكي.

#### Scenario: اختبار ببيانات دخول خاطئة

- Given اتصال مرشح بكلمة سر خاطئة على سيرفر وهمي يرد 401
- When يُستدعى الاختبار
- Then `{ok: false, code: 'GOWA_UNAUTHORIZED'}` + `status='auth_failed'` محفوظاً، والحفظ اللاحق بنفس القيم مرفوض

## MODIFIED

### Requirement: `getGowaConfig`/`setGowaConfig` يصبحان توافقاً للترحيل فقط

- SHALL تبقى الدالتان في `server/db/config-repo.ts` بلا تغيير سلوك خلال الترحيل، ثم تُوسمان `@deprecated` بعد نجاح الترحيل (انظر `specs/migration/spec.md`)؛ SHALL لا يستدعيهما أي كود جديد بعد المرحلة 2 — الكود الجديد يستدعي مستودع السجل.
- SHALL يُحذف استخدام `process.env.GOWA_URL/GOWA_USERNAME/GOWA_PASSWORD` كبديل تشغيلي بعد الترحيل؛ يبقى كقيم إقلاع أولي فقط عندما لا يوجد أي اتصال في الجدول (انظر `specs/migration/spec.md`).

## REMOVED

### Requirement: لا حذف لمفاتيح `settings` القديمة قبل الترحيل

- SHALL لا تُحذف مفاتيح `gowa_url`/`gowa_username`/`gowa_password` من جدول `settings` إلا في خطوة الترحيل الموثقة (ترحيل + تحقق بعدّ الصفوف + نسخة احتياطية)، لا في هذه الدلتا وحدها.
