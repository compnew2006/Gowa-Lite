# مهام multi-gateway — خطوات تنفيذ متسلسلة ببواباتها

- **الأساس:** `arch/simplify@71543a9` — lint ✅، build ✅، test ‏597/597، دخول 58.39 kB خام / 16.78 kB مضغوط.
- **القاعدة:** لا انتقال لمرحلة قبل نجاح بوابتها. كل مهمة صغيرة قابلة للتحقق. لا كود إنتاجي خارج هذه القائمة. لا دفع ولا دمج ولا نشر.
- **بوابة كل مرحلة (ما لم يُذكر خلافه):** `npm run lint` صفر أخطاء + `npm run build` ناجح + الاختبارات المسماة في المرحلة خضراء + لا تراجع في اختبارات خط الأساس (597/597).

## المرحلة 0 — التجهيز والتحقق من الافتراضات [تخمين → مؤكد]

| # | المهمة | التحقق |
|---|---|---|
| 0.1 ✅ | خادما GOWA وهميان مميزان (A/B بهوية رد مختلفة + IDs متطابقة عمداً `d1` على كليهما) كمساعد اختبار في `tests/helpers/mock-gowa-multi.ts` — إعادة استخدام نمط mock القائم | وهمي B يرد بهويته على `/devices`؛ `d1` موجود على كليهما |
| 0.2 ✅ | اختبار تصادم فاشل عمداً: جهازان `d1` على A/B + رسالتان مختلفتان → **يجب أن يفشل** على الكود الحالي (يثبت وجود المشكلة) | `npm exec -- tsx --test tests/multi-gateway-collision.test.ts` يفشل بالسبب المتوقع (خلط/كتابة فوق) |
| 0.3 ✅ | تحقق [مؤكد]: هل يولّد GOWA نسختان IDs متطابقة؟ فحص توثيق/كود GOWA أو سيرفرين حقيقيين إن توفرا؛ توثيق النتيجة في `proposal.md` (تصحيح التصنيف) | سطر في المواصفة: [مؤكد] متطابقة ممكنة / [مؤكد] غير ممكنة + الدليل |

**بوابة المرحلة 0:** 0.2 يفشل بالسبب المتوقع؛ 0.3 موثق.

## المرحلة 1 — الهوية المركبة `(connection_id, device_id)`

| # | المهمة | التحقق |
|---|---|---|
| 1.1 ✅ | مخطط: إضافة `connection_id TEXT` + مفاتيح أساسية مركبة + فهارس في `server/db/schema.ts` (الجداول الـ 21 بفئاتها أ/ب/ج في `specs/binding.md` — لا `PRAGMA user_version`: تحقّق `grep` 2026-11-30 أنه غير مستخدم في الكود أصلاً، فلا ترقيم مخطط به؛ النمط القائم `CREATE TABLE IF NOT EXISTS` + `ALTER TABLE` محروس)؛ إعادة بناء الفئة أ/ج في الترحيل فقط (المرحلة 2) | `npm test` — اختبارات DB القائمة خضراء؛ فحص مخطط يظهر الأعمدة الجديدة |
| 1.2 ✅ | `server/services/gateway-binding.ts` جديد: `resolveDeviceConnection(deviceId, connectionId?)` + `scopedDeviceKey(connectionId, deviceId)` + أخطاء `DEVICE_CONNECTION_UNKNOWN` / `DEVICE_CONNECTION_AMBIGUOUS` / `CONNECTION_DEVICE_UNKNOWN` | اختبارات وحدة: اتصال واحد → يُحل؛ صفر → 404؛ اثنان بلا تحديد → 400؛ تحديد صريح → يُحل |
| 1.3 ✅ | الأسماء المستعارة وقائمة الأجهزة: مفاتيح `account_aliases` بصيغة مركبة + `listKnownDeviceIds()` تعيد أزواجاً (`server/db/config-repo.ts`) | اختبار: اسمان مستعاران لنفس `d1` على A/B منفصلان |
| 1.4 ✅ | مفاتيح React Query: `connectionId` في `message-query-keys.ts` و`inbox-query-keys.ts` ولوحات الحساب و`['devices', connectionId]` + إزالة التكرار في `live-coordinator.ts` بصيغة مركبة + إزاحة فهارس `live-query-sync.ts` (`queryKey[2]` → `[3]`، سطور 30 و59 و109 و167 و203) + `invalidateChatQueries` بمعامل `connectionId` + كاشات `group-directory.ts` بمفاتيح ثلاثية و`UnifiedDirectoryAccountRef.connection_id` | اختبار 0.2 نفسه **ينجح الآن** على مستوى الكاش؛ `grep` صفر إنشاء مفاتيح بأجهزة عارية في الملفات المعدلة؛ **بوابة grep ممددة:** `grep -rn "device_id = ?" server/db/*-repo.ts` (68 موضعاً — كلها موسومة بـ `connection_id` أو مسجلة كاستثناء مبرر) + `grep -rn '\${deviceId}::' src server` (كل مفتاح مركب عارٍ ثلاثي أو مسجل) — لا `gowaFetch` ومفاتيح React Query فقط |
| 1.5 ✅ | ترحيل البيانات القائمة داخل هذه المرحلة؟ **لا** — الترحيل في المرحلة 2 مع السجل؛ هذه المرحلة تستخدم `connection_id=''` كقيمة انتقالية في الاختبارات فقط، وتُسجَّل في `ARCH-PHASES.md` | مراجعة diff: لا تغيير سلوكي حي بعد |
| 1.6 ✅ | اختبارات تصادم لكل عائلة (لا للرسائل فقط): أفاتار (`contact_avatars`) + تقييم إغلاق معلّق (`chat_close_ratings` — يجب ألا يفشل الثاني بـ UNIQUE violation) + تفضيلات (`user_chat_preferences`) + ساعات عمل (`business_hour_windows`) + سجل مكالمات (`call_auto_reject_logs` بنفس `call_id`) + دورة حياة (`chat_lifecycle_events`) — كلها بجهاز/محادثة متطابقة على A/B | `tests/multi-gateway-collision.test.ts` موسّع أخضر لكل عائلة |

