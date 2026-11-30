# registry — دلتا المواصفة: سجل الاتصالات

الأساس: `server/db/config-repo.ts:36–64` (`getGowaConfig`/`setGowaConfig` على مفاتيح `settings` الثلاثة) و`server/db/crypto.ts:47–81` (`encryptSettingSecret` ‏`:47` / `decryptSettingSecret` ‏`:58`، AES-256-GCM `enc:v1:`) و`server/db/schema.ts:31–35` (جدول `settings` KV). الأساس يبقى للترحيل فقط؛ لا يُبنى عليه اتصال جديد.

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
- SHALL يتحقق POST/PATCH من URL بـ `validateGowaUrl` القائم (`server/gowa-client.ts:144`) قبل أي حفظ.
- SHALL يرفض DELETE اتصالٍ له أي جهاز معروف بـ `400 CONNECTION_HAS_DEVICES` يسمّي العدد — و«معروف» هنا تعني **المخزّن محلياً** (`listKnownDeviceIds` بعد النطاق بالاتصال)، لا الحي عبر `/devices` فقط؛ والسبب: تعريفٌ حيٌّ وحده يسمح بحذف اتصال وأجهزته واقعة لحظياً (البوابة ساقطة) فيُيتَّم كل سجله المحلي دون أن يراه أحد. البديل المرفوض: «له أجهزة» = أجهزة حية من `/devices` فقط.
- SHALL يسمح بحذف اتصال بلا أجهزة معروفة، ويحذف معه صف السجل **ويطهّر كل صفوفه اليتيمة** (انظر Requirement تنظيف الحذف أدناه)؛ SHALL لا يُعاد استخدام `connection_id` محذوف أبداً (UUID مولّد خادمياً لمرة واحدة).
- SHALL تُسجَّل كل عملية كتابة على السجل في سجل الخادم بلا أسرار (id + name + العملية فقط).

### Requirement: تنظيف حذف الجهاز محلياً — ما يحذفه حذف الجهاز، وما يبقى يتيماً

- **الواقع اليوم (تحقّق 2026-11-30):** حذف الجهاز `DELETE /api/devices/:id` (`server/routes/devices.ts:216–228`) لا يحذف **أي** صف محلي: يستدعي الحذف على البوابة فقط، ثم `setAccountAlias(deviceId, '')` (يمسح مفتاح الاسم المستعار)، ثم `resetAndReconnect()`. لا يوجد حذف جهازي شامل في الكود (الحذوفات القائمة جزئية: صف محادثة واحدة في `server/db/chat-states-repo.ts:407–415`، وصفوف مستخدم واحد في `server/db/auth-repo.ts:666`).
- **ولهذا كان شرط `CONNECTION_HAS_DEVICES` غير قابل للتحقق أصلاً:** مصادر `listKnownDeviceIds()` (`server/db/config-repo.ts:92–110`) أربعة — مفاتيح `account_aliases` + ثلاث جداول UNION ‏(`user_device_access`، `chat_assignments`، `chat_sync_state`) — وحذف الجهاز اليوم يمسح أولها فقط، فتبقى الثلاثة شاهدةً على الجهاز إلى الأبد، ولا يصبح أي اتصال «بلا أجهزة» أبداً مهما حُذفت أجهزته من الواجهة.
- SHALL يُضاف تنظيف محلي لحذف الجهاز (دالة خادمية واحدة، تُستدعى من `DELETE /api/devices/:id` بعد نجاح الحذف على البوابة، داخل معاملة واحدة) يحذف — كحد أدنى — هذه الصفوف المحددة بالاتصال والجهاز:
  1. مفتاح الاسم المستعار `connectionId::deviceId` من `account_aliases` (السلوك القائم، يُبقى)؛
  2. `DELETE FROM user_device_access WHERE connection_id = ? AND device_id = ?` (يُسقط وصول الوكلاء للجهاز — إعادة إضافته تستلزم إعادة منحه)؛
  3. `DELETE FROM chat_assignments WHERE connection_id = ? AND device_id = ?` (تُسقط تعيينات محادثاته)؛
  4. `DELETE FROM chat_sync_state WHERE connection_id = ? AND device_id = ?` (إعادة إضافة الجهاز تعني مزامنة من الصفر).
