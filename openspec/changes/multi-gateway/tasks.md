# مهام multi-gateway — خطوات تنفيذ متسلسلة ببواباتها

- **الأساس:** `arch/simplify@71543a9` — lint ✅، build ✅، test ‏597/597، دخول 58.39 kB خام / 16.78 kB مضغوط.
- **القاعدة:** لا انتقال لمرحلة قبل نجاح بوابتها. كل مهمة صغيرة قابلة للتحقق. لا كود إنتاجي خارج هذه القائمة. لا دفع ولا دمج ولا نشر.
- **بوابة كل مرحلة (ما لم يُذكر خلافه):** `npm run lint` صفر أخطاء + `npm run build` ناجح + الاختبارات المسماة في المرحلة خضراء + لا تراجع في اختبارات خط الأساس (597/597).

## المرحلة 0 — التجهيز والتحقق من الافتراضات [تخمين → مؤكد]

| # | المهمة | التحقق |
|---|---|---|
| 0.1 | خادما GOWA وهميان مميزان (A/B بهوية رد مختلفة + IDs متطابقة عمداً `d1` على كليهما) كمساعد اختبار في `tests/helpers/mock-gowa-multi.ts` — إعادة استخدام نمط mock القائم | وهمي B يرد بهويته على `/devices`؛ `d1` موجود على كليهما |
| 0.2 | اختبار تصادم فاشل عمداً: جهازان `d1` على A/B + رسالتان مختلفتان → **يجب أن يفشل** على الكود الحالي (يثبت وجود المشكلة) | `npm exec -- tsx --test tests/multi-gateway-collision.test.ts` يفشل بالسبب المتوقع (خلط/كتابة فوق) |
| 0.3 | تحقق [تخمين]: هل يولّد GOWA نسختان IDs متطابقة؟ فحص توثيق/كود GOWA أو سيرفرين حقيقيين إن توفرا؛ توثيق النتيجة في `proposal.md` (تصحيح التصنيف) | سطر في المواصفة: [مؤكد] متطابقة ممكنة / [مؤكد] غير ممكنة + الدليل |

**بوابة المرحلة 0:** 0.2 يفشل بالسبب المتوقع؛ 0.3 موثق.

## المرحلة 1 — الهوية المركبة `(connection_id, device_id)`

| # | المهمة | التحقق |
|---|---|---|
| 1.1 | مخطط: إضافة `connection_id TEXT` + مفاتيح أساسية مركبة + فهارس في `server/db/schema.ts` (الجداول في `specs/binding/spec.md`)؛ نسخة مخطط جديدة `PRAGMA user_version` إن كان النمط القائم يستخدمها، وإلا `CREATE TABLE IF NOT EXISTS` + `ALTER TABLE` حذر | `npm test` — اختبارات DB القائمة خضراء؛ فحص مخطط يظهر الأعمدة الجديدة |
| 1.2 | `server/services/gateway-binding.ts` جديد: `resolveDeviceConnection(deviceId, connectionId?)` + `scopedDeviceKey(connectionId, deviceId)` + أخطاء `DEVICE_CONNECTION_UNKNOWN` / `DEVICE_CONNECTION_AMBIGUOUS` / `CONNECTION_DEVICE_UNKNOWN` | اختبارات وحدة: اتصال واحد → يُحل؛ صفر → 404؛ اثنان بلا تحديد → 400؛ تحديد صريح → يُحل |
| 1.3 | الأسماء المستعارة وقائمة الأجهزة: مفاتيح `account_aliases` بصيغة مركبة + `listKnownDeviceIds()` تعيد أزواجاً (`server/db/config-repo.ts`) | اختبار: اسمان مستعاران لنفس `d1` على A/B منفصلان |
| 1.4 | مفاتيح React Query: `connectionId` في `message-query-keys.ts` و`inbox-query-keys.ts` ولوحات الحساب و`['devices', connectionId]` + إزالة التكرار في `live-coordinator.ts` بصيغة مركبة | اختبار 0.2 نفسه **ينجح الآن** على مستوى الكاش؛ `grep` صفر إنشاء مفاتيح بأجهزة عارية في الملفات المعدلة |
| 1.5 | ترحيل البيانات القائمة داخل هذه المرحلة؟ **لا** — الترحيل في المرحلة 2 مع السجل؛ هذه المرحلة تستخدم `connection_id=''` كقيمة انتقالية في الاختبارات فقط، وتُسجَّل في `ARCH-PHASES.md` | مراجعة diff: لا تغيير سلوكي حي بعد |

