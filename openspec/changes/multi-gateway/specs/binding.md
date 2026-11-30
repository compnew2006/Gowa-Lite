# binding — دلتا المواصفة: ربط الجهاز بالاتصال (الهوية المركبة)

الأساس: كل PK جهازي اليوم مفتاحه `device_id` العاري — `cached_messages (device_id, chat_jid, id)` و`chat_sync_state (device_id, chat_jid)` و`chat_assignments (device_id, chat_jid)` و`user_device_access (user_id, device_id)` (`server/db/schema.ts:99–145,209–238`)؛ الأسماء المستعارة `account_aliases` مفتاحها `device.id` (`server/db/config-repo.ts:64–90`؛ `server/services/chat-sync.ts:202–209`)؛ مفاتيح React Query بـ `deviceId` العاري (`src/features/chat/message-query-keys.ts:1–18`).

> جرد الجداول الجهازية الكامل (21 جدولاً — تحقّق `grep device_id server/db/schema.ts`، 2026-11-30): كل جدول يحمل `device_id` يجب أن يكتسب `connection_id`، لكن آلية التغيير تختلف باختلاف مفتاحه — فالقاعدة العامة «المفتاح الأساسي يصبح `(connection_id, …)`» **لا** تنطبق حرفياً على جداول الـ `AUTOINCREMENT` (لا يقبل SQLite مفتاحاً أساسياً مركباً مع `AUTOINCREMENT`):
>
> | الفئة | الجداول (المفتاح الحالي) | التغيير |
> |---|---|---|
> | **أ — PK يحمل `device_id` (14)** | `cached_messages (device_id, chat_jid, id)`، `chat_sync_state (device_id, chat_jid)`، `chat_assignments (device_id, chat_jid)`، `chat_device_states (device_id, chat_jid)`، `user_chat_read_states (user_id, device_id, chat_jid)`، `user_device_access (user_id, device_id)`، `message_reaction_changes (device_id, chat_jid, message_id, actor)`، `contact_avatars (device_id, jid)`، `user_chat_preferences (user_id, device_id, chat_jid)`، `call_auto_reject_logs (device_id, call_id)`، `away_reply_log (device_id, jid)`، `chat_list_items (list_id, device_id, chat_jid)`، `device_business_settings (device_id)`، `device_daily_reset_settings (device_id)` | PK يصبح `(connection_id, …المفتاح الحالي…)`؛ الفهارس المرافقة تبدأ بـ `connection_id` |
> | **ب — PK معرّف `AUTOINCREMENT` عالمي، و`device_id` عمود عادي (6)** | `conversation_notes (id)`، `note_edit_history (id)`، `chat_lifecycle_events (id)`، `business_hour_windows (id)`، `pending_away_replies (id)`، `chat_close_ratings (closed_event_id INTEGER PRIMARY KEY)` | PK **يبقى كما هو** (المعرّف متسلسل عالمي واحد فلا تصادم PK)؛ يُضاف عمود `connection_id` + تُسبق فهارس البحث بـ `connection_id` (انظر «أثر التصادم» أدناه) |
> | **ج — PK معرّف خارجي (بوابي)، و`device_id` عمود عادي (1)** | `schedule_ownership (schedule_id TEXT PRIMARY KEY)` | PK يصبح `(connection_id, schedule_id)` — معرّف الجدولة مولّد من البوابة وقد يتكرر عبر بوابتين |
>
> أثر التصادم لكل جدول منسي (الفئة ب/ج + `contact_avatars` و`user_chat_preferences` و`call_auto_reject_logs` من الفئة أ):
> - `contact_avatars` — PK ‏`(device_id, jid)`: أفاتار نفس الـ JID على اتصالين يكتب أحدهما فوق الآخر؛ القراءة بـ `device_id` تخلطهما.
> - `chat_close_ratings` — PK ‏`closed_event_id` لا يتصادم، لكن الفهرسين الفريدين الجزئيين `idx_close_rating_pending_chat (device_id, chat_jid) WHERE status='pending'` و`idx_close_rating_reply (device_id, chat_jid, reply_message_id) WHERE reply_message_id IS NOT NULL` يتصادمان: تقييم معلّق لنفس المحادثة على اتصال B يفشل بـ UNIQUE violation بسبب صف A؛ فهرس التقرير `idx_close_rating_report (device_id, rated_at)` يخلط التقريرين. الإصلاح: تُسبق الفهارس الثلاثة بـ `connection_id`.
> - `chat_lifecycle_events` — PK ‏`id` لا يتصادم، لكن قراءات الخط الزمني بـ `(device_id, chat_jid)` تدمج خطَّي اتصالين؛ الفهرس `idx_chat_lifecycle_events_chat (device_id, chat_jid, id)` يُسبق بـ `connection_id`.
> - `user_chat_preferences` — PK ‏`(user_id, device_id, chat_jid)`: تفضيل/كتم نفس المحادثة على B يكتب فوق A.
> - `call_auto_reject_logs` — PK ‏`(device_id, call_id)`: معرّف المكالمة مولّد من البوابة؛ نفس `call_id` على بوابتين يتصادم (افتراض آمن حتى يثبت العكس في مهمة 0.3).
> - `business_hour_windows` — PK ‏`id` لا يتصادم، لكن القراءة بـ `device_id` تدمج نوافذ ساعات عمل اتصالين في جهاز واحد فيرد الرد التلقائي بنوافذ خاطئة؛ الفهرس `idx_business_hour_windows_device (device_id)` يُسبق بـ `connection_id`.
> - `note_edit_history` — PK ‏`id` لا يتصادم، لكن القراءة بـ `(device_id, chat_jid)` تخلط سجلّي تعديل؛ FK ‏`note_id → conversation_notes(id) ON DELETE CASCADE` يبقى صالحاً لأن `id` متسلسل عالمي.
>
> تصحيح: `chat_lists` **لا تحمل `device_id` أصلاً** (`id, user_id, name` — `schema.ts:286–296`) فلا تُمس؛ المقصود وحده `chat_list_items` (الفئة أ، `list_id, device_id, chat_jid`، وFK ‏`list_id → chat_lists(id) ON DELETE CASCADE` يبقى صالحاً لأن PK ‏`chat_lists.id` لا يتغير). القائمة نفسها تبقى لكل مستخدم بلا اتصال؛ عضوية القائمة فقط هي الموسومة بالاتصال (انظر `specs/permissions.md`).

