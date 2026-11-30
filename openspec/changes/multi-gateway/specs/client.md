# client — دلتا المواصفة: عميل GOWA لكل اتصال

الأساس: `server/gowa-client.ts` (680 سطراً) — `gowaFetch` يقبل `configOverride` (`:242`، ويمرره لـ `resolveSafeGowaConfig` في `:254`)، بينما `gowaFetchRaw` (`:338`) و`gowaFetchBinary` (`:381`) يستدعيان `resolveSafeGowaConfig()` بلا تجاوز؛ `resolveSafeGowaConfig` يقرأ الإعداد العالمي (`:181`)؛ `validateGowaUrl` (`:144–173`)؛ `probeGowa` (`:440` — يضرب `/devices` ثم `/app/info`)؛ مهلة 15 ثانية افتراضية (`:283` و`:363`) و16 MB للـ JSON و64 MB للأصول (`:195–196`).

## ADDED

### Requirement: `resolveConnectionConfig(connectionId)`

- SHALL تُضاف دالة `resolveConnectionConfig(connectionId: string): GowaConfig` في `server/gowa-client.ts` تقرأ الاتصال من مستودع السجل، تفك كلمة سره، وتتحقق من URL بـ `validateGowaUrl`؛ SHALL ترفع `GowaError(404, 'CONNECTION_NOT_FOUND')` لمعرّف غير موجود، و`GowaError(503, 'CONNECTION_DISABLED')` لاتصال معطّل.
- SHALL تبقى `resolveSafeGowaConfig(override?)` كما هي للتوافق أثناء الترحيل، وتُوسم `@deprecated` بعد اكتمال التوجيه (المرحلة 3).

#### Scenario: استدعاء باتصال معطّل

- Given اتصال B معطّل
- When يُستدعى `resolveConnectionConfig('B')`
- Then `GowaError` برمز `CONNECTION_DISABLED`، ولا يخرج أي طلب شبكي

### Requirement: معامل التجاوز في `gowaFetchRaw` و`gowaFetchBinary`

- SHALL يقبل `gowaFetchRaw(routePath, {configOverride?, …})` و`gowaFetchBinary(path, {configOverride?, deviceId?})` معامل `configOverride?: Partial<GowaConfig>`، ويمررانه إلى `resolveSafeGowaConfig` كما يفعل `gowaFetch` اليوم؛ SHALL يُحدَّث كل مستدعٍ لهما (`server/media-access.ts:68` نمطاً) ليمرر تجاوز اتصال الجهاز.
- SHALL يبقى التحقق في `gowaFetchBinary` بأن الأصل داخل `origin` البوابة نفسها — لكن مقابل `origin` **اتصال الجهاز** لا الإعداد العالمي.

#### Scenario: صورة من اتصال B

- Given رسالة وسائط على جهاز من اتصال B
- When تُطلب الصورة المصغرة/التنزيل
- Then الطلب يذهب إلى URL اتصال B بمصادقته، لا إلى A

### Requirement: توجيه كل استدعاء `gowaFetch` عبر حلّال الاتصال

