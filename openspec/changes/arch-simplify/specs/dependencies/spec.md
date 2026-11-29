# dependencies — دلتا المواصفة

المرحلة 1. الأساس: `package.json` على `main@6316657`؛ التحقق بالـgrep [مؤكد].

## ADDED

### Requirement: حارس اختبار يمنع عودة الحزم المحذوفة

- SHALL يضيف المشروع اختبار `tests/dependency-hygiene.test.ts` يقرأ
  `package.json` و`package-lock.json` ويفشل عند وجود أي من الأسماء الأربعة:
  `@google/genai`، `motion`، `vite-plugin-singlefile`، `autoprefixer`.
- SHALL يفشل الاختبار أيضاً عند ظهور استيراد جديد لأي منها في `src/` أو
  `server/` أو `shared/`.
- SHALL يُوثَّق الحارس في `ARCH-PHASES.md` كشرط على تحديثات الاعتماديات المستقبلية.

#### Scenario: عودة حزمة عبر تحديث اعتماديات

- Given أُعيدت `@google/genai` إلى `package.json` في تحديث لاحق
- When يُشغَّل `npm test`
- Then يفشل `tests/dependency-hygiene.test.ts` باسم الحزمة العائدة

## REMOVED

### Requirement: حذف الحزم الأربع غير المستخدمة

- SHALL تُحذف من `package.json` (ومن `package-lock.json` عبر `npm install`
  بعد الحذف): `@google/genai` ‏^2.4.0، `motion` ‏^12.23.24،
  `vite-plugin-singlefile` ‏^2.3.4، `autoprefixer` ‏^10.4.21.
- SHALL يبقى `fflate` ‏^0.8.3 (مستخدم في `src/lib/media-download.ts:1,291–295`)
  ويبقى `compression` ‏^1.8.2 (مستخدم في `server.ts:4,54`) — مكتبتان مختلفتان
  ولا تُحذف أي منهما.

#### Scenario: حذف نظيف

- Given لا استيراد لأي من الأربع في كل الريبو (grep [مؤكد])
- When تُحذف وتُعاد بوابة التحقق كاملة
- Then ينجح `lint` و`build` و`npm test`، ولا يتغير أي سلوك ظاهري

## MODIFIED

### Requirement: تدقيق طبقة shared/ ضد التكرار المتبقي

- SHALL يُراجَع كل من `shared/whatsapp-identity.ts` و`shared/gowa-payload.ts`
  و`shared/presence.ts` و`src/lib/phone.ts` و`src/lib/events.ts` (322 سطراً)
  للتأكد من عدم وجود نسخة محلية مكررة من التطبيع أو تفكيك الأحداث خارج
  `shared/`؛ وأي تكرار يُوحَّد خلف `shared/` دون تغيير النتائج.
- SHALL تبقى عقود `shared/` متوافقة (لا تغيير في توقيعات الدوال المصدَّرة).

#### Scenario: لا تكرار متبقٍّ

- Given `src/lib/phone.ts:3–7` يعيد التصدير من `shared/whatsapp-identity.ts`
- When يُبحث عن تعريفات `normalize*` خارج `shared/` و`server/db/chat-states-repo.ts`
  (تطبيع خاص بالنطاق مسموح)
- Then لا يوجد تعريف مكرر لتطبيع البحث/الهوية/الأرقام العربية
