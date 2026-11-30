# خطة تنفيذ: الربط مع أكثر من GOWA gateway — Gowa-Lite

- **التاريخ:** 2026-11-30
- **الفرع:** `arch/simplify` من `main@6316657` — فوق التبسيط المكتمل (`71543a9`: lint ✅، build ✅، test ‏597/597، دخول 58.39 kB خام / 16.78 kB مضغوط)
- **المواصفة الحاكمة:** `openspec/changes/multi-gateway/proposal.md` + `openspec/changes/multi-gateway/specs/` (registry, binding, client, ws, ui, migration, permissions) + `openspec/changes/multi-gateway/tasks.md`
- **وضع impeccable:** Operate — مدير الاتصالات يعيد استخدام بطاقة وحقول وأزرار `gowa-settings-form.tsx` حرفياً؛ صفر مفردات جديدة
- **القواعد:** لا دفع ولا دمج ولا نشر. لا كود خارج هذه الخطة. بوابة كل مرحلة في `tasks.md` — لا انتقال قبل نجاحها. كل مهمة 2–5 دقائق بمسار ملف دقيق.
- **البيئة:** Node v24.22.1 / npm 10.9.4، من جذر الريبو. أوامر البوابة: `npm run lint && npm run build && npm test` (كامل ~6 دقائق؛ أثناء العمل استخدم `npm exec -- tsx --test tests/<file>.test.ts` للملف الواحد).

## الفكرة في سطرين

اليوم: إعداد GOWA واحد عالمي (`server/db/config-repo.ts:36`)، و`device_id` عارٍ مفتاحاً في كل طبقة. بعد الميزة: جدول `gowa_connections` + مفتاح مركّب `(connection_id, device_id)` + مرحّل WS لكل اتصال + صندوق موحد يدمج الكل مع شارة اتصال نصية. **أخطر خطوة أولاً:** اختبار التصادم (0.2) يجب أن يفشل قبل الإصلاح — إن لم يفشل، فالافتراض خاطئ ويتوقف العمل للمراجعة.

## المرحلة 0 — التجهيز والتحقق من الافتراضات (~30 دقيقة)

| # | المهمة (2–5 دقائق) | الملفات |
|---|---|---|
| 0.1 | أنشئ مساعد خادمين وهميين مميزين: انسخ نمط mock القائم في `tests/` إلى `tests/helpers/mock-gowa-multi.ts` — وهمي A/B، كل واحد يرد بهوية مختلفة على `GET /devices`، و`d1` موجود على كليهما عمداً | `tests/helpers/mock-gowa-multi.ts` (جديد) |
| 0.2 | اكتب اختبار التصادم الفاشل عمداً: `d1` على A/B + رسالتان مختلفتان لنفس `chat_jid` → توقع الانفصال؛ شغّله وتأكد أنه **يفشل** بالسبب المتوقع (خلط/كتابة فوق) | `tests/multi-gateway-collision.test.ts` (جديد) |
| 0.3 | تحقق من توليد GOWA لـ IDs: ابحث في توثيق GOWA (أو كود gateway إن توفر محلياً) عن كيفية توليد `device_id`؛ سجّل النتيجة في `proposal.md` (قسم التحدي 1) وصحح تصنيف [تخمين] | `openspec/changes/multi-gateway/proposal.md` (تعديل سطرين) |
| 0.4 | سجّل خط الأساس: `npm run lint && npm run build` + `git status` نظيف قبل أي تعديل | — (أوامر فقط) |

**بوابة 0:** 0.2 يفشل بالسبب المتوقع؛ 0.3 موثق. لا انتقال قبلها.

## المرحلة 1 — الهوية المركبة (~60 دقيقة)