**بوابة المرحلة 1:** اختبار التصادم 0.2 أخضر؛ lint + build + كل اختبارات DB/كاش خضراء.

## المرحلة 2 — السجل والترحيل

| # | المهمة | التحقق |
|---|---|---|
| 2.1 ✅ | جدول `gowa_connections` + مستودع `server/db/gateway-registry-repo.ts` (CRUD + تشفير عبر `encryptSettingSecret` + أعلام `has_password` فقط) | اختبارات مستودع: إنشاء/قراءة/تحديث/حذف؛ كلمة السر لا تظهر في أي رد (اختبار تسرب: قيمة marker لا تظهر في JSON الردود ولا السجلات) |
| 2.2 ✅ | مسارات `/api/settings/gateways/*` (CRUD + test + enable/disable) + مخططات Zod في `server/validation/schemas.ts` + صلاحيات `settings:read/write` | اختبارات API: GET بلا `settings:write` → 200 قراءة / PUT بلا إذن → 403؛ اسم مكرر → 400؛ حذف اتصال له أجهزة → 400 + العدد |
| 2.3 ✅ | اختبار قبل الحفظ **ضمني** (القرار المحسوم في `specs/registry.md`): POST/PATCH يفحصان `probeGowa` على القيم الفعّالة ويرفضان الفاشل بـ `400 CONNECTION_PROBE_FAILED`؛ لا رمز `TEST_REQUIRED` (يُحذف — لم يكن موجوداً في الكود أصلاً)؛ `POST /api/settings/gateways/:id/test` تفاعلي فقط ويحدّث حقول الحالة؛ **`POST /api/settings/gateways/test` جديد بلا معرّف** بقيم مرشحة في الجسم (زر الاختبار قبل الإنشاء — بلا دمج مع أي قيم محفوظة) | اختبار: POST بلا فحص ناجح ضمني → 400 `CONNECTION_PROBE_FAILED`؛ PATCH يغيّر URL بلا فحص ناجح → مرفوض؛ اختبار بلا معرّف بقيم صحيحة → `{ok: true}` بلا صف جديد؛ `grep TEST_REQUIRED` = صفر |
| 2.4 ✅ | الترحيل `server/db/migrate-multi-gateway.ts`: معاملة واحدة + نسخة `.bak` + مفتاح `multi_gateway_migrated_v1` + عدّ الصفوف قبل/بعد + idempotent + فشل = rollback كامل + **إعادة بناء الفئة أ/ج** (`CREATE new → INSERT SELECT → DROP → RENAME → فهارس`، مع `PRAGMA foreign_keys=OFF` حيث توجد FKs) و`ADD COLUMN` للفئة ب + تحقق مطابقة المخطط مع `schema.ts` | اختبار ترحيل على نسخة DB حية (أو مولّدة): اتصال واحد بنفس URL؛ كل صف موسوم؛ عدّ متطابق؛ إعادة تشغيل = لا شيء؛ حقن خطأ = rollback ومفاتيح `gowa_*` سليمة |
| 2.5 ✅ | `setup.tsx` + `bootstrap-repo.ts` ينشئان اتصالاً؛ `.env.example` تعليق «قيم إقلاع فقط»؛ `getGowaConfig`/`setGowaConfig` موسومة `@deprecated` | اختبار إقلاع جديد: تثبيت بلا DB ينشئ اتصالاً واحداً؛ بدء تشغيل على DB مرحّلة لا ينشئ ثانياً |
| 2.6 ✅ | تنظيف حذف الجهاز محلياً (شرط بوابة `CONNECTION_HAS_DEVICES`): `DELETE /api/devices/:id` يحذف بعد الحذف على البوابة — كحد أدنى — مفتاح الاسم المستعار + صفوف `user_device_access` و`chat_assignments` و`chat_sync_state` للـ `(connection_id, device_id)` (الصفوف الأخرى تُحفظ عمداً وتُطهَّر عند حذف الاتصال — انظر `specs/registry.md`)؛ حذف الاتصال يطهّر كل صفوفه اليتيمة في الـ 21 جدولاً | اختبار: حذف جهاز عبر الواجهة → `listKnownDeviceIds` المُنطاق يفرغ منه؛ حذف اتصال بلا أجهزة → عدّ `WHERE connection_id = ?` = صفر في الـ 21 جدولاً |