## ADDED

### Requirement: عمود `connection_id` في كل جدول جهازي

- SHALL يُضاف عمود `connection_id TEXT NOT NULL DEFAULT ''` (يُملأ بالترحيل، ثم يصبح NOT NULL بلا افتراضي — انظر `specs/migration.md`) إلى جداول الفئة أ والفئة ج (إعادة بناء المفتاح — انظر Requirement إعادة البناء أدناه) وإلى جداول الفئة ب (عمود عادي)؛ القائمة الكاملة 21 جدولاً في الجدول أعلاه — لا 14 ولا 6.
- SHALL يصبح المفتاح الأساسي لكل جدول من الفئة أ `(connection_id, …المفتاح الحالي…)` بنفس الترتيب الجديد أولاً، ولكل جدول من الفئة ج `(connection_id, schedule_id)`؛ SHALL تبقى مفاتيح الفئة ب الأحادية كما هي (انظر الجدول)؛ SHALL تُحدَّث الفهارس المرافقة لتبدأ بـ `connection_id`، بما فيها الفهارس الفريدة الجزئية في `chat_close_ratings`.
- SHALL يُضاف فهرس `idx_<table>_connection` على `(connection_id)` حيث لا يوجد مفتاح يبدأ به، لدعم حذف/تعطيل اتصال بكفاءة.

### Requirement: آلية إعادة بناء الجدول لتغيير المفتاح الأساسي في SQLite

- SHALL تُنفَّذ كل إعادة بناء مفتاح أساسي في `server/db/migrate-multi-gateway.ts` فقط (لا في `schema.ts` — انظر Requirement التالي)، داخل معاملة الترحيل الواحدة، بالخطوات التالية لكل جدول من الفئة أ والفئة ج:
  1. `PRAGMA foreign_keys=OFF` قبل إعادة البناء حيث توجد FKs تشير إلى الجدول أو منه (`note_edit_history.note_id → conversation_notes(id)`، `chat_list_items.list_id → chat_lists(id)`، وكل FKs ‏`→ users(id)`)، ثم `PRAGMA foreign_keys=ON` بعد الانتهاء + `PRAGMA foreign_key_check` للتحقق.
  2. `CREATE TABLE <table>_new (…التعريف الجديد بالمفتاح المركب…)`؛
  3. `INSERT INTO <table>_new SELECT <connection_id الجديد>, <كل الأعمدة القديمة> FROM <table>` (يُملأ `connection_id` بمعرّف الاتصال الأول)؛
  4. `DROP TABLE <table>`؛ `ALTER TABLE <table>_new RENAME TO <table>` (إعادة التسمية في SQLite تحدّث مراجع FK إليه تلقائياً)؛
  5. إعادة إنشاء كل فهارس الجدول بالتعريف الجديد (المسبوقة بـ `connection_id`).