| # | المهمة | الملفات |
|---|---|---|
| 1.1 | أضف `connection_id TEXT NOT NULL DEFAULT ''` + مفاتيح أساسية مركبة `(connection_id, …)` + فهارس في المخطط | `server/db/schema.ts` |
| 1.2 | أنشئ حلّال الاتصال: `resolveDeviceConnection(deviceId, connectionId?)` + `scopedDeviceKey()` + الأخطاء الثلاثة | `server/services/gateway-binding.ts` (جديد) |
| 1.3 | اختبارات وحدة للحلّال: اتصال واحد → يُحل؛ صفر → 404؛ اثنان بلا تحديد → 400؛ تحديد صريح → يُحل | `tests/gateway-binding.test.ts` (جديد) |
| 1.4 | الأسماء المستعارة مركبة: `getAccountAliases`/`setAccountAlias` بمعامل `connectionId` + مفاتيح `connectionId::deviceId` | `server/db/config-repo.ts:64–90` |
| 1.5 | `listKnownDeviceIds()` تعيد أزواجاً؛ حدّث مستدعيها الوحيد في `server/routes/devices.ts:69` | `server/db/config-repo.ts:92–110`، `server/routes/devices.ts` |
| 1.6 | مفاتيح React Query: أضف `connectionId` في `message-query-keys.ts` (`device/chat/history` + `chatLifecycleQueryKeys.chat`) | `src/features/chat/message-query-keys.ts` |
| 1.7 | مفتاح الصندوق: `unifiedChatsQueryKey` يقبل أزواج `(connectionId, deviceId)` في `deviceIds`؛ ومفتاح الأجهزة `['devices', connectionId]` في `device-selector-bar.tsx` | `src/features/chat/inbox-query-keys.ts`، `src/components/device-selector-bar.tsx:21–22` |
| 1.8 | إزالة التكرار الحي مركبة: مفاتيح `${connectionId}::${deviceId}::${chatJid}` في `live-coordinator.ts` | `src/lib/live-coordinator.ts:63,113,126,138` |
| 1.9 | لوحات الحساب: أضف `connectionId` لمفاتيح `account-business-hours` و`account-close-ratings` و`account-daily-reset` و`account-privacy` و`contact-avatar` | `src/features/accounts/account-*.tsx`، `src/components/contact-avatar.tsx:73` |
| 1.10 | شغّل اختبار التصادم 0.2 — يجب أن ينجح الآن على مستوى الكاش؛ ثم `grep` صفر إنشاء مفاتيح بأجهزة عارية في الملفات المعدلة | أوامر فقط |
| 1.11 | مزامنة الكاش الحي: إزاحة فهارس `live-query-sync.ts` (`queryKey[2]` → `[3]`، سطور 30 و59 و109 و167 و203) + `connectionId` في `extractWsEventTarget` ومفتاح `messageDevices` المؤجل + `invalidateChatQueries` بمعامل `connectionId` | `src/lib/live-query-sync.ts`، `src/lib/events.ts`، `src/lib/query-client.ts:3–11` |
| 1.12 | كاشات دليل المجموعات: مفاتيح `groupMetaCache` ثلاثية + `UnifiedDirectoryAccountRef.connection_id` + خرائط إزالة التكرار بمفتاح `${connectionId}::${deviceId}` | `server/services/group-directory.ts:58–147,157–161,223,241–247` |
| 1.13 | اختبارات تصادم لكل عائلة (لا للرسائل فقط): أفاتار + تقييم إغلاق معلّق + تفضيلات + ساعات عمل + سجل مكالمات + دورة حياة | `tests/multi-gateway-collision.test.ts` (موسّع) |

**بوابة 1:** 0.2 أخضر؛ `npm run lint && npm run build`؛ اختبارات DB/كاش خضراء.

## المرحلة 2 — السجل والترحيل (~75 دقيقة)