**بوابة المرحلة 2:** ترحيل نسخة DB حية موثّق بعدّ الصفوف؛ API الاتصالات كامل بالاختبارات؛ `npm run lint && npm run build && npm test` أخضر.

## المرحلة 3 — توجيه العميل

| # | المهمة | التحقق |
|---|---|---|
| 3.1 ✅ | `resolveConnectionConfig(connectionId)` + خيار `connectionId` في `gowaFetch` + معامل `configOverride` في `gowaFetchRaw`/`gowaFetchBinary` (`server/gowa-client.ts`) | اختبارات وحدة: اتصال معطّل → `CONNECTION_DISABLED` بلا طلب شبكي؛ `gowaFetchBinary` يتحقق من origin اتصال الجهاز لا العالمي |
| 3.2 ✅ | تمرير `configOverride`/`connectionId` في كل استدعاء — الجرد الكامل (99 ‏`gowaFetch` + 1 ‏Raw + 3 ‏Binary في 21 ملفاً، انظر `specs/client.md`): `routes/devices.ts` و`routes/account.ts` و`routes/inbox-schedules.ts` و`routes/misc.ts` و`routes/schedules.ts` و`services/business-hours-service.ts` و`services/unified-chats-fetch.ts` و`services/unified-chats-enrich.ts` و`services/unified-chats-list.ts` و`services/inbox-message-send.ts` و`services/inbox-message-fetch.ts` و`services/inbox-media.ts` و`services/group-operations.ts` (16+1) و`services/schedule-service.ts` و`services/group-directory.ts` و`services/gowa-guards.ts` و`services/schedule-ownership.ts` و`services/call-auto-reject.ts` و`services/chat-close-rating.ts` و`server/media-access.ts` و`server/ws-bridge/upstream-relay.ts` | مراجعة `grep -rn "gowaFetch" server` سطراً سطراً: صفر استدعاء بلا اتصال عدا مساري الاختبار/الترحيل المسميين؛ **بوابة grep ممددة:** `grep -rn "device_id = ?" server/db/*-repo.ts` (كلها موسومة بـ `connection_id`) + `grep -rn '\${deviceId}::' src server` (كل مفتاح مركب عارٍ ثلاثي أو مسجل) |
| 3.3 ✅ | اختبار تكامل بخادمين وهميين: إرسال + جلب سجل + QR + إعادة اتصال + حالة على جهاز B تصل إلى B فقط | `tests/multi-gateway-routing.test.ts` أخضر؛ سجل الوهمي A فارغ من طلبات B |
| 3.4 ✅ | `assertInboxSendContext`/`assertInboxDeviceConnected` تتحققان من حالة اتصال الجهاز قبل الإرسال | اختبار: إرسال لجهاز على اتصال واقع → خطأ واضح بلا طلب شبكي للبوابة الواقعة |