- SHALL تُحفظ عند حذف الجهاز كل الصفوف الأخرى (الرسائل `cached_messages`، الملاحظات، التقييمات، أحداث دورة الحياة، التفضيلات، سجلات المكالمات…) — سجلّ محفوظ قد يُعاد ربطه إن أُضيف الجهاز نفسه على الاتصال نفسه لاحقاً؛ وهذا سلوك مقصود موثّق، لا تسرب: إعادة الإضافة تُحيي السجل، ولا تُنشئ جهازاً مكرراً.
- SHALL يحذف حذفُ الاتصال — بعد اجتياز `CONNECTION_HAS_DEVICES` — **كل** الصفوف اليتيمة المتبقية لذلك `connection_id` في الجداول الجهازية الـ 21 (`DELETE FROM <table> WHERE connection_id = ?` لكل جدول) ثم صف `gowa_connections` نفسه، داخل المعاملة نفسها؛ SHALL يُصحَّح بذلك سطر «يحذف معه حالته فقط (لا صفوف أجهزة — لا توجد)» القديم: كان متناقضاً — الصفوف اليتيمة **توجد** (كل سجل الجهاز المحفوظ عند حذف الجهاز) — والصيغة الصحيحة: «يحذف الاتصال ويطهّر كل صفوفه اليتيمة، فلا يبقى له صف جهازي واحد».
- SHALL تُثبت بوابة المرحلة 2 أن حذف جهاز عبر الواجهة يُفرغ `listKnownDeviceIds` المُنطاق بذلك الاتصال، ثم أن حذف الاتصال يُفرغ كل صفوفه (عدّ الصفوف `WHERE connection_id = ?` = صفر في الـ 21 جدولاً).

#### Scenario: حذف اتصال له أجهزة

- Given اتصال B له جهازان معروفان
- When يُستدعى DELETE عليه
- Then `400` + `CONNECTION_HAS_DEVICES` + العدد 2، ويبقى الاتصال وجهازاه

### Requirement: اختبار الاتصال — الفحص الضمني عند الحفظ، والتفاعلي منفصل (قرار محسوم)

- **القرار (الأبسط والأرجح):** POST/PATCH يشغّلان `probeGowa` **ضمنياً** على القيم الفعّالة المُرسلة ويرفضان عند الفشل — لا توجد حالة «مُختبَر» منفصلة يحفظها العميل ويستشهد بها. `POST /api/settings/gateways/:id/test` للاختبار التفاعلي فقط (زر «اختبار» في المدير) ويحدّث حقول الحالة، ولا يفتح ولا يغلق باب الحفظ.
- **البديل المرفوض:** حالة اختبار من جانب العميل (الواجهة تختبر أولاً ثم ترسل علماً «تم الاختبار» فيدخله الخادم دون تحقق) — مرفوض لأنه يضيف آلة حالات (اختبار قد يتقادم بين الاختبار والحفظ، وحفظ من عميل آخر أو API مباشر يتجاوز البوابة كلها)، ولأن الخادم يستطيع فحص القيم نفسها في نفس الطلب دون تكلفة إضافية تذكر (فحص واحد `/devices` بمهلة 8 ثوانٍ — `probeGowa` في `server/gowa-client.ts:440`).
- SHALL يستدعي POST ‏`probeGowa({url, username, password})` بالقيم المُرسلة حرفياً قبل أي إدراج؛ SHALL يستدعي PATCH ‏`probeGowa` بالقيم الفعّالة بعد دمج الحقول المُرسلة فوق المحفوظ (حقل دخول محذوف = المحفوظ — لا يُطلب من المستخدم إعادة كتابة كلمة السر لتغيير URL)، وذلك **فقط** إن غيّر PATCH ‏`url`/`username`/`password`؛ SHALL يسمح بتغيير `name`/`enabled` وحدهما دون فحص.
- SHALL يرفض POST/PATCH الفاشل فحصه بـ `400 CONNECTION_PROBE_FAILED` مع نتيجة الفحص `{ok: false, code, error}` في الجسم (يُمرَّر `code` من الفحص كما هو: `GOWA_UNAUTHORIZED`، `GOWA_UNREACHABLE`، …) ولا يُدرج/يُعدّل شيئاً؛ SHALL يُسجَّل في السجل `name + code` فقط بلا قيم دخول.
- SHALL يحدّث POST الناجح فحصه `status='connected'` و`last_checked_at` و`last_error=''` عند الإدراج؛ SHALL يحدّث PATCH الناجح فحصه الحقول نفسها؛ SHALL لا يكتب PATCH بلا فحص شيئاً في حقول الحالة.
- **يُحذف رمز `TEST_REQUIRED`:** لم يكن موجوداً في الكود أصلاً (لا ظهور له في `grep` — اخترعه مسودّة المواصفة)، ومع الفحص الضمني لا توجد حالة «بلا اختبار» تستدعيه؛ SHALL لا يظهر الرمز في أي مسار أو اختبار أو ترجمة بعد المرحلة 2.
- SHALL يبقى `POST /api/settings/gateways/:id/test` (`settings:write`) تفاعلياً فقط: يستدعي `probeGowa` بقيم الاتصال الفعّالة (المحفوظ + أي حقول مرسلة في الجسم تُستخدم بدلاً من المحفوظ — نفس دمج مسار الاختبار القديم `server/routes/auth.ts:630–668`)، ويعيد `{ok, devicesCount, info?, error?, code?}` كما اليوم، ويحدّث `status`/`last_error`/`last_checked_at` للاتصال (انظر Requirement دورة حياة الحالة)؛ SHALL يرفض URL فارغاً أو غير صالح بـ `400 INVALID_GOWA_URL` قبل أي اتصال شبكي.