| # | المهمة | الملفات |
|---|---|---|
| 2.1 | جدول `gowa_connections` (الأعمدة والقيود في `specs/registry.md`) | `server/db/schema.ts` |
| 2.2 | مستودع السجل: `list/get/create/update/setEnabled/setStatus/delete` + تشفير عبر `encryptSettingSecret` + أعلام `has_password` فقط | `server/db/gateway-registry-repo.ts` (جديد) |
| 2.3 | اختبارات المستودع + اختبار تسرب كلمة السر (قيمة marker لا تظهر في الردود ولا السجلات) | `tests/gateway-registry.test.ts` (جديد) |
| 2.4 | مخططات Zod للاتصال (إنشاء/تعديل/اختبار) | `server/validation/schemas.ts` (بجوار `updateGowaSettingsSchema:68`) |
| 2.5 | مسارات `/api/settings/gateways/*` (CRUD + test + enable/disable) بصلاحيات `settings:read/write` | `server/routes/gateway-connections.ts` (جديد) + تسجيله في `server/routes/unified-inbox.ts` أو مجمّع المسارات القائم |
| 2.6 | قاعدة «اختبار قبل الحفظ» **ضمنية** (القرار المحسوم في `specs/registry.md`): POST/PATCH يفحصان `probeGowa` على القيم الفعّالة ويرفضان الفاشل بـ `400 CONNECTION_PROBE_FAILED`؛ لا رمز `TEST_REQUIRED` (يُحذف)؛ `/:id/test` تفاعلي فقط | `server/routes/gateway-connections.ts` |
| 2.7 | اختبارات API: 403 بلا `settings:write`؛ اسم مكرر → 400؛ حذف اتصال له أجهزة → 400 + العدد؛ POST بفحص ضمني فاشل → 400 `CONNECTION_PROBE_FAILED`؛ `grep TEST_REQUIRED` = صفر | `tests/gateway-connections-api.test.ts` (جديد) |
| 2.8 | مسار اختبار بلا معرّف `POST /api/settings/gateways/test` بقيم مرشحة في الجسم (زر الاختبار قبل الإنشاء — بلا دمج مع أي قيم محفوظة) + اختباره | `server/routes/gateway-connections.ts` |
| 2.9 | الترحيل: `migrateSingleGatewayToFirstConnection()` — معاملة + `.bak` + مفتاح `multi_gateway_migrated_v1` + عدّ الصفوف + idempotent + **إعادة بناء الفئة أ/ج** (`CREATE new → INSERT SELECT → DROP → RENAME → فهارس`، `PRAGMA foreign_keys=OFF` حيث توجد FKs) + تحقق مطابقة المخطط مع `schema.ts` | `server/db/migrate-multi-gateway.ts` (جديد) |
| 2.10 | استدعاء الترحيل قبل إنشاء `GowaWsBridge` + تسجيل حالته في السجل | `server.ts` |
| 2.11 | اختبار ترحيل على DB مولّدة/منسوخة: اتصال واحد + كل صف موسوم + عدّ متطابق + إعادة تشغيل = لا شيء + حقن خطأ = rollback | `tests/gateway-migration.test.ts` (جديد) |
| 2.12 | `setup.tsx` + `bootstrap-repo.ts` ينشئان اتصالاً (اسم افتراضي = hostname)؛ تعليق `.env.example` «قيم إقلاع فقط»؛ وسم `getGowaConfig` بـ `@deprecated` | `src/pages/setup.tsx`، `server/db/bootstrap-repo.ts:24–25`، `.env.example`، `server/db/config-repo.ts` |
| 2.13 | تنظيف حذف الجهاز محلياً (شرط بوابة `CONNECTION_HAS_DEVICES`): `DELETE /api/devices/:id` يحذف — كحد أدنى — الاسم المستعار + صفوف `user_device_access` و`chat_assignments` و`chat_sync_state` للـ `(connection_id, device_id)`؛ حذف الاتصال يطهّر كل صفوفه اليتيمة في الـ 21 جدولاً | `server/routes/devices.ts:216–228`، `server/db/config-repo.ts:92–110` |

**بوابة 2:** ترحيل موثّق بعدّ الصفوف؛ API كامل بالاختبارات؛ `npm run lint && npm run build && npm test` أخضر.

## المرحلة 3 — توجيه العميل (~60 دقيقة)