**بوابة المرحلة 1:** اختبار التصادم 0.2 أخضر؛ lint + build + كل اختبارات DB/كاش خضراء.

## المرحلة 2 — السجل والترحيل

| # | المهمة | التحقق |
|---|---|---|
| 2.1 | جدول `gowa_connections` + مستودع `server/db/gateway-registry-repo.ts` (CRUD + تشفير عبر `encryptSettingSecret` + أعلام `has_password` فقط) | اختبارات مستودع: إنشاء/قراءة/تحديث/حذف؛ كلمة السر لا تظهر في أي رد (اختبار تسرب: قيمة marker لا تظهر في JSON الردود ولا السجلات) |
| 2.2 | مسارات `/api/settings/gateways/*` (CRUD + test + enable/disable) + مخططات Zod في `server/validation/schemas.ts` + صلاحيات `settings:read/write` | اختبارات API: GET بلا `settings:write` → 200 قراءة / PUT بلا إذن → 403؛ اسم مكرر → 400؛ حذف اتصال له أجهزة → 400 + العدد |
| 2.3 | اختبار قبل الحفظ: POST يرفض بلا اختبار ناجح؛ PATCH يغيّر URL/دخول يتطلب إعادة اختبار؛ تغيير الاسم/التفعيل لا يتطلب (`server/routes/gateway-connections.ts` أو `auth.ts`) | اختبار: حفظ بلا اختبار → 400 `TEST_REQUIRED`؛ اختبار فاشل ثم حفظ → مرفوض؛ اختبار ناجح ثم حفظ → 201 |
| 2.4 | الترحيل `server/db/migrate-multi-gateway.ts`: معاملة واحدة + نسخة `.bak` + مفتاح `multi_gateway_migrated_v1` + عدّ الصفوف قبل/بعد + idempotent + فشل = rollback كامل | اختبار ترحيل على نسخة DB حية (أو مولّدة): اتصال واحد بنفس URL؛ كل صف موسوم؛ عدّ متطابق؛ إعادة تشغيل = لا شيء؛ حقن خطأ = rollback ومفاتيح `gowa_*` سليمة |
| 2.5 | `setup.tsx` + `bootstrap-repo.ts` ينشئان اتصالاً؛ `.env.example` تعليق «قيم إقلاع فقط»؛ `getGowaConfig`/`setGowaConfig` موسومة `@deprecated` | اختبار إقلاع جديد: تثبيت بلا DB ينشئ اتصالاً واحداً؛ بدء تشغيل على DB مرحّلة لا ينشئ ثانياً |

**بوابة المرحلة 2:** ترحيل نسخة DB حية موثّق بعدّ الصفوف؛ API الاتصالات كامل بالاختبارات؛ `npm run lint && npm run build && npm test` أخضر.

## المرحلة 3 — توجيه العميل

| # | المهمة | التحقق |
|---|---|---|
| 3.1 | `resolveConnectionConfig(connectionId)` + خيار `connectionId` في `gowaFetch` + معامل `configOverride` في `gowaFetchRaw`/`gowaFetchBinary` (`server/gowa-client.ts`) | اختبارات وحدة: اتصال معطّل → `CONNECTION_DISABLED` بلا طلب شبكي؛ `gowaFetchBinary` يتحقق من origin اتصال الجهاز لا العالمي |
| 3.2 | تمرير `configOverride`/`connectionId` في كل استدعاء: `routes/devices.ts` و`routes/account.ts` و`routes/inbox-*.ts` و`routes/misc.ts` و`routes/schedules.ts` و`services/business-hours-service.ts` و`services/unified-chats-fetch.ts` و`services/inbox-message-*.ts` و`media-access.ts` | مراجعة `grep -rn "gowaFetch" server` سطراً سطراً: صفر استدعاء بلا اتصال عدا مساري الاختبار/الترحيل المسميين |
| 3.3 | اختبار تكامل بخادمين وهميين: إرسال + جلب سجل + QR + إعادة اتصال + حالة على جهاز B تصل إلى B فقط | `tests/multi-gateway-routing.test.ts` أخضر؛ سجل الوهمي A فارغ من طلبات B |
| 3.4 | `assertInboxSendContext`/`assertInboxDeviceConnected` تتحققان من حالة اتصال الجهاز قبل الإرسال | اختبار: إرسال لجهاز على اتصال واقع → خطأ واضح بلا طلب شبكي للبوابة الواقعة |

