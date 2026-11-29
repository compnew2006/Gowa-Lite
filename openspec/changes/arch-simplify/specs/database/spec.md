# database — دلتا المواصفة

المرحلة 2. الأساس: `server/db.ts` ‏182 سطراً — واجهة توافق قائمة [مؤكد]؛
`server/db/*` ‏14 ملفاً / 5,172 سطراً؛ 30 ملفاً تستورد الواجهة [مؤكد].

## MODIFIED

### Requirement: نقل آخر مواقع SQL المباشر خارج المستودعات

- SHALL تُنقل الاستعلامات المباشرة الثلاثة في
  `server/services/schedule-ownership.ts:52,78,91` (كلها `db.prepare(...)`
  على جدول `schedule_ownership`) إلى مستودع نطاقي (جديد `server/db/schedule-ownership-repo.ts`
  أو ملحق بـ`server/db/lifecycle-repo.ts` ‏688 سطراً — يختار المنفذ الأصغر حجماً)،
  وتُصدَّر عبر `server/db.ts` دون تغيير التوقيعات التي يستخدمها المستدعون.
- SHALL يبقى `withImmediateTransaction` مستورداً من الواجهة (استخدامه في
  `chat-lifecycle.ts` مشروع ولا يُعد SQL مباشراً).

#### Scenario: صفر SQL خارج server/db/

- Given نُقلت المواقع الثلاثة
- When يُشغَّل `grep -rn "\.prepare(\|queryAll(\|queryOne(" server/services server/routes server/gowa-client.ts server/ws-bridge.ts server.ts`
- Then النتيجة صفر أسطر

### Requirement: تقسيم اختياري لأكبر مستودعين خلف الواجهة (لا تغيير في العقود)

- SHALL يجوز تقسيم `server/db/messages-repo.ts` ‏(1062 سطراً) إلى
  (رسائل/تفاعلات) + (حالات قراءة/علامات مائية) و`server/db/auth-repo.ts`
  ‏(802 سطر) إلى (مستخدمون/أدوار) + (جلسات/تفضيلات)، بشرط أن يبقى
  `server/db.ts` المصدِّر الوحيد وأن تمر كل الاختبارات دون تعديل توقعاتها.
- SHALL يكون التقسيم داخلياً فقط: لا ملف خارج `server/db/` يستورد ملفاً
  داخلياً مباشرةً؛ الاستيراد دائماً من `server/db.ts`.

#### Scenario: الواجهة ثابتة

- Given قُسِّم `messages-repo.ts`
- When يُقارَن `grep -rn "from.*\.\./db\.ts\|from.*\./db\.ts" server` قبل/بعد
- Then قائمة المستوردين الـ30 نفسها، ولا استيراد مباشر لملف داخلي جديد

## REMOVED

### Requirement: لا شيء يُحذف من طبقة قاعدة البيانات في هذه المرحلة

- SHALL لا تُحذف أي دالة مصدَّرة من `server/db.ts`؛ أي دالة بلا مستدعين تُسجَّل
  في `ARCH-PHASES.md` كمرشح حذف لاحق فقط، ولا تُحذف قبل مراجعة الاختبارات.