| # | المهمة | الملفات |
|---|---|---|
| 3.1 | `resolveConnectionConfig(connectionId)` + خيار `connectionId` في `gowaFetch` | `server/gowa-client.ts:181,242` |
| 3.2 | معامل `configOverride` في `gowaFetchRaw` و`gowaFetchBinary` (يتحقق من origin اتصال الجهاز) | `server/gowa-client.ts:338,381` |
| 3.3 | مرّر `connectionId` في `routes/devices.ts` (كل `gowaFetch` — `:47,75,138,168,221,239,266,285,301,317`) | `server/routes/devices.ts` |
| 3.4 | مرّر `connectionId` في `routes/account.ts` (`:138,154,176,200,229,258,280,302`) | `server/routes/account.ts` |
| 3.5 | مرّر `connectionId` في `routes/inbox-schedules.ts` و`routes/misc.ts` و`routes/schedules.ts` و`services/business-hours-service.ts` (ملاحظة: `routes/inbox-messages.ts` فيه **صفر** استدعاء `gowaFetch` — تحقّق `grep` — فلا يُمس) | الملفات الأربعة |
| 3.6 | مرّر `connectionId` في `services/unified-chats-fetch.ts` و`services/inbox-message-send.ts` و`services/inbox-message-fetch.ts` و`server/media-access.ts:68` | الملفات الأربعة |
| 3.7 | مرّر `connectionId` في المستدعين المنسيين: `services/group-operations.ts` (16 ‏`gowaFetch` + 1 ‏Raw) و`services/schedule-service.ts` (10) و`services/group-directory.ts` (6) و`services/inbox-media.ts` (3) و`services/gowa-guards.ts` (3) و`services/unified-chats-enrich.ts` (2) و`services/unified-chats-list.ts` (1) و`services/schedule-ownership.ts` (1) و`services/call-auto-reject.ts` (2) و`services/chat-close-rating.ts` (1) و`server/ws-bridge/upstream-relay.ts` (2 — لإعداد الاتصال الفرعي) | الملفات الـ 11 (الجرد الكامل في `specs/client.md`) |
| 3.8 | مراجعة `grep -rn "gowaFetch" server` سطراً سطراً: صفر استدعاء بلا اتصال عدا مساري الاختبار/الترحيل — سجّل الاستثناءين في تعليق؛ **ممددة:** `grep -rn "device_id = ?" server/db/*-repo.ts` (68 موضعاً موسومة بـ `connection_id`) + `grep -rn '\${deviceId}::' src server` (مفاتيح عارية ثلاثية أو مسجلة) | أوامر + تعليق |
| 3.9 | اختبار تكامل بخادمين وهميين: إرسال/سجل/QR/إعادة اتصال/حالة على B تصل إلى B فقط | `tests/multi-gateway-routing.test.ts` (جديد) |
| 3.10 | `assertInboxSendContext`/`assertInboxDeviceConnected` تتحققان من حالة اتصال الجهاز قبل الإرسال (تعريفها في `server/middleware/inbox-guard.ts:99–119` — لا في `gowa-guards.ts`) | `server/middleware/inbox-guard.ts` + مستدعوها |

**بوابة 3:** مراجعة grep موقعة؛ 3.9 أخضر؛ suite كامل أخضر.

## المرحلة 4 — البث والويب هوك (~60 دقيقة)

| # | المهمة | الملفات |
|---|---|---|
| 4.1 | `UpstreamRelay` → `Map<connectionId, PerConnectionRelay>` (sockets + devices + timers + recentMessages لكل اتصال) | `server/ws-bridge/upstream-relay.ts:41–45,191–236` |
| 4.2 | `resetConnection(connectionId)` + `reconcileConnection(connectionId)`؛ احذف `getGowaConfig()` من المرحّل (`:200,257`) | `server/ws-bridge/upstream-relay.ts`، `server/ws-bridge.ts` |
| 4.3 | `buildUpstreamWsTarget` بإعداد الاتصال؛ مصالحة 15 ثانية لكل اتصال مفعّل؛ tick الاتصال المعطّل يتوقف | `server/ws-bridge/event-routing.ts:225–261`، `server/ws-bridge/client-hub.ts:151–154` |
| 4.4 | إسناد بسياق الاتصال: `connection_id` على كل بث + `findEventDevice(..., connectionId?)` + إزالة تكرار مركبة | `server/ws-bridge/event-routing.ts:24–32`، `server/ws-bridge/upstream-relay.ts:121–137` |
| 4.5 | `BRIDGE_STATUS` يحمل `upstream_connections[]`؛ **إعادة بث `BRIDGE_STATUS` كاملاً عند كل انتقال حالة — لا حدث `GATEWAY_STATUS_UPDATED` جديد** (انظر `specs/ws.md`)؛ دورة حياة الحالة: كتابة DB عند الانتقال فقط | `server/ws-bridge/client-hub.ts:129–132` |
| 4.6 | ويب هوك لكل اتصال: `POST /api/webhooks/gowa/:connectionId` + سر لكل اتصال؛ المسار القديم للاتصال الأول (deprecated) | `server/routes/gowa-webhook.ts:22–44` |
| 4.7 | اختبارات: حقن متقاطع (حدث B لا يصحح كاش A) + توقيع B على مسار A → 401 + مسار قديم يعمل للأول | `tests/multi-gateway-ws.test.ts` (جديد) |
| 4.8 | `resetConnection` المحصور في مستدعي `routes/auth.ts:613` و`routes/devices.ts:175,223`؛ اختبار: تعديل B يعيد sockets B فقط | `server/routes/auth.ts`، `server/routes/devices.ts` |

