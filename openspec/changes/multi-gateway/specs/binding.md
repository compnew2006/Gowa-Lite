# binding — دلتا المواصفة: ربط الجهاز بالاتصال (الهوية المركبة)

الأساس: كل PK جهازي اليوم مفتاحه `device_id` العاري — `cached_messages (device_id, chat_jid, id)` و`chat_sync_state (device_id, chat_jid)` و`chat_assignments (device_id, chat_jid)` و`user_device_access (user_id, device_id)` (`server/db/schema.ts:99–135,209–239`)؛ الأسماء المستعارة `account_aliases` مفتاحها `device.id` (`server/db/config-repo.ts:78–96`؛ `server/services/chat-sync.ts:202–209`)؛ مفاتيح React Query بـ `deviceId` العاري (`src/features/chat/message-query-keys.ts:3–21`).

## ADDED

### Requirement: عمود `connection_id` في كل جدول جهازي

- SHALL يُضاف عمود `connection_id TEXT NOT NULL DEFAULT ''` (يُملأ بالترحيل، ثم يصبح NOT NULL بلا افتراضي — انظر `specs/migration/spec.md`) إلى: `cached_messages`، `chat_sync_state`، `chat_assignments`، `chat_device_states`، `user_chat_read_states`، `user_device_access`، `message_reaction_changes`، `conversation_notes` (عبر `device_id` المرجعي حيث وُجد)، `device_business_settings`، `device_daily_reset_settings`، `away_reply_log`، `pending_away_replies`، `schedule_ownership`، `chat_lists`/`chat_list_items` حيث تحمل `device_id`.
- SHALL يصبح المفتاح الأساسي لكل جدول منها `(connection_id, …المفتاح الحالي…)` بنفس الترتيب الجديد أولاً؛ SHALL تُحدَّث الفهارس المرافقة لتبدأ بـ `connection_id`.
- SHALL يُضاف فهرس `idx_<table>_connection` على `(connection_id)` حيث لا يوجد مفتاح يبدأ به، لدعم حذف/تعطيل اتصال بكفاءة.

#### Scenario: صفان بنفس الجهاز والمحادثة على اتصالين

- Given اتصالان A وB، وجهاز `d1` على كل منهما، ومحادثة `j1@s.whatsapp.net` على كل منهما
- When تُكتب رسالة لكل من المحادثتين
- Then صفات `cached_messages` مستقلان، وكل قراءة بـ `(connection_id, device_id, chat_jid)` تعيد رسالتها فقط

### Requirement: حلّال الاتصال `resolveDeviceConnection`

- SHALL تُضاف دالة خادمية واحدة `resolveDeviceConnection(deviceId, connectionId?)` (في `server/services/gateway-binding.ts` جديد، أو ملحق `server/db/gateway-registry-repo.ts` — يختار المنفذ):
  - إن أُعطي `connectionId` صريح، تحقق من وجود الاتصال وتمكينه، ومن أن الجهاز معروف عليه (حي عبر `/devices` أو cached محلياً)؛ وإلا `404 CONNECTION_DEVICE_UNKNOWN`.
  - إن لم يُعطَ، ابحث في الربط المحلي (أي جدول جهازي يحمل الجهاز): اتصال واحد معروف → أرجعه؛ صفر → `404 DEVICE_CONNECTION_UNKNOWN`؛ أكثر من واحد → `400 DEVICE_CONNECTION_AMBIGUOUS` (يطالب بتحديد الاتصال — لا تخمين).
- SHALL يستدعي الحلّالَ كلُّ مسار/خدمة تستدعي GOWA بجهاز (إرسال، سجل، QR، إعادة اتصال، حالة، جدولة، وسائط) قبل أي `gowaFetch`؛ SHALL يُمرَّر `connection_id` المُحل إلى `gowaFetch` كـ `configOverride` (انظر `specs/client/spec.md`).

#### Scenario: جهاز بنفس الـ ID على اتصالين دون تحديد

- Given الجهاز `d1` معروف على A وB، وطلب إرسال بلا `connection_id`
- When يُستدعى مسار الإرسال
- Then `400 DEVICE_CONNECTION_AMBIGUOUS` ولا تُرسل أي رسالة لأي بوابة

### Requirement: الأسماء المستعارة وقائمة الأجهزة المعروفة بالنطاق

- SHALL تصبح مفاتيح `account_aliases` بصيغة `connection_id::device_id` (ترحيل يعيد كتابة المفاتيح القديمة ببادئة اتصال الترحيل)؛ SHALL تقبل `getAccountAliases()`/`setAccountAlias()` معامل `connectionId`، وتبقى التوافقية للمستدعين القدامى حتى نهاية الترحيل فقط.
- SHALL تعيد `listKnownDeviceIds()` أزواج `(connection_id, device_id)` (أو خريطة اتصال ← IDs) بدل قائمة IDs عارية؛ SHALL يُحدَّث كل مستدعٍ لها (`server/routes/devices.ts:66` نمطاً) ليستخدم الأزواج.

## MODIFIED

### Requirement: مفاتيح React Query تكتسب `connectionId`

- SHALL يصبح مفتاح الأجهزة `['devices', connectionId]` لكل اتصال مع بقاء `['devices']` كمفتاح تجميعي للكل (يُستخدم في الإبطال العام فقط)؛ SHALL تكتسب `messageQueryKeys.device/chat/history` و`chatLifecycleQueryKeys.chat` معامل `connectionId` أولاً بعد الجذر؛ SHALL تكتسب مفاتيح لوحات الحساب (`['account-business-hours', …]` و`['account-close-ratings', …]` و`['account-daily-reset', …]` و`['account-privacy', …]` و`['contact-avatar', …]`) المعامل نفسه.
- SHALL يصبح مفتاح إزالة التكرار الحي في `src/lib/live-coordinator.ts` بصيغة `${connectionId}::${deviceId}::${chatJid}` (رسائل) و`${connectionId}::${deviceId}::${messageId}` (تنبيهات)؛ SHALL يصبح مفتاح فلتر الأجهزة في `unifiedChatsQueryKey` قائمة أزواج `(connectionId, deviceId)` بدل IDs عارية.
- SHALL يبقى شكل المفتاح القديم (بلا اتصال) **مرفوضاً** في الكود الجديد: اختبار `grep` في `tasks.md` يثبت صفر إنشاء مفاتيح بأجهزة عارية بعد المرحلة 1.

#### Scenario: محادثتان متطابقتان على اتصالين في الكاش

- Given محادثة `j1` على جهاز `d1` في اتصالين A وB برسالتين أخيرتين مختلفتين
- When تُفتح كل محادثة
- Then كل عرض يعرض رسائله فقط، وإبطال كاش أحدهما لا يمس الآخر

## REMOVED

### Requirement: لا استخدام لـ `device_id` وحده كمفتاح هوية بعد المرحلة 1

- SHALL لا يُستخدم `device_id` العاري وحده كمفتاح في أي كود جديد (SQL أو React Query أو WS أو خرائط)؛ SHALL تُسجَّل الاستخدامات القديمة المتبقية — إن وُجدت بعد المرحلة 1 — في `ARCH-PHASES.md` كدين تقني مع سببه، لا أن تُترك صامتة.
