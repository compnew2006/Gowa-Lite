# client — دلتا المواصفة: عميل GOWA لكل اتصال

الأساس: `server/gowa-client.ts` (680 سطراً) — `gowaFetch` يقبل `configOverride` (`:268–275`)، بينما `gowaFetchRaw` (`:379`) و`gowaFetchBinary` (`:410`) يستدعيان `resolveSafeGowaConfig()` بلا تجاوز؛ `resolveSafeGowaConfig` يقرأ الإعداد العالمي (`:206–219`)؛ `validateGowaUrl` (`:149–186`)؛ `probeGowa` (`:558–585`)؛ مهلة 15 ثانية و16 MB للـ JSON و64 MB للأصول (`:232,234`).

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

- SHALL يُحدَّث كل موضع يستدعي `gowaFetch` بلا `configOverride` في `server/routes/devices.ts` و`server/routes/account.ts` و`server/routes/inbox-*.ts` و`server/routes/misc.ts` و`server/routes/schedules.ts` و`server/services/business-hours-service.ts` و`server/services/unified-chats-fetch.ts` و`server/services/inbox-message-*.ts` ليمرر `configOverride` من `resolveDeviceConnection` (انظر `specs/binding/spec.md`)؛ SHALL يُستثنى فقط مسار اختبار اتصال مرشح (يستخدم قيمه المرشحة مباشرة) ومسار الترحيل.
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

- SHALL لا يبقى أي استدعاء `gowaFetch`/`gowaFetchRaw`/`gowaFetchBinary` في `server/` يعتمد الإعداد العالمي ضمنياً بعد المرحلة 3، عدا مساري الاختبار والترحيل المسميين؛ SHALL يثبت ذلك `grep` في بوابة المرحلة 3 (`grep -rn "gowaFetch" server --include="*.ts"` يُراجع يدوياً سطراً سطراً).