**بوابة 4:** إسقاط B (وهمي) لا يمس A؛ suite كامل أخضر.

## المرحلة 5 — الصندوق الموحد (~45 دقيقة)

| # | المهمة | الملفات |
|---|---|---|
| 5.1 | جلب `/devices` لكل اتصال مفعّل بـ `Promise.allSettled` في `listUnifiedChats` | `server/services/unified-chats-list.ts:61–69` |
| 5.2 | `RemoteUnifiedChat` يكتسب `connection_id` + `connection_name`؛ الرد يكتسب `connection_errors[]` | `server/services/unified-chats-fetch.ts:16–22,185–216` |
| 5.3 | `/api/devices` و`/api/unified/accounts` و`/api/users/assignable-accounts` تدمج كل الاتصالات مع `source` و`connection_status` | `server/routes/devices.ts:40–130` |
| 5.4 | اختبار: B واقع → قائمة A كاملة + `connection_errors=[B]`؛ `d1` على A/B يظهر مرتين موسومتين | `tests/multi-gateway-inbox.test.ts` (جديد) |
| 5.5 | إخفاء محادثات الاتصال المعطّل + شريط خطأ لكل اتصال واقع في الواجهة | `src/features/chat/inbox-chat-list-panel.tsx`، `src/features/chat/chat-list.tsx` |

**بوابة 5:** صندوق باتصالين (وهميين) صحيح مع شارات وأخطاء؛ suite أخضر.

## المرحلة 6 — الواجهة والصلاحيات (~75 دقيقة)