**بوابة المرحلة 3:** 3.2 مراجعة grep موقعة؛ 3.3 أخضر؛ lint + build + suite كامل أخضر.

## المرحلة 4 — البث والويب هوك

| # | المهمة | التحقق |
|---|---|---|
| 4.1 ✅ | `UpstreamRelay` → سجل مرحّلات لكل اتصال (`server/ws-bridge/upstream-relay.ts`) + `resetConnection(connectionId)` + `reconcileConnection(connectionId)`؛ حذف `getGowaConfig()` من المرحّل | اختبارات WS القائمة خضراء بلا تعديل توقعاتها؛ اختبار جديد: مصالحتان مستقلتان |
| 4.2 ✅ | إسناد الحدث بسياق الاتصال: `connection_id` على كل بث + `findEventDevice(..., connectionId?)` + إزالة تكرار مركبة + `BRIDGE_STATUS` لكل اتصال + **إعادة بث `BRIDGE_STATUS` كاملاً عند كل انتقال حالة (لا حدث `GATEWAY_STATUS_UPDATED` جديد — انظر `specs/ws.md`)** + دورة حياة الحالة (كتابة DB عند الانتقال فقط — انظر `specs/registry.md`) + **تنظيف حقل `upstream_devices` القديم في `BRIDGE_STATUS` ضمن هذه المهمة نفسها** (يُزال بعد اكتمال 4.2 واختباراتها، لا «في تنظيف لاحق» مفتوح) | اختبار حقن متقاطع: حدث من socket B لا يصحح كاش A؛ `BRIDGE_STATUS` يحمل `upstream_connections[]`؛ `grep upstream_devices` في `client-hub.ts` = صفر بعد التنظيف (الحقل القديم أُزيل) |
| 4.3 ✅ | ويب هوك لكل اتصال: `POST /api/webhooks/gowa/:connectionId` + سر لكل اتصال + المسار القديم للاتصال الأول (deprecated) | اختبار: توقيع B على مسار A → 401؛ توقيع B على مسار B → 204 + بث لجهاز B فقط؛ مسار قديم يعمل للاتصال الأول |
| 4.4 ✅ | `resetAndReconnect` المحصور: مستدعو `auth.ts:613` و`devices.ts:175,223` يستخدمون `resetConnection` حيث يخص اتصالاً واحداً | اختبار: تعديل اتصال B يعيد sockets B فقط؛ sockets A تبقى مفتوحة (عدّاد sockets) |

**بوابة المرحلة 4:** إسقاط اتصال B حياً (وهمي) لا يمس A؛ lint + build + suite كامل أخضر.

## المرحلة 5 — الصندوق الموحد

| # | المهمة | التحقق |
|---|---|---|
| 5.1 ✅ | `listUnifiedChats` و`fetchRemoteChatsForDevices`: جلب `/devices` لكل اتصال مفعّل بـ `Promise.allSettled` + دمج + `connection_errors[]` + `connection_id`/`connection_name` على كل محادثة وجهاز (`RemoteUnifiedChat`) | اختبار: B واقع → قائمة A كاملة + `connection_errors=[B]` + لا استثناء كلي |
| 5.2 ✅ | `/api/devices` و`/api/unified/accounts` و`/api/users/assignable-accounts` تدمج كل الاتصالات مع `source: live|cached` و`connection_status` لكل جهاز | اختبار: جهاز `d1` على A/B يظهر مرتين موسومتين؛ اتصال معطّل → أجهزته `disconnected` من الكاش فقط |
| 5.3 ✅ | إخفاء محادثات الاتصال المعطّل من الصندوق + شريط خطأ لكل اتصال واقع + حالة فراغ «لا اتصالات مفعّلة» | اختبار واجهة: تعطيل B → محادثات B تختفي فوراً؛ إعادة تمكين → تعود |

**بوابة المرحلة 5:** صندوق باتصالين (وهميين) يعرض الكل معاً مع شارات وأخطاء صحيحة؛ lint + build + suite أخضر.