- SHALL تُغيَّر جداول الفئة ب بـ `ALTER TABLE … ADD COLUMN connection_id TEXT NOT NULL DEFAULT ''` + تعبئة فورية داخل المعاملة نفسها (لا إعادة بناء — مفتاحها لا يتغير)؛ SHALL يبقى `DEFAULT ''` في تعريفها الحي بعد الترحيل (لا يمكن إسقاط افتراضي في SQLite دون إعادة بناء، والافتراضي لا يُطلق أبداً لأن كل كتابة جديدة تمرر `connection_id` صراحةً — يُسجَّل هذا كقيد معروف لا كدين خفي).
- SHALL تُعاد كتابة مفاتيح `account_aliases` بصيغة `connectionId::deviceId` في المعاملة نفسها.

### Requirement: `schema.ts` لا يغيّر قاعدة حية — التغيير الحي في الترحيل فقط

- SHALL يُحدَّث `server/db/schema.ts` إلى الشكل النهائي (أعمدة `connection_id` + المفاتيح المركبة + الفهارس المسبوقة) **للتثبيتات الجديدة فقط**؛ SHALL لا يُفترض أبداً أن `schema.ts` يغيّر قاعدة موجودة: كل عباراته `CREATE TABLE IF NOT EXISTS` (لا تفعل شيئاً لجدول قائم) و`ALTER TABLE ADD COLUMN` المحروسة في أسفل الملف لعدد محدود من الأعمدة المسماة.
- SHALL يتم كل تغيير مخطط على قاعدة حية في `server/db/migrate-multi-gateway.ts` فقط (إعادة البناء أعلاه + `ADD COLUMN` للفئة ب)؛ SHALL يتحقق اختبار الترحيل بعد التشغيل بأن مخطط القاعدة المرحّلة يطابق `schema.ts` (`PRAGMA table_info` + `PRAGMA index_list` لكل جدول من الـ 21).

### Requirement: بوابة تحقق التصادم لكل عائلة

- SHALL يثبت اختبار التصادم في المرحلة 1 الفصلَ لكل عائلة جهازية — لا للرسائل فقط: رسائل (`cached_messages`)، أفاتار (`contact_avatars`: نفس الـ JID بأفاتارين مختلفين على A/B)، تقييم إغلاق (`chat_close_ratings`: تقييمان معلّقان لنفس المحادثة على A/B — يجب ألا يفشل الثاني بـ UNIQUE violation)، تفضيلات (`user_chat_preferences`: تفضيل/كتم مختلف لنفس المحادثة على A/B)، ساعات عمل (`business_hour_windows`: نوافذ مختلفة لنفس الجهاز على A/B — يجب ألا تندمج)، سجل مكالمات (`call_auto_reject_logs`: نفس `call_id` على A/B)، دورة حياة (`chat_lifecycle_events`: خطّا زمن مستقلان لنفس المحادثة على A/B).
- SHALL يثبت `grep` أن كل `device_id = ?` في `server/db/*-repo.ts` (68 موضعاً في 10 ملفات، عدّ 2026-11-30) أصبح موسوماً بـ `connection_id` أو مسجلاً كاستثناء مبرر في `ARCH-PHASES.md` (بوابة المرحلة 1، ممددة في `tasks.md` مهمة 1.4).

#### Scenario: صفان بنفس الجهاز والمحادثة على اتصالين

- Given اتصالان A وB، وجهاز `d1` على كل منهما، ومحادثة `j1@s.whatsapp.net` على كل منهما
- When تُكتب رسالة لكل من المحادثتين
- Then صفات `cached_messages` مستقلان، وكل قراءة بـ `(connection_id, device_id, chat_jid)` تعيد رسالتها فقط

### Requirement: حلّال الاتصال `resolveDeviceConnection`

- SHALL تُضاف دالة خادمية واحدة `resolveDeviceConnection(deviceId, connectionId?)` (في `server/services/gateway-binding.ts` جديد، أو ملحق `server/db/gateway-registry-repo.ts` — يختار المنفذ):
  - إن أُعطي `connectionId` صريح، تحقق من وجود الاتصال وتمكينه، ومن أن الجهاز معروف عليه (حي عبر `/devices` أو cached محلياً)؛ وإلا `404 CONNECTION_DEVICE_UNKNOWN`.
  - إن لم يُعطَ، ابحث في الربط المحلي (أي جدول جهازي يحمل الجهاز): اتصال واحد معروف → أرجعه؛ صفر → `404 DEVICE_CONNECTION_UNKNOWN`؛ أكثر من واحد → `400 DEVICE_CONNECTION_AMBIGUOUS` (يطالب بتحديد الاتصال — لا تخمين).
