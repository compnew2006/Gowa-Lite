# permissions — دلتا المواصفة: الصلاحيات والعزل بين البوابات

الأساس: `server/rbac.ts` — `settings:write` في `admin` فقط (`ALL_PERMISSION_KEYS`)، و`manager` لديه `settings:read`، و`agent` لا هذا ولا ذاك (`:106–109,130–161`)؛ `user_device_access (user_id, device_id)` قائمة بيضاء عارية، فارغة = كل الأجهزة (`server/db/schema.ts:209–212`؛ `server/rbac.ts:264–278`)؛ `shouldDeliverWsEventToUser` يصفّي بـ `deviceId` العاري (`server/ws-bridge/event-routing.ts:59–66`)؛ إنشاء جهاز ممنوع على المقيدين (`server/routes/devices.ts:148–155`).

## ADDED

### Requirement: الوصول للجهاز يصبح بمفتاح مركّب

- SHALL تصبح `user_device_access` بمفتاح `(user_id, connection_id, device_id)` (انظر `specs/binding.md`)؛ SHALL تقبل `hasDeviceAccess(user, deviceId, connectionId?)` و`filterAllowedDevices(user, devices)` حيث يحمل كل جهاز `connection_id`؛ SHALL يكون السلوك: قائمة فارغة = كل الأجهزة على **كل** الاتصالات (كما اليوم)؛ قائمة غير فارغة = الأزواج المسماة فقط — جهاز بنفس الـ ID على اتصال غير مسمى **لا** يُسمح به.
- SHALL تُحدَّث واجهة إدارة المستخدمين (تعيين الأجهزة المسموحة) لتعرض الأجهزة مجمّعةً حسب الاتصال (اسم الاتصال عنوان مجموعة)، ولتحفظ الأزواج؛ SHALL تُرحَّل الصفوف القائمة ببادئة اتصال الترحيل (انظر `specs/migration.md`).

#### Scenario: وكيل مقيد بجهاز على اتصال واحد

- Given وكيل مسموح له `(A, d1)` فقط، وجهاز `d1` موجود على A وB
- When يطلب `/api/devices` أو `/api/unified/chats` أو يصله بث
- Then يرى `d1` من A فقط؛ `d1` من B غائب من كل رد وبث، ورسائله غير قابلة للقراءة حتى بمعرفة IDs

### Requirement: عزل المحتوى عبر البوابات في كل مسار

- SHALL يتحقق كل مسار يستقبل `device_id` (إرسال، سجل، تعيين، إغلاق، ملاحظات، جدولة، حالة، QR) من `hasDeviceAccess` بالمفتاح المركّب **قبل** أي استدعاء GOWA؛ SHALL يرفض الوصول غير المسموح بـ `403 DEVICE_FORBIDDEN` كما اليوم (`server/routes/devices.ts:150–154` نمطاً).
- SHALL يتحقق `shouldDeliverWsEventToUser` من المفتاح المركّب لكل حدث يحمل `connection_id`؛ SHALL يُسقَط حدث بلا `connection_id` يمكن تمييزه (لا يُبث بتخمين) مع تحذير سجل.
- SHALL يتحقق `getChatContentAccessState` (دورة الحياة) بالمفتاح المركّب؛ SHALL تُعزل عضوية قوائم المحادثات الخاصة (`chat_list_items` — لا القائمة نفسها: `chat_lists` بلا `device_id` أصلاً وتبقى لكل مستخدم) والتفضيلات لكل اتصال.

#### Scenario: محاولة وصول متقاطعة

- Given وكيل مسموح له `(A, d1)`، ومحادثة على `(B, d1)` بنفس `chat_jid`
- When يطلب سجلها أو يحاول إرسال رسالة فيها
- Then `403`، ولا يُرجع أي محتوى من B

### Requirement: إدارة البوابات تحت `settings:write` القائمة

- SHALL تبقى مسارات CRUD الاتصالات واختبارها وتعطيلها تحت `settings:write` (admin اليوم) بلا مفتاح جديد؛ SHALL تبقى قراءة قائمة الاتصالات وحالاتها تحت `settings:read` (manager يرى دون تعديل)؛ SHALL يرى الوكيل (`agent`) حالة اتصالات أجهزته المسموحة فقط عبر شارة الاتصال في الصندوق، لا عبر مسار الإعدادات.
- SHALL يُسجَّل كل تغيير على سجل الاتصالات (إنشاء/تعديل/حذف/تعطيل/اختبار ناجح) في سجل الخادم مع `user_id` و`connection_id` واسم العملية — بلا أسرار — لتدقيق لاحق.

## MODIFIED

### Requirement: `filterAllowedDevices` يأخذ أجهزة موسومة بالاتصال

- SHALL تستقبل `filterAllowedDevices(user, devices)` أجهزة تحمل `connection_id` (من كل اتصال)، وتعيد المسموح فقط؛ SHALL يُحدَّث كل مستدعٍ لها (`server/routes/devices.ts:47,113` و`server/services/unified-chats-list.ts:64` نمطاً) ليمرر الأجهزة الموسومة من كل الاتصالات دفعة واحدة.

## REMOVED

### Requirement: لا مفتاح صلاحية جديد ولا دور جديد

- SHALL لا يُضاف مفتاح `gateways:*` ولا دور جديد في هذه الميزة؛ SHALL يُسجَّل أي طلب مستقبلي لصلاحية بوابات منفصلة كعنصر متابعة في `ARCH-PHASES.md` لا كعمل ضمني هنا.
- SHALL لا يُسمح لأي دور دون `settings:write` بإنشاء/تعديل/حذف اتصال حتى لو كان مالك أجهزة عليه — إدارة البوابة منفصلة عن ملكية الأجهزة.