## المرحلة 6 — الواجهة والصلاحيات

| # | المهمة | التحقق |
|---|---|---|
| 6.1 ✅ | `gowa-connections-manager.tsx`: قائمة اتصالات + نموذج مضمّن يعيد استخدام حقول `gowa-settings-form.tsx` + حالة كل اتصال + زر اختبار/حفظ (الحفظ معطّل بلا اختبار ناجح) + حقل سر الويب هوك | اختبار واجهة (DOM): إضافة اتصال كاملة؛ حفظ بلا اختبار معطّل مع نص توضيحي؛ حذف اتصال له أجهزة يعرض الخطأ |
| 6.2 ✅ | شارة الاتصال: `chat-list-row.tsx` + `device-selector-bar.tsx` + صف الحساب + `message-view-header.tsx` + فلتر الاتصال في شريط الأدوات | اختبار واجهة: حسابان بنفس الاسم → شارتان مختلفتان؛ فلتر «جدة» → محادثات جدة فقط |
| 6.3 ✅ | حوار إنشاء جهاز: قائمة اتصال إلزامية + اختيار مسبق للوحيد + تمرير `connection_id` إلى `POST /api/devices` | اختبار: إنشاء بلا اختيار (اتصالان) → مرفوض؛ إنشاء باختيار B → الجهاز على B فقط |
| 6.4 ✅ | i18n عربي + إنجليزي متوازية لكل مفتاح جديد؛ `settings.tsx` يستبدل النموذج بالمدير؛ إزالة نموذج البوابة الواحدة المستقل | `grep` مفاتيح ناقصة = صفر؛ lint (يشمل فحص الترجمة إن وُجد) + build أخضر |
| 6.5 ✅ | صلاحيات: `user_device_access` مركّب + `hasDeviceAccess`/`filterAllowedDevices` بالأزواج + واجهة تعيين الأجهزة مجمّعة حسب الاتصال + عزل المحتوى في `shouldDeliverWsEventToUser` و`getChatContentAccessState` | اختبار: وكيل `(A,d1)` لا يرى `(B,d1)` في أي مسار أو بث؛ إنشاء جهاز ممنوع على المقيدين كما اليوم |
| 6.6 ✅ (المستند) | فحص بصري حي (impeccable Operate): قائمة فحص `docs/superpowers/plans/2026-11-30-multi-gateway-visual-checklist.md` — الإعدادات (RTL/LTR، ضيق/واسع) + الصندوق بشارتين + حالات الخطأ/الفراغ/التحميل | القائمة مكتوبة (28 حالة) ومُعلَّمة «بانتظار التحقق الحي من المالك — بلا متصفح حي في هذه الـ VM»؛ **التنفيذ الحي نفسه معلّق على المالك (المرحلة 7)**؛ ملف الدخول داخل سقف 120/40 |

**بوابة المرحلة 6:** lint + build + `npm test` كامل أخضر + ملف دخول داخل السقف + فحص بصري حي موقّع.

## إصلاحات تقارب المرحلة 6 — مسارات تسرّب عابرة للاتصالات (مراجعة إعادة فحص مستقلة، 2026-11-30)

أثبتت إعادة فحص للقراءة فقط (ملف+سطر، [مؤكد]) أن المرحلة 6 أصلحت المسارات الرئيسية لكنها تركت 8 مسارات تسرّب حيّة — كلٌّ منها مانع دمج. أُصلحت كلها هنا (TDD: اختبار فاشل أولاً لكل إصلاح، ثم الحد الأدنى من الإصلاح، ثم البوابة). الاختبارات: `tests/multi-gateway-stage6-convergence.test.ts` (جديد، 16 اختباراً) + `tests/multi-gateway-backfill.test.ts` (جديد، 3 اختبارات) + اختبار إضافي في `tests/gateway-binding.test.ts`.