- SHALL يستدعي الحلّالَ كلُّ مسار/خدمة تستدعي GOWA بجهاز (إرسال، سجل، QR، إعادة اتصال، حالة، جدولة، وسائط) قبل أي `gowaFetch`؛ SHALL يُمرَّر `connection_id` المُحل إلى `gowaFetch` كـ `configOverride` (انظر `specs/client.md`).

#### Scenario: جهاز بنفس الـ ID على اتصالين دون تحديد

- Given الجهاز `d1` معروف على A وB، وطلب إرسال بلا `connection_id`
- When يُستدعى مسار الإرسال
- Then `400 DEVICE_CONNECTION_AMBIGUOUS` ولا تُرسل أي رسالة لأي بوابة

### Requirement: حلّالا الهوية الغامضان `getDeviceOwnJid` و`resolveWebhookDevice`

- SHALL يقبل `getDeviceOwnJid` (`server/ws-bridge.ts:111–113`؛ `server/ws-bridge/upstream-relay.ts:74–82` — يبحث اليوم في `upstreamDevices` بـ `device.id` وحده فيرجع JID أول مطابق عبر اتصالين) معامل `connectionId` فيبحث داخل أجهزة ذلك الاتصال فقط؛ SHALL يصبح توقيعه `getDeviceOwnJid(deviceId, connectionId?)` مع بقاء المعامل اختيارياً خلال الترحيل فقط — الاستدعاء بلا اتصال وجهازٍ على اتصالين يعيد `''` (لا تخمين) بدل JID قد يكون للاتصال الخطأ (مستدعٍ واحد اليوم: `server/services/inbox-message-fetch.ts:98`).
- SHALL يقبل `resolveWebhookDevice` (`server/ws-bridge.ts:107–109`؛ `upstream-relay.ts:64–67` — يطابق اليوم عبر كل الأجهزة ثم يعود لاستدعاء `/devices` الحي بلا اتصال) معامل `connectionId?` ويمرره لـ `findEventDevice`؛ SHALL يُلزم مسار الويب هوك الجديد بالاتصال من المسار (`:connectionId`) فلا يُستدعى بلا اتصال بعد المرحلة 4 (التفصيل في `specs/ws.md`).

### Requirement: الأسماء المستعارة وقائمة الأجهزة المعروفة بالنطاق

- SHALL تصبح مفاتيح `account_aliases` بصيغة `connection_id::device_id` (ترحيل يعيد كتابة المفاتيح القديمة ببادئة اتصال الترحيل)؛ SHALL تقبل `getAccountAliases()`/`setAccountAlias()` معامل `connectionId`، وتبقى التوافقية للمستدعين القدامى حتى نهاية الترحيل فقط.
- SHALL تعيد `listKnownDeviceIds()` أزواج `(connection_id, device_id)` (أو خريطة اتصال ← IDs) بدل قائمة IDs عارية؛ SHALL يُحدَّث كل مستدعٍ لها (`server/routes/devices.ts:69` نمطاً) ليستخدم الأزواج.

## MODIFIED

### Requirement: مفاتيح React Query تكتسب `connectionId`

- SHALL يصبح مفتاح الأجهزة `['devices', connectionId]` لكل اتصال مع بقاء `['devices']` كمفتاح تجميعي للكل (يُستخدم في الإبطال العام فقط)؛ SHALL تكتسب `messageQueryKeys.device/chat/history` و`chatLifecycleQueryKeys.chat` معامل `connectionId` أولاً بعد الجذر؛ SHALL تكتسب مفاتيح لوحات الحساب (`['account-business-hours', …]` و`['account-close-ratings', …]` و`['account-daily-reset', …]` و`['account-privacy', …]` و`['contact-avatar', …]`) المعامل نفسه.
- SHALL يصبح مفتاح إزالة التكرار الحي في `src/lib/live-coordinator.ts` بصيغة `${connectionId}::${deviceId}::${chatJid}` (رسائل) و`${connectionId}::${deviceId}::${messageId}` (تنبيهات)؛ SHALL يصبح مفتاح فلتر الأجهزة في `unifiedChatsQueryKey` قائمة أزواج `(connectionId, deviceId)` بدل IDs عارية.
- SHALL يبقى شكل المفتاح القديم (بلا اتصال) **مرفوضاً** في الكود الجديد: اختبار `grep` في `tasks.md` يثبت صفر إنشاء مفاتيح بأجهزة عارية بعد المرحلة 1.