### Requirement: مسار اختبار بلا معرّف للاتصال الجديد

- SHALL يُضاف `POST /api/settings/gateways/test` (`settings:write`) — بلا `:id` — بقيم مرشحة في الجسم (`{url, username, password}`، بنفس شكل مخطط الاختبار القائم `testGowaSettingsSchema` في `server/validation/schemas.ts:75`)؛ SHALL يضربه زر «اختبار» في نموذج الإنشاء **قبل وجود معرّف**، ويعيد نتيجة `probeGowa` نفسها.
- SHALL **لا** يدمج هذا المسار أي قيم محفوظة: لا يوجد اتصال محفوظ ليُدمج معه (خلافاً لمسار الاختبار القديم `server/routes/auth.ts:630–668` الذي يعيد استخدام بيانات الدخول المحفوظة عند تطابق URL عبر `canReuseSavedGowaCredentials`)؛ حقل مفقود = قيمة فارغة، والفحص يفشل بذلك صراحةً لا بإعادة استخدام صامتة لبيانات اتصال آخر.
- SHALL لا يكتب هذا المسار شيئاً في DB (لا صف اتصال ولا حقول حالة — لا يوجد صف ليُكتب فيه)؛ SHALL يكون الفحص الضمني في POST هو البوابة الوحيدة للحفظ، وهذا المسار تفاعلي محض.

#### Scenario: اختبار ببيانات دخول خاطئة

- Given اتصال مرشح بكلمة سر خاطئة على سيرفر وهمي يرد 401
- When يُستدعى الاختبار
- Then `{ok: false, code: 'GOWA_UNAUTHORIZED'}` + `status='auth_failed'` محفوظاً (في المسار ذي المعرّف)، والحفظ اللاحق بنفس القيم مرفوض بـ `400 CONNECTION_PROBE_FAILED`

#### Scenario: اختبار اتصال جديد قبل إنشائه

- Given نموذج إنشاء بلا معرّف، بقيم مرشحة صحيحة
- When يُضرب زر «اختبار»
- Then يُستدعى `POST /api/settings/gateways/test` (لا مسار بمعرّف)، ويعيد `{ok: true, devicesCount}`، ولا يُدرج أي صف اتصال

### Requirement: دورة حياة الحالة — من يكتب `status`/`last_error`/`last_checked_at` ومتى (مصدر الحقيقة: `BRIDGE_STATUS`)