- SHALL يُحدَّث كل موضع يستدعي `gowaFetch`/`gowaFetchRaw`/`gowaFetchBinary` بلا `configOverride`/`connectionId` في الملفات التالية ليمرر الاتصال من `resolveDeviceConnection` (انظر `specs/binding.md`)؛ الجرد الكامل (تحقّق `grep` 2026-11-30 — العدد = استدعاءات `gowaFetch` عدا سطور الاستيراد والتعليقات):
  | الملف | `gowaFetch` | `Raw`/`Binary` | ملاحظة |
  |---|---|---|---|
  | `server/routes/devices.ts` | 10 (`:47,75,138,168,221,239,266,285,301,317`) | — | كلها بأجهزة من المسار |
  | `server/routes/account.ts` | 8 (`:138,154,176,200,229,258,280,302`) | — | كلها بـ `deviceId` من الجسم/المسار |
  | `server/routes/misc.ts` | 15 | — | — |
  | `server/routes/schedules.ts` | 1 | — | — |
  | `server/routes/inbox-schedules.ts` | 2 | — | — |
  | `server/services/group-operations.ts` | 16 | 1 ‏Raw (`:177` تصدير مشاركين) | **أكبر مستدعٍ — كان غائباً عن القائمة** |
  | `server/services/schedule-service.ts` | 10 | — | كان غائباً |
  | `server/services/group-directory.ts` | 6 | — | كان غائباً؛ كاشاته بمفاتيح عارية (انظر `specs/binding.md`) |
  | `server/services/inbox-message-send.ts` | 7 | 2 ‏Binary | — |
  | `server/services/inbox-message-fetch.ts` | 3 | — | — |
  | `server/services/unified-chats-fetch.ts` | 4 | — | — |
  | `server/services/unified-chats-enrich.ts` | 2 | — | كان غائباً |
  | `server/services/unified-chats-list.ts` | 1 (`:69` جلب `/devices`) | — | كان غائباً |
  | `server/services/inbox-media.ts` | 3 | — | كان غائباً |
  | `server/services/gowa-guards.ts` | 3 | — | كان غائباً (وحارسا الإرسال فيه — انظر مهمة 3.4 في `tasks.md`) |
  | `server/services/schedule-ownership.ts` | 1 | — | كان غائباً |
  | `server/services/call-auto-reject.ts` | 2 | — | كان غائباً |
  | `server/services/chat-close-rating.ts` | 1 | — | كان غائباً |
  | `server/services/business-hours-service.ts` | 2 | — | — |
  | `server/services/media-access.ts` | — | 1 ‏Binary (`:68`) | — |
  | `server/ws-bridge/upstream-relay.ts` | 2 | — | مصالحة `/devices` + احتياط `resolveWebhookDevice` — يوجَّهان لإعداد الاتصال الفرعي لا لحلّال جهاز (التفصيل في `specs/ws.md`) |
  | **المجموع (خارج `gowa-client.ts`)** | **99** | **1 Raw + 3 Binary** | |
  | `server/gowa-client.ts` (داخلي) | — | — | تعريف الدوال + استدعاءا `probeGowa` الداخليان (`/devices` و`/app/info`) — **مستثنى**: الفحص يستخدم قيمه المرشحة مباشرة |
- SHALL يُستثنى فقط مسار اختبار اتصال مرشح (يستخدم قيمه المرشحة مباشرة) ومسار الترحيل.
- SHALL يقبل `gowaFetch` خيار `connectionId?: string` اختيارياً كبديل مريح عن `configOverride` الخام، يحلّه داخلياً عبر `resolveConnectionConfig`؛ SHALL يُفضَّل هذا الخيار في الكود الجديد لئلا تتسرب كلمات سر مفكوكة في الاستدعاءات.

#### Scenario: إرسال متقاطع

- Given خادما GOWA وهميان A وB بهوية مميزة في كل رد، وجهاز `d1` على B
- When يُرسل `/send/message` بجهاز `d1` واتصال B
- Then الطلب يصل إلى خادم B فقط (يسجله الوهمي B ولا يسجله A)

## MODIFIED

### Requirement: أخطاء تحمل الاتصال

- SHALL تحمل أخطاء `GowaError` الناتجة عن استدعاء موجَّه سياق الاتصال (يُضاف حقل `connectionId` اختياري على الخطأ أو يُضمَّن في رسالة السجل الخادمي فقط — يختار المنفذ، بشرط ألا يظهر في رد الواجهة ما يفشي URL أو بيانات دخول)؛ SHALL تُسجَّل أخطاء الاتصال في الخادم بصيغة `[gowa:<connection-name>] <code>` دون أسرار.
- SHALL تُحفظ نتيجة كل `gowaFetch` فاشلة على اتصال (عند مسارات الجلب الجماعي) في `connection_errors[]` مع `connection_id` و`connection_name` والرسالة — لا تُرمى في `device_errors[]` وحدها.

## REMOVED

### Requirement: لا استدعاء GOWA بلا اتصال بعد المرحلة 3

- SHALL لا يبقى أي استدعاء `gowaFetch`/`gowaFetchRaw`/`gowaFetchBinary` في `server/` يعتمد الإعداد العالمي ضمنياً بعد المرحلة 3، عدا مساري الاختبار والترحيل المسميين؛ SHALL يثبت ذلك `grep` في بوابة المرحلة 3 (`grep -rn "gowaFetch" server --include="*.ts"` يُراجع يدوياً سطراً سطراً — الجرد الأساسي 99 استدعاء `gowaFetch` + 1 ‏Raw + 3 ‏Binary في 21 ملفاً، انظر Requirement التوجيه أعلاه) **ممدداً** بـ `grep -rn "device_id = ?" server/db/*-repo.ts` (68 موضعاً — كلها موسومة بـ `connection_id` أو مسجلة كاستثناء) وبـ `grep -rn '\${deviceId}::' src server` (كل مفتاح مركب عارٍ ثلاثي أو مسجل كاستثناء) — لا `gowaFetch` ومفاتيح React Query فقط.