#### Scenario: محادثتان متطابقتان على اتصالين في الكاش

- Given محادثة `j1` على جهاز `d1` في اتصالين A وB برسالتين أخيرتين مختلفتين
- When تُفتح كل محادثة
- Then كل عرض يعرض رسائله فقط، وإبطال كاش أحدهما لا يمس الآخر

### Requirement: مزامنة الكاش الحي `live-query-sync.ts` تكتسب `connectionId`

- SHALL تُقحم `connectionId` في مفاتيح `messageQueryKeys` بعد الجذر مباشرة (`['unified-messages', connectionId, deviceId, …]`)، فيُزاح كل فهرس موضعي في `src/lib/live-query-sync.ts` بمقدار واحد: التفكيك `[, , , search, mediaOnly]` (سطر 30) يصبح `[, , , , search, mediaOnly]`؛ محمول الـ predicate `[, , jid]` (سطر 59) يصبح `[, , , jid]`؛ وقراءات `query.queryKey[2]` (سطران 109 و167 و203 — الـ JID الخام) تصبح `queryKey[3]`.
- SHALL يكتسب نوع هدف الحدث `connectionId` (`extractWsEventTarget` في `src/lib/events.ts` يقرأ `event.connection_id` المختوم من المرحّل — انظر `specs/ws.md` — ويعيده مع `deviceId`/`chatJid`)؛ SHALL يصبح مفتاح الإبطالات المؤجلة `messageDevices` بصيغة `${connectionId}::${deviceId}::${chatJid}` بدل `${deviceId}::${chatJid}` (سطر 161)، ومفتاح `chatTargets` JSON يضم `connectionId`؛ SHALL يصبح محمول `invalidateInbox` (سطرا 48–49) قائمة أزواج `(connectionId, deviceId)` بدل IDs عارية.
- SHALL تكتسب `invalidateChatQueries` في `src/lib/query-client.ts:3–11` معامل `connectionId` فيصبح المفتاح المبني `[rootKey, connectionId, deviceId, chatJid]` بدل `[rootKey, deviceId, chatJid]`؛ SHALL يُحدَّث كل مستدعٍ لها (`live-query-sync.ts` وكل من يبني مفاتيح محادثة يدوياً) ليمرر الاتصال.
- SHALL يُراجَع كل مفتاح مركّب عارٍ `${deviceId}::…` في `src/` (بوابة `grep` في `tasks.md` مهمة 1.4 — المواضع المثبتة 2026-11-30: `live-coordinator.ts:63,113,126,138`، `selected-chat.ts:5`، `use-paginated-chats.ts:20,24,59`، `use-message-history.ts:52,154`، `message-media.tsx:82`، `forward-message-dialog.tsx:185`، `notifications.ts:201–202`، `status-helpers.ts:30`، `status-workspace.tsx:296`، `group-workspace-panel.tsx:437`، `newsletter-workspace-panel.tsx:175`) ليصبح ثلاثياً `${connectionId}::${deviceId}::…` أو مسجلاً كاستثناء مبرر.

### Requirement: كاشات دليل المجموعات بمفاتيح عارية

- SHALL يصبح مفتاح `groupMetaCache` في `server/services/group-directory.ts:58–147` ثلاثياً `${connectionId}::${deviceId}::${groupId}` بدل `${deviceId}::${groupId}`، بما فيه بادئة الحذف في `invalidateGroupMetaCache` (سطرا 67–68)؛ SHALL تقبل `hydrateGroupsFromCache` وكل قارئ للكاش معامل `connectionId`.
- SHALL يكتسب `UnifiedDirectoryAccountRef` (`group-directory.ts:157–161`) حقل `connection_id: string`؛ SHALL تصبح خرائط إزالة التكرار في `deduplicateUnifiedDirectoryItems` (سطران 223 و241–247 — مفتاحها اليوم `acc.device_id` وحده فيدمج حسابين بنفس الـ ID على اتصالين في مرجع واحد) بمفتاح `${connectionId}::${deviceId}`.

## REMOVED

### Requirement: لا استخدام لـ `device_id` وحده كمفتاح هوية بعد المرحلة 1

- SHALL لا يُستخدم `device_id` العاري وحده كمفتاح في أي كود جديد (SQL أو React Query أو WS أو خرائط)؛ SHALL تُسجَّل الاستخدامات القديمة المتبقية — إن وُجدت بعد المرحلة 1 — في `ARCH-PHASES.md` كدين تقني مع سببه، لا أن تُترك صامتة.