- **الحقيقة أولاً:** اليوم لا توجد حالة محفوظة أصلاً — لا عمود `status` ولا كاتب له في الكود؛ إطار `BRIDGE_STATUS` (`server/ws-bridge/client-hub.ts:129–132`) يُشتق في الذاكرة عند الاتصال (`'connected'` إن وُجدت sockets وإلا `'idle'`)، وفشل المصالحة يُسقَط بصمت (`server/ws-bridge/upstream-relay.ts:206–212` — `catch` يعيد دون سجل حتى). كل ما يلي جديد.
- **مصدر الحقيقة للواجهة هو `BRIDGE_STATUS` الحي (ذاكرة المرحّل)، لا الحالة المحفوظة.** الحالة المحفوظة في `gowa_connections` هي **سجل تشخيصي لآخر نتيجة فحص/مصالحة** يُعرض في مدير الاتصالات فقط («آخر اختبار: …»)؛ SHALL لا تُستخدم الحالة المحفوظة أبداً لبوابة إرسال أو لتصفية صندوق أو لإخفاء محادثات — تلك القرارات تأخذها المصالحة الحية وحارس الإرسال (`assertInboxDeviceConnected`).
- SHALL يكون الكاتب الوحيد لحقول الحالة في DB هو `setGowaConnectionStatus(id, status, error)` في مستودع السجل؛ SHALL تُكتب الحقول في هذه الأحداث فقط:
  | الحدث | الكتابة |
  |---|---|
  | فحص ضمني ناجح في POST/PATCH | `status='connected'`، `last_error=''`، `last_checked_at=now` |
  | اختبار تفاعلي `/:id/test` (ناجح/فاشل) | ناجح → `connected`؛ `code='GOWA_UNAUTHORIZED'` → `auth_failed`؛ غيره → `unreachable`؛ `last_error` = رسالة الخطأ، `last_checked_at=now` |
  | تعطيل الاتصال `setGowaConnectionEnabled(id, false)` | `status='disabled'`، `last_checked_at=now` (كتابة واحدة متزامنة) |
  | إعادة تمكين الاتصال | `status='unknown'`، `last_checked_at=now` — لا يصبح `connected` حتى ينجح فحص أو مصالحة لاحقة |
  | مصالحة دورية (tick ‏15 ثانية لكل اتصال) | **في الذاكرة فقط** + كتابة DB **عند الانتقال فقط** (انظر أدناه) |
  | ترحيل الاتصال الأول | `status='unknown'` (كما في `specs/migration.md`) |
  | حذف الاتصال | لا كتابة — الصف يُحذف |
- SHALL تُحدَّث حالة الذاكرة في المرحّل الفرعي عند كل مصالحة (نجاح `/devices` → `connected`؛ خطأ شبكة/مهلة → `unreachable`؛ 401/403 ‏`GOWA_UNAUTHORIZED` → `auth_failed`)؛ SHALL تُكتب إلى DB **فقط عند تغيّر الحالة المشتقة عن المخزنة** (edge-triggered — انتقال واحد = كتابة واحدة)؛ SHALL لا تُكتب أي كتابة دورية على حالة مستقرة — لا اهتزاز كتابة كل 15 ثانية. `connecting` حالة ذاكرة عابرة أثناء (إعادة) الاتصال ولا تُحفظ أبداً؛ `unknown` تعني «لم يُفحص/يُصالح بعد».
- SHALL يُعاد بث إطار `BRIDGE_STATUS` كاملاً (التفصيل في `specs/ws.md` — يحل محل حدث `GATEWAY_STATUS_UPDATED` غير الموجود) عند كل انتقال حالة لأي اتصال، لتحدّث الواجهة دون إعادة تحميل.

#### Scenario: اتصال يسقط ثم يعود دون كتابة دورية

- Given اتصال B ‏`connected` مخزناً، وتسقط بوابته
- When تمر 3 دورات مصالحة (45 ثانية) ثم تعود البوابة
- Then كتابة DB واحدة عند السقوط (`unreachable` + `last_error`) وواحدة عند العودة (`connected`)، وبث `BRIDGE_STATUS` عند كل انتقال؛ صفر كتابات أثناء الاستقرار على `unreachable`

## MODIFIED

### Requirement: `getGowaConfig`/`setGowaConfig` يصبحان توافقاً للترحيل فقط

- SHALL تبقى الدالتان في `server/db/config-repo.ts` بلا تغيير سلوك خلال الترحيل، ثم تُوسمان `@deprecated` بعد نجاح الترحيل (انظر `specs/migration.md`)؛ SHALL لا يستدعيهما أي كود جديد بعد المرحلة 2 — الكود الجديد يستدعي مستودع السجل.
- SHALL يُحذف استخدام `process.env.GOWA_URL/GOWA_USERNAME/GOWA_PASSWORD` كبديل تشغيلي بعد الترحيل؛ يبقى كقيم إقلاع أولي فقط عندما لا يوجد أي اتصال في الجدول (انظر `specs/migration.md`).

## REMOVED

### Requirement: لا حذف لمفاتيح `settings` القديمة قبل الترحيل

- SHALL لا تُحذف مفاتيح `gowa_url`/`gowa_username`/`gowa_password` من جدول `settings` إلا في خطوة الترحيل الموثقة (ترحيل + تحقق بعدّ الصفوف + نسخة احتياطية)، لا في هذه الدلتا وحدها.
