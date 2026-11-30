# frontend — دلتا المواصفة

المرحلة 4. الأساس: `src/api/client.ts` ‏17 سطراً — واجهة توافق قائمة [مؤكد]؛
مشترك WS واحد في `app-shell.tsx` [مؤكد]؛ منشئ `WebSocket` واحد في `src/lib/ws.ts:82`.

## ADDED

### Requirement: منسّق بث مباشر مستقل

- SHALL يُستخرج اشتراك WS وتطبيق ترقيعات React Query من
  `src/components/layout/app-shell.tsx` إلى وحدة جديدة
  `src/lib/live-coordinator.ts` (تستخدم `syncLiveQueryCache` /
  `syncLiveQueryBatch` من `src/lib/live-query-sync.ts` ‏268 سطراً)، ويشترك
  الغلاف في المنسّق بدل الاشتراك المباشر في `wsClient`.
- SHALL يبقى مشترك واحد فقط: أي `onWsBatch` جديد في `src/` يجعل المراجعة تفشل
  (يُفحص بالـgrep في مهمة الإغلاق). تصحيح 2026-11-30: الصياغة الأصلية
  (`wsClient.subscribe`/`addEventListener('message')`) لا تطابق أي سطر في
  `src/` — الاشتراك الحقيقي عبر `onWsBatch`/`onWsEvent` في `src/lib/events.ts`.
- SHALL تُحفَظ سياسة «ترقيع انتقائي دون إبطال شامل لقائمة المحادثات» كما هي
  (انظر `src/lib/live-query-sync.ts:73,82`).

#### Scenario: تحديث لحظي واحد لا مزدوج

- Given وصل حدث `MESSAGE_RECEIVED`
- When يُراقَب عدد مرات ترقيع ذاكرة `unified-chats`
- Then ترقيع واحد فقط (لا تحديث مزدوج بين الغلاف وصفحة المحادثات)

## MODIFIED

### Requirement: تقسيم جسر WebSocket في الخادم

- SHALL يُقسَّم `server/ws-bridge.ts` ‏(969 سطراً) إلى (اتصال/جلسات) +
  (توجيه أحداث) + (بث الحالات)، خلف نفس عقد الأحداث في `src/lib/events.ts`
  (أنواع `WsEventCode`)؛ لا تغيير في أسماء الأحداث أو حمولاتها.
- SHALL يبقى ربط الاتصالات الحية بجلسة HTTP وقبول الأحداث بحساب GOWA
  معرَّف كما هو (انظر `AGENTS.md` — قواعد الرسائل والوصول).

### Requirement: فحص الحزمة بعد كل تعديل واجهة

- SHALL يُقاس ملف الدخول `dist/assets/index-*.js` (خام + gzip) بعد كل تعديل
  في هذه المرحلة ويُسجَّل في `ARCH-PHASES.md`؛ البوابة ≤ 120 kB خام و ≤ 40 kB
  مضغوط (تعريف «ملف الدخول»، انظر تحدي المجلس رقم 2 في `proposal.md`).
- SHALL يُسجَّل أيضاً رقم المراقبة: مجموع كل ما يرجع إليه `dist/index.html`
  (خط الأساس: 679.17 kB خام / 199.30 kB مضغوط) دون أن يوقف المرحلة.

## RENAMED

### Requirement: لا إعادة تسمية لعقود API في هذه المرحلة

- SHALL تبقى `src/api/client.ts` و`src/api/types.ts` نقطتي الاستيراد؛
  `src/api/requests/*` ‏(15 ملفاً) و`src/api/contracts/*` ‏(11 ملفاً) موجودة
  أصلاً ولا تُعاد تسميتها.
