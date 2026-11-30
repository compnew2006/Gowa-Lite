# ws — دلتا المواصفة: البث المباشر والويب هوك لكل اتصال

الأساس: `server/ws-bridge.ts` (واجهة 131 سطراً) + `server/ws-bridge/upstream-relay.ts` (356 سطراً: `upstreamSockets: Map<string, WebSocket>` مفتاحها `deviceId`، مصالحة كل 15 ثانية عبر tick في `server/ws-bridge/client-hub.ts:151–154`، backoff إعادة اتصال 10 ثوانٍ `:331–339`) + `server/ws-bridge/event-routing.ts` (`findEventDevice` بالـ `session_id`/JID `:24–32`، `buildUpstreamWsTarget` من إعداد عالمي `:225–261`) + `server/routes/gowa-webhook.ts` (سر HMAC واحد `GOWA_WEBHOOK_SECRET`، مسار واحد، تحقق قبل المعالجة `:22–44`).

## ADDED

### Requirement: سجل مرحّلات لكل اتصال

- SHALL يصبح `UpstreamRelay` سجلاً: `Map<connectionId, PerConnectionRelay>`، كل مرحّل فرعي يملك `upstreamSockets: Map<deviceId, WebSocket>` و`upstreamDevices: GowaDevice[]` و`reconnectTimers` و`recentMessages` الخاصة به؛ SHALL تبقى الواجهة العامة `GowaWsBridge` (`reconcileUpstreams`/`resetAndReconnect`/`relayScopedEvent`/`resolveWebhookDevice`/`getDeviceOwnJid`) كما هي للمستدعين، مع إضافة `resetConnection(connectionId)` و`reconcileConnection(connectionId)`.
- SHALL تُصالح كل مرحّل فرعي اتصاله مستقلاً كل 15 ثانية (نفس Tick الحالي، يُستدعى لكل اتصال مفعّل)؛ SHALL يتوقف tick اتصال معطّل أو محذوف تماماً (لا sockets ولا طلبات `/devices` له).
- SHALL يُبنى هدف كل socket من إعداد **اتصاله** (`buildUpstreamWsTarget(connectionConfig, deviceId)`)؛ SHALL تُفتح sockets بعدد الأجهزة × الاتصالات المفعّلة فقط.
- SHALL يصبح مفتاح إزالة التكرار `${connectionId}::${deviceId}::${chatJid}::${messageId}` بدل `${deviceId}::${chatJid}::${id}` (`upstream-relay.ts:146–157` نمطاً).

#### Scenario: سقوط اتصال لا يمس الآخر

- Given اتصالان A وB متصلان، وينقطع B (socket يُغلق + `/devices` يفشل)
- When تمر 30 ثانية
- Then sockets أجهزة A ما زالت مفتوحة وتستقبل الأحداث، وB في backoff مستقل، ولا يُعاد فتح A

### Requirement: إسناد الحدث بسياق الاتصال دائماً

- SHALL تحمل كل أحداث الـ socket المصدر `connection_id` من الـ relay الفرعي الذي استقبلها (لا يُستدل من الحمولة أبداً)؛ SHALL تُرفق `connection_id` بكل بث `MESSAGE`/`MESSAGE_RECEIVED`/دورة حياة يصل الواجهة.
- SHALL يأخذ `findEventDevice` معامل `connectionId` اختيارياً: إن أُعطي، يُطابق داخل أجهزة ذلك الاتصال فقط؛ وإن لم يُعطَ (مسار قديم)، يُطابق داخل كل الاتصالات ويعيد `undefined` عند وجود مرشحين (لا تخمين) — نفس قاعدة `candidates.length === 1` القائمة.
- SHALL تُحدَّث `shouldDeliverWsEventToUser` لتتحقق من `hasDeviceAccess` بمفتاح `(connection_id, device_id)`؛ SHALL تُصفّى `LIST_DEVICES` لكل مستخدم بالأجهزة المسموحة **لكل اتصال** مع إرفاق `connection_id` بكل جهاز في النتيجة.

#### Scenario: حدث متقاطع

- Given جهاز `d1` على A وB، وحدث MESSAGE وارد من socket اتصال B
- When يُبث الحدث
- Then يصل للمتصفح موسوماً `connection_id=B` و`device_id=d1`، ويُصحَّح كاش محادثة B فقط

### Requirement: ويب هوك لكل اتصال

- SHALL يُضاف مسار `POST /api/webhooks/gowa/:connectionId` (إلى جانب المسار القديم)؛ SHALL يُتحقق من التوقيع `X-Hub-Signature-256` بسر **ذلك الاتصال** (`webhook_secret_enc` مفكوكاً) بـ `timingSafeEqual` قبل أي معالجة؛ SHALL يُسند الجهاز داخل أجهزة ذلك الاتصال فقط عبر `findEventDevice(..., connectionId)`.
- SHALL يبقى المسار القديم `POST /api/webhooks/gowa` يعمل ويُسند للاتصال المُرحَّل الأول بسر البيئة `GOWA_WEBHOOK_SECRET` (توافق)؛ SHALL يُوسم deprecated في تعليق الكود وفي `docs/`؛ SHALL يُسجَّل تحذير عند بدء التشغيل إن كان المسار القديم مستخدماً بلا سر.
- SHALL يرفض مسار اتصالٍ بلا سر محفوظ (`webhook_secret_enc` فارغ) بـ `401` مع رسالة سجل توضح أن الويب هوك معطّل لذلك الاتصال (لا 404 مضللاً).

#### Scenario: توقيع متقاطع

- Given حدث موقّع بسر B على مسار A
- When يُستدعى `/api/webhooks/gowa/A`
- Then `401 INVALID_SIGNATURE` ولا يُبث أي حدث

### Requirement: حالة الجسر لكل اتصال

- SHALL يحمل إطار `BRIDGE_STATUS` (`server/ws-bridge/client-hub.ts:129–131`) قائمة `upstream_connections: [{connection_id, connection_name, status, upstream_devices: string[]}]` بدل `upstream_devices` العارية وحدها؛ SHALL يبقى حقل `upstream_devices` القديم للتوافق خلال مرحلة واحدة ثم يُزال في تنظيف لاحق مسجل.
- SHALL تُبث حالة اتصال جديد (`GATEWAY_STATUS_UPDATED`، بنفس عقد البث القائم) عند تغيّر حالة أي اتصال، لتحدّث الواجهة دون إعادة تحميل.

## MODIFIED

### Requirement: `resetAndReconnect` يصبح محصوراً

- SHALL يستدعي حفظ/تعديل اتصالٍ واحد `resetConnection(connectionId)` فقط — لا الإغلاق العالمي؛ SHALL يبقى `resetAndReconnect()` (العالمي) لبدء التشغيل ولتغييرات السجل الكلية (حذف اتصال) فقط؛ SHALL يُحدَّث كل مستدعٍ حالي (`server/routes/auth.ts:613` و`:149`، `server/routes/devices.ts:175,223`) ليستخدم المحصور حيث يخص اتصالاً واحداً.
- SHALL تُحدَّث `resolveWebhookDevice(source, sessionId)` لتقبل `connectionId?` اختيارياً وتُمرره لـ `findEventDevice`.

## REMOVED

### Requirement: لا مصالحة عالمية واحدة

- SHALL لا تبقى مصالحة واحدة تجلب `/devices` من إعداد عالمي بعد المرحلة 4؛ SHALL يُحذف استدعاء `getGowaConfig()` من `server/ws-bridge/upstream-relay.ts` (`:191,252`) ويُستبدل بقراءة إعداد الاتصال الفرعي.