| # | الإصلاح | التحقق |
|---|---|---|
| 6.C1 ✅ | الملاحظات بلا اتصال تشارك تجمّع `''` واحداً: كل معالجات `inbox-notes.ts` الخمسة تحلّ الآن `resolveWriteConnectionIdStrict` وتمرر الاتصال إلى مستودع الملاحظات و`getChatContentAccessState` والبث | اختبار: ملاحظة على (A,d1,chat) غير مرئية من B؛ بلا اتصال على جهاز بغموض → 400 |
| 6.C2 ✅ | حذف الجهاز كان يخمّن أول اتصال أُنشئ: `resolveConnectionForDeviceDelete` يرمي الآن 400 `DEVICE_CONNECTION_AMBIGUOUS`؛ و`DELETE /api/devices/:id` يقبل `?connection_id=` وفحصه موسوم بالاتصال | اختبار: حذف بلا اتصال وجهاز معروف على A+B → 400 ولا حذف؛ ومع `?connection_id=B` → يُحذف نسخة B وحدها |
| 6.C3a ✅ | `misc.ts` (الحالات): أجهزة `gowaFetch('/devices')` تُوسم الآن بالاتصال الافتراضي قبل `filterAllowedDevices`، وجلب الحالات لكل جهاز يستخدم الوسم لا إعادة الحل | اختبار: مدير يحمل (B,d1) وحدها لا يرى حالات A |
| 6.C3b ✅ | مسارات الأجهزة الثمانية (alias/delete/login/login-code/logout/reconnect/status/qr-image) في `devices.ts` تحلّ الاتصال صراحةً (400 عند الغموض) وتمرره إلى الفحص والبوابة؛ و`qr-image` يمرر الاتصال إلى `sendGowaAsset` | اختبار: كل مسار يخدم اتصاله وحده؛ وكيل (A,d1) → 403 على B |
| 6.C3c ✅ | منح غير المسؤول كان يُفحص عارياً: المنح الآن زوجي — معرّف عارٍ → 400 `VALIDATION_ERROR`؛ وزوج لا يحمله المانح → 403 `DEVICE_FORBIDDEN` (إنشاء + تعديل مستخدم)؛ المسؤول كما هو | اختبار: مانح يحمل (B,d1) لا يستطيع منح `d1` العاري (كان يُختم إلى A — تصعيد) ولا `A::d1`؛ ويمنح `B::d1` |
| 6.C3d ✅ | فلتر الأجهزة العاري في الصندوق الموحد كان يختار نسختَي d1: العاري يُحلّ الآن فقط حين يحمله زوج واحد مسموح؛ وحين يحمله أكثر من زوج فالمستخدم المقيَّد → 400 `DEVICE_CONNECTION_AMBIGUOUS`، أما غير المقيَّد (مسؤول) فيدمج كل النسخ كما في عقد المرحلة 5 (`unified-chats-list.ts`) | اختبار: وكيل (A,d1) بالفلتر العاري يرى A فقط؛ ووكيل (A+B,d1) → 400؛ والموسوم `B::d1` يعمل؛ واختبارات المرحلة 5 للمسؤول (دمج النسختين بالفلتر العاري) ما زالت خضراء |
| 6.C3e ✅ | `unified-chats-enrich.ts` (اللحاق + الحضور) يمرر `item.connection_id` إلى `hasDeviceAccess`؛ ومسار الجداول `inbox-schedules.ts` يحلّ الاتصال صراحةً ويمرره إلى فحص المحتوى وإلى `fetchDeviceChatSchedules` (بمعامل جديد) بما فيه فرع `all_devices` | اختبار: لا فحص حضور/لحاق على B لوكيل (A,d1)؛ وجداول محادثة مُطالب بها على A تُحجب على B لا على A |
| 6.C4 ✅ | ترحيل تعبئة `''` حقيقي (`backfillLegacyConnectionIds` في `migrate-multi-gateway.ts`، علامة `multi_gateway_backfill_v1`): يختم كل صف `''` في جداول الأجهزة الـ 21 بأول اتصال (الوحيد قبل multi-gateway)؛ نسخة `.pre-backfill-<ts>.bak` (0600)؛ معاملة واحدة؛ تحقق (عدّ قبل/بعد − المحذوف + صفر `''` + `foreign_key_check`)؛ المتعارض الظلّي يُحذف ويُعدّ (الصف الحقيقي يحفظ السلوك)؛ `nothing-to-backfill` لا يضع العلامة عمداً؛ يعمل عند بدء التشغيل بعد الترحيل الرئيسي، والفشل يصرخ في السجل ولا يمنع بدء الخادم (يُعاد في الإقلاع التالي)؛ وتعليق `scoped-read.ts` يوثّق الاحتياط `''` الآن كشبكة أمان لا مسار حي (الكود نفسه باقٍ لقواعد ما قبل الترحيل) | اختبار على DB مولَّدة: صفوف `''` → أول اتصال؛ إعادة التشغيل no-op؛ العدّ يتطابق؛ المتعارض الوحيد المحذوف هو إسناد `chat_assignments` |
| 6.C5 ✅ | الحظر عبر الاتصالات: `isChatBlocked` نطاق دقيق فقط (بلا اتحاد `''`)؛ وفحص الحظر في `call-auto-reject.ts` محاذٍ للاتصال المحلول نفسه الذي يعمل عليه الرفض | اختبار: حظر (A,d1,chat) → `isChatBlocked(B,d1,chat)` خطأ |
| 6.C6 ✅ | احتياط F7 للفهرس الحي الفارغ: `resolveSendConnectionId` لا يعود للافتراضي حين يكون في السجل ≥2 اتصالات مفعّلة — 404 `DEVICE_CONNECTION_UNKNOWN` بلا أي نداء بوابة؛ والافتراضي القديم يبقى مع اتصال مفعّل واحد فقط | اختبار: اتصالان + فهرس فارغ + إرسال لجهاز مجهول → 404 ولا نداء |
| 6.C7 ✅ | `GET /messages` يقبل `?connection_id=` ويمرره إلى `fetchChatMessages` (حلّ مرة واحدة قبل أي فحص)؛ جهاز مزدوج بلا اتصال → 400؛ وحيد → اتصاله | اختبار: رسائل A وB منفصلتان؛ وبلا اتصال → 400 |
| 6.C8 ✅ | إعدادات ساعات العمل لكل اتصال: مسارا GET/PUT في `business-hours.ts` يحلّان الاتصال صراحةً ويفحصان موسوماً ويمررانه إلى المستودع (الذي كان يقبل الاتصال أصلاً) | اختبار: ساعات مختلفة على (A,d1) مقابل (B,d1) |
| 6.CF3 ✅ | بقية F3: مواقع `chat-lifecycle.ts` الستة (قراءة + مطالبة/إسناد/تحرير/إغلاق/إعادة فتح) تستعمل الآن `resolveWriteConnectionIdStrict` بدل `resolveRoutingConnectionId` المتساهل | اختبار: كتابة بلا اتصال على جهاز مزدوج → 400؛ والمطالبة تحت B تهبط تحت B لا تحت `''`؛ وجهاز مجهول يكتب تحت `''` الانتقالي |