**بوابة المرحلة 3:** 3.2 مراجعة grep موقعة؛ 3.3 أخضر؛ lint + build + suite كامل أخضر.

## المرحلة 4 — البث والويب هوك

| # | المهمة | التحقق |
|---|---|---|
| 4.1 | `UpstreamRelay` → سجل مرحّلات لكل اتصال (`server/ws-bridge/upstream-relay.ts`) + `resetConnection(connectionId)` + `reconcileConnection(connectionId)`؛ حذف `getGowaConfig()` من المرحّل | اختبارات WS القائمة خضراء بلا تعديل توقعاتها؛ اختبار جديد: مصالحتان مستقلتان |
| 4.2 | إسناد الحدث بسياق الاتصال: `connection_id` على كل بث + `findEventDevice(..., connectionId?)` + إزالة تكرار مركبة + `BRIDGE_STATUS` لكل اتصال | اختبار حقن متقاطع: حدث من socket B لا يصحح كاش A؛ `BRIDGE_STATUS` يحمل `upstream_connections[]` |
| 4.3 | ويب هوك لكل اتصال: `POST /api/webhooks/gowa/:connectionId` + سر لكل اتصال + المسار القديم للاتصال الأول (deprecated) | اختبار: توقيع B على مسار A → 401؛ توقيع B على مسار B → 204 + بث لجهاز B فقط؛ مسار قديم يعمل للاتصال الأول |
| 4.4 | `resetAndReconnect` المحصور: مستدعو `auth.ts:613` و`devices.ts:175,223` يستخدمون `resetConnection` حيث يخص اتصالاً واحداً | اختبار: تعديل اتصال B يعيد sockets B فقط؛ sockets A تبقى مفتوحة (عدّاد sockets) |

**بوابة المرحلة 4:** إسقاط اتصال B حياً (وهمي) لا يمس A؛ lint + build + suite كامل أخضر.

## المرحلة 5 — الصندوق الموحد

| # | المهمة | التحقق |
|---|---|---|
| 5.1 | `listUnifiedChats` و`fetchRemoteChatsForDevices`: جلب `/devices` لكل اتصال مفعّل بـ `Promise.allSettled` + دمج + `connection_errors[]` + `connection_id`/`connection_name` على كل محادثة وجهاز (`RemoteUnifiedChat`) | اختبار: B واقع → قائمة A كاملة + `connection_errors=[B]` + لا استثناء كلي |
| 5.2 | `/api/devices` و`/api/unified/accounts` و`/api/users/assignable-accounts` تدمج كل الاتصالات مع `source: live|cached` و`connection_status` لكل جهاز | اختبار: جهاز `d1` على A/B يظهر مرتين موسومتين؛ اتصال معطّل → أجهزته `disconnected` من الكاش فقط |
| 5.3 | إخفاء محادثات الاتصال المعطّل من الصندوق + شريط خطأ لكل اتصال واقع + حالة فراغ «لا اتصالات مفعّلة» | اختبار واجهة: تعطيل B → محادثات B تختفي فوراً؛ إعادة تمكين → تعود |

**بوابة المرحلة 5:** صندوق باتصالين (وهميين) يعرض الكل معاً مع شارات وأخطاء صحيحة؛ lint + build + suite أخضر.

## المرحلة 6 — الواجهة والصلاحيات