| # | المهمة | الملفات |
|---|---|---|
| 6.1 | مدير الاتصالات: قائمة بطاقات + نموذج مضمّن يعيد استخدام حقول `gowa-settings-form.tsx` + حقلا الاسم وسر الويب هوك + حالة كل اتصال | `src/features/settings/gowa-connections-manager.tsx` (جديد) |
| 6.2 | أعد استخدام `gowa-settings-form.tsx` كمكوّن نموذج اتصال واحد (`connection?` + `onSaved`) داخل المدير؛ بدّل مسارات API إلى `/api/settings/gateways/*` | `src/features/settings/gowa-settings-form.tsx` |
| 6.3 | استبدل النموذج بالمدير في صفحة الإعدادات (نفس الهيكل و`canWrite`) | `src/pages/settings.tsx:23` |
| 6.4 | شارة الاتصال في صف المحادثة بجانب شارة الحساب القائمة | `src/features/chat/chat-list-row.tsx:201–204` |
| 6.5 | شارة الاتصال في شريط الأجهزة + صف الحساب + عنوان المحادثة + فلتر الاتصال في شريط الأدوات | `src/components/device-selector-bar.tsx`، `src/pages/accounts.tsx`، `src/features/chat/message-view-header.tsx`، `src/features/chat/chat-list-toolbar.tsx` |
| 6.6 | حوار إنشاء جهاز: قائمة اتصال إلزامية + اختيار مسبق للوحيد + تمرير `connection_id` | `src/features/accounts/create-device-dialog.tsx`، `server/routes/devices.ts` (POST) |
| 6.7 | i18n متوازية (عربي + إنجليزي) لكل مفتاح جديد؛ تحقق صفر مفاتيح ناقصة | `src/lib/i18n.ts`، `src/lib/i18n-en.ts` |
| 6.8 | صلاحيات مركبة: `user_device_access` بالأزواج + `hasDeviceAccess`/`filterAllowedDevices` + واجهة تعيين الأجهزة مجمّعة حسب الاتصال | `server/rbac.ts:264–278`، `server/db/schema.ts:209–212`، `src/pages/users.tsx` (تعيين الأجهزة) |
| 6.9 | عزل المحتوى في `shouldDeliverWsEventToUser` و`getChatContentAccessState` بالمفتاح المركّب | `server/ws-bridge/event-routing.ts:59–66`، `server/services/chat-lifecycle.ts` |
| 6.10 | اختبارات واجهة (DOM): إضافة اتصال كاملة؛ حفظ بلا اختبار معطّل؛ وكيل `(A,d1)` لا يرى `(B,d1)`؛ حسابان بنفس الاسم → شارتان | `tests/multi-gateway-ui.test.ts` (جديد) |
| 6.11 | فحص بصري حي: أنشئ قائمة الفحص ونفّذها (الإعدادات RTL/LTR + ضيق/واسع + الصندوق بشارتين + حالات الخطأ/الفراغ/التحميل) | `docs/superpowers/plans/2026-11-30-multi-gateway-visual-checklist.md` (جديد) |

**بوابة 6:** lint + build + `npm test` كامل أخضر + دخول داخل سقف 120/40 + فحص بصري موقّع.

## المرحلة 7 — التحقق الحي والإغلاق (خارج VM — بيد المالك/الوكيل الأب)

| # | المهمة | الملفات |
|---|---|---|
| 7.1 | إعداد جانب GOWA للسيرفر الثاني (يدوي): `WHATSAPP_WEBHOOK_SECRET` + callback `/api/webhooks/gowa/:connectionId` — يحتاج تأكيد المالك | — (تشغيل، لا كود) |
| 7.2 | تحقق حي بسيرفرين حقيقيين: تصادم IDs + سقوط اتصال + إرسال متقاطع + ويب هوك متقاطع | محضر في `ARCH-PHASES.md` |
| 7.3 | ترحيل DB حي: نسخة احتياطية + عدّ الصفوف قبل/بعد + اختبار دخان | محضر في `ARCH-PHASES.md` |
| 7.4 | حدّث قسم «Multi-Gateway» في `ARCH-PHASES.md`: «مكتمل» + أرقام البوابات + القيود | `ARCH-PHASES.md` |

## المخاطر والتراجع

| الخطر | التخفيف |
|---|---|
| تصادم IDs أخطر من المتوقع (نفس الرقم حياً على سيرفرين) | اختبار التصادم 0.2 أولاً؛ المفتاح المركّب يمنعه من الجذر |
| ترحيل DB حي يفشل منتصف المعاملة | معاملة واحدة + rollback + `.bak` قبل البدء؛ الترحيل idempotent |
| N×M sockets تضغط السيرفر | v1 موثقة لـ 3 اتصالات؛ مصالحة 15 ثانية لكل اتصال كما اليوم؛ مراقبة بعد النشر |
| حذف اتصال بالخطأ | ممنوع أصلاً مع أجهزة؛ التعطيل هو البديل الآمن |
| سر ويب هوك GOWA غير مضبوط للسيرفر الثاني | تحذير واضح في الواجهة + خطوة تشغيل 7.1 قبل التحقق الحي |

## ما لن يُمس (تذكير)

منطق الأعمال (`chat-lifecycle*`، `schedule-*`، `business-hours-service`)، عقد GOWA، `server/db/crypto.ts`، مسار الويب هوك القديم (يبقى للأول)، `~/workspace/Gowa-Lite` الأصلي و`/opt/gowa-lite` الحي والبوابة — لا لمس ولا دفع ولا دمج ولا نشر.