**خارج النطاق (مسجَّل):** جدول تدقيق دائم — سجل `[gateway-audit]` في وحدة التحكم يفي بالمواصفة كما هي مكتوبة؛ والفحص البصري الحي — بيد المالك في المرحلة 7؛ و`resetAndReconnect` العالمي للحذف — استثناء موثّق، يبقى.

## المرحلة 7 — التحقق الحي والإغلاق (خارج VM — بيد المالك/الوكيل الأب)

| # | المهمة | التحقق |
|---|---|---|
| 7.1 | إعداد جانب GOWA للسيرفر الثاني: `WHATSAPP_WEBHOOK_SECRET` + callback `/api/webhooks/gowa/:connectionId` (عمل يدوي — انظر proposal «يحتاج قراراً بشرياً») | تأكيد المالك كتابةً |
| 7.2 | تحقق حي بسيرفرين GOWA حقيقيين: تصادم IDs (نفس الجهاز/الرقم على كليهما) + سقوط اتصال أثناء عمل + إرسال متقاطع + ويب هوك متقاطع | محضر تحقق موقّع في `ARCH-PHASES.md` |
| 7.3 | ترحيل DB حي: نسخة احتياطية + تشغيل + عدّ الصفوف قبل/بعد + اختبار دخان (دخول + صندوق + إرسال) | محضر ترحيل موقّع؛ rollback جاهز (استعادة `.bak` + إعادة تشغيل) |
| 7.4 | تحديث `ARCH-PHASES.md`: حالة التنفيذ «مكتمل» + نتائج البوابات بالأرقام + القيود المتبقية | القسم محدّث |

**بوابة المرحلة 7 (بوابة الإغلاق):** كل معايير القبول السبعة مثبتة حياً؛ لا تغيير خارج النطاق؛ الدمج/النشر بقرار المالك وحده.