| # | المهمة | التحقق |
|---|---|---|
| 6.1 | `gowa-connections-manager.tsx`: قائمة اتصالات + نموذج مضمّن يعيد استخدام حقول `gowa-settings-form.tsx` + حالة كل اتصال + زر اختبار/حفظ (الحفظ معطّل بلا اختبار ناجح) + حقل سر الويب هوك | اختبار واجهة (DOM): إضافة اتصال كاملة؛ حفظ بلا اختبار معطّل مع نص توضيحي؛ حذف اتصال له أجهزة يعرض الخطأ |
| 6.2 | شارة الاتصال: `chat-list-row.tsx` + `device-selector-bar.tsx` + صف الحساب + `message-view-header.tsx` + فلتر الاتصال في شريط الأدوات | اختبار واجهة: حسابان بنفس الاسم → شارتان مختلفتان؛ فلتر «جدة» → محادثات جدة فقط |
| 6.3 | حوار إنشاء جهاز: قائمة اتصال إلزامية + اختيار مسبق للوحيد + تمرير `connection_id` إلى `POST /api/devices` | اختبار: إنشاء بلا اختيار (اتصالان) → مرفوض؛ إنشاء باختيار B → الجهاز على B فقط |
| 6.4 | i18n عربي + إنجليزي متوازية لكل مفتاح جديد؛ `settings.tsx` يستبدل النموذج بالمدير؛ إزالة نموذج البوابة الواحدة المستقل | `grep` مفاتيح ناقصة = صفر؛ lint (يشمل فحص الترجمة إن وُجد) + build أخضر |
| 6.5 | صلاحيات: `user_device_access` مركّب + `hasDeviceAccess`/`filterAllowedDevices` بالأزواج + واجهة تعيين الأجهزة مجمّعة حسب الاتصال + عزل المحتوى في `shouldDeliverWsEventToUser` و`getChatContentAccessState` | اختبار: وكيل `(A,d1)` لا يرى `(B,d1)` في أي مسار أو بث؛ إنشاء جهاز ممنوع على المقيدين كما اليوم |
| 6.6 | فحص بصري حي (impeccable Operate): قائمة فحص `docs/superpowers/plans/2026-11-30-multi-gateway-visual-checklist.md` — الإعدادات (RTL/LTR، ضيق/واسع) + الصندوق بشارتين + حالات الخطأ/الفراغ/التحميل | القائمة كلها «تم التحقق حياً» موقعة؛ ملف الدخول داخل سقف 120/40 |

**بوابة المرحلة 6:** lint + build + `npm test` كامل أخضر + ملف دخول داخل السقف + فحص بصري حي موقّع.

## المرحلة 7 — التحقق الحي والإغلاق (خارج VM — بيد المالك/الوكيل الأب)

| # | المهمة | التحقق |
|---|---|---|
| 7.1 | إعداد جانب GOWA للسيرفر الثاني: `WHATSAPP_WEBHOOK_SECRET` + callback `/api/webhooks/gowa/:connectionId` (عمل يدوي — انظر proposal «يحتاج قراراً بشرياً») | تأكيد المالك كتابةً |
| 7.2 | تحقق حي بسيرفرين GOWA حقيقيين: تصادم IDs (نفس الجهاز/الرقم على كليهما) + سقوط اتصال أثناء عمل + إرسال متقاطع + ويب هوك متقاطع | محضر تحقق موقّع في `ARCH-PHASES.md` |
| 7.3 | ترحيل DB حي: نسخة احتياطية + تشغيل + عدّ الصفوف قبل/بعد + اختبار دخان (دخول + صندوق + إرسال) | محضر ترحيل موقّع؛ rollback جاهز (استعادة `.bak` + إعادة تشغيل) |
| 7.4 | تحديث `ARCH-PHASES.md`: حالة التنفيذ «مكتمل» + نتائج البوابات بالأرقام + القيود المتبقية | القسم محدّث |

**بوابة المرحلة 7 (بوابة الإغلاق):** كل معايير القبول السبعة مثبتة حياً؛ لا تغيير خارج النطاق؛ الدمج/النشر بقرار المالك وحده.
