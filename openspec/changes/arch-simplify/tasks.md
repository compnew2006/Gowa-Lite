# مهام التبسيط المعماري — arch-simplify

> كل مهمة صغيرة قابلة للتحقق، وتنتهي ببوابة المرحلة كاملة.
> البوابة بعد كل مرحلة: `npm run lint` + `npm run build` + `npm test` كاملاً
> (+ فحص الحزمة في المراحل 4–6). لا انتقال قبل نجاح البوابة.
> خط الأساس (المرحلة 0): `proposal.md` — lint ✅ / build ✅ 7.00s /
> test ✅ ‏594/594 (فشل 0، ملغى 0، متخطى 0، 416.4 ث) /
> دخول 58.68 kB خام / 16.81 kB مضغوط / اختبارات 73 ملفاً.

## المرحلة 0 — خط الأساس + المواصفة ✅ (هذه المرحلة)

- [x] 0.1 قراءة الخطة الحاكمة + `operate.md` + `craft-floor.md` + `AGENTS.md`.
- [x] 0.2 `npm ci` على `arch/simplify` من `main@6316657` (Node v24.22.1 / npm 10.9.4).
- [x] 0.3 بوابة خط الأساس: lint + build + `npm test` كاملاً + قياس الحزمة (دخول + مجموع أول تحميل).
- [x] 0.4 التحقق بالـgrep من ادعاءات الخطة وتسجيل [مؤكد]/[مرجح]/[تخمين] لكل منها.
- [x] 0.5 كتابة `proposal.md` + `specs/*` + `tasks.md` (هذا الملف) +
      `docs/superpowers/plans/2026-11-30-arch-simplify.md` + `ARCH-PHASES.md`.

## المرحلة 1 — تنظيف الاعتماديات وتدقيق shared/ ‏(spec: dependencies)

- [x] 1.1 حذف الأسطر الأربعة من `package.json`: `@google/genai`، `motion`،
      `vite-plugin-singlefile`، `autoprefixer`؛ ثم `npm install` لتحديث
      `package-lock.json`؛ تحقق: `grep -rn "genai\|from 'motion'\|singlefile\|autoprefixer" package.json package-lock.json` = صفر.
- [x] 1.2 إضافة `tests/dependency-hygiene.test.ts` (حارس: يفشل إن عاد أي اسم
      من الأسماء الأربعة إلى `package.json`/`package-lock.json` أو ظهر استيراد
      له في `src/` أو `server/` أو `shared/`).
- [x] 1.3 تأكيد بقاء `fflate` (مستخدم `src/lib/media-download.ts:1,291–295`)
      و`compression` (مستخدم `server.ts:4,54`): البناء ينتج chunk
      `message-media-*.js` كسولاً كما قبل.
- [x] 1.4 تدقيق `shared/`: ابحث عن تعريفات `normalize*` / تفكيك أحداث مكررة
      خارج `shared/` (`src/lib/phone.ts` يعيد التصدير أصلاً — تحقق فقط)؛ وحّد
      أي تكرار يُكتشف خلف `shared/` دون تغيير النتائج.
- [x] 1.5 بوابة المرحلة 1 كاملة + تحديث `ARCH-PHASES.md` بالأرقام.

## المرحلة 2 — إنهاء بقايا SQL + تقسيم اختياري للمستودعات ‏(spec: database)

- [x] 2.1 إنشاء `server/db/schedule-ownership-repo.ts` (103 سطور — أصغر وأوضح
      من الإلحاق بـ`lifecycle-repo.ts` ‏688 سطراً) ونقل الاستعلامات الثلاثة
      (`db.prepare` في `record`/`delete`/`transfer`) إليه؛ ونُقلت معها
      استعلامات `queryOne`/`queryAll` الثلاثة الأخرى في الملف نفسه
      (`getScheduleOwnership`/`getScheduleChatJid` + استعلام القائمة
      كـ`listScheduleOwnersByDevice`) حتى لا يبقى SQL فعلي خارج `server/db/`؛
      تصديرها من `server/db.ts` بالتوقيعات نفسها، و`schedule-ownership.ts`
      تعيد تصديرها (مسارات الاستيراد القائمة لم تتغير).
- [x] 2.2 تحقق: `grep -rn "\.prepare(\|queryAll(\|queryOne(" server/services server/routes server/gowa-client.ts server/ws-bridge.ts server.ts` = صفر أسطر (exit 1، بلا مخرجات).
- [x] 2.3 (اختياري) تقسيم `server/db/messages-repo.ts` ‏(1062 سطراً) داخلياً:
      `messages-read-repo.ts` جديد (491 سطراً: watermarks/catchup/presence/
      previews/unread/read-unread) + `messages-repo.ts` ‏(602 سطراً: رسائل/
      تفاعلات + إعادة تصدير المقسوم)؛ `server/db.ts` ما زال المصدِّر،
      والمستوردون الـ30 أنفسهم، ولا استيراد مباشر للملف الجديد خارج `server/db/`.
- [ ] 2.4 (اختياري — مُتروك) تقسيم `server/db/auth-repo.ts` ‏(802 سطر): لم
      يُنفَّذ — تبعية متبادلة عبر الحد المقترح: `createUser` ‏(سطر 575)
      يستدعي `setUserTheme` (نصف التفضيلات) بينما `getSessionUser` يحتاج
      `toPublicUser` + خرائط الأدوار/الأجهزة (نصف المستخدمين)؛ التقسيم كان
      سيفرض استيراداً دائرياً بين الملفين الجديدين أو تعديل منطق `createUser`.
      السلامة أولاً؛ يُعاد النظر فيه مع فصل `setUserTheme` عن الإنشاء.
- [x] 2.5 بوابة المرحلة 2 كاملة + تحديث `ARCH-PHASES.md` بالأرقام.

## المرحلة 3 — حراس المسارات وعزل خدمات الخادم ‏(spec: server)

- [x] 3.1 استخراج حارس سياق الحساب/الحظر المشترك من `server/middleware/auth.ts`
      و`server/services/gowa-guards.ts` وحقنه في موجهات `inbox-*` الستة؛
      تحقق: لا فحص صلاحية بمنطق محلي داخل أي ملف `server/routes/inbox-*.ts`
      (حارس جديد `server/middleware/inbox-guard.ts` ‏164 سطراً؛ grep صفر —
      التفاصيل في `ARCH-PHASES.md` سجل المرحلة 3). ‏(3.0: نُقل SQL
      التحليلات السبع إلى `server/db/analytics-repo.ts` جديد ‏77 سطراً؛
      صفر SQL مباشر خارج `server/db/` حتى بالصيغة الـgeneric.)
- [x] 3.2 تقسيم `server/services/chat-lifecycle.ts` ‏(1193 سطراً) إلى وحدات
      نطاقية خلف التوقيعات نفسها؛ توحيد سياسة الرجوع الآمن (أرشفة/تثبيت) في
      دالة مساعدة واحدة (`server/services/chat-state-sync.ts`).
- [x] 3.3 تقسيم `server/services/unified-chats-service.ts` ‏(920 سطراً):
      فصل بناء القائمة/البحث عن الإثراء وحساب غير المقروء؛ و`chat-sync.ts`
      ما زال واجهة المزامنة الوحيدة مع البوابة.
- [x] 3.4 ترحيل تجميع `Map` المحلي من `server/routes/inbox-chats.ts:62,82,103`
      إلى خدمات بحدود سعة ومهلة؛ اختصار `inbox-messages.ts` ‏(764 ← 297)
      و`groups.ts` ‏(747 ← 430) إلى موجهات رفيعة (هدف: لا ملف مسارات
      `inbox-*` فوق ~400 سطر — تحقق: الأكبر `inbox-schedules.ts` ‏386؛
      `groups.ts` ‏430 خارج `inbox-*` فسُجّل كحجم نهائي في `ARCH-PHASES.md`).
- [x] 3.5 بوابة المرحلة 3 كاملة + تحديث `ARCH-PHASES.md` بالأرقام.

## المرحلة 4 — منسّق البث الموحد وتقسيم الجسر ‏(spec: frontend)

- [x] 4.1 إنشاء `src/lib/live-coordinator.ts` ونقل اشتراك WS وترقيعات React Query
      إليه من `src/components/layout/app-shell.tsx`؛ الغلاف يشترك في المنسّق فقط.
      (214 سطراً — نقل حرفي موثَّق بالمطابقة بايتاً بايتاً؛ `app-shell.tsx` ‏616 ← 450.)
- [x] 4.2 تحقق: مشترك WS واحد — `grep -rn "wsClient.subscribe\|addEventListener('message'" src`
      يعيد المنسّق فقط؛ و`grep -rn "new WebSocket" src` يعيد `src/lib/ws.ts:82` فقط.
      (النتيجة حرفياً: النمط الأول صفر أسطر exit 1 — لا طريقة `wsClient.subscribe` أصلاً؛ الفحص الحقيقي: `onWsBatch` مشترك واحد = المنسّق `live-coordinator.ts:212`.)
- [x] 4.3 تقسيم `server/ws-bridge.ts` ‏(969 سطراً) إلى (اتصال/جلسات) +
      (توجيه أحداث) + (بث حالات) دون تغيير أسماء الأحداث أو حمولاتها.
      (واجهة 131 سطراً + `tickets.ts` ‏(40) + `event-routing.ts` ‏(268) + `client-hub.ts` ‏(394) + `upstream-relay.ts` ‏(356).)
- [x] 4.4 قياس الحزمة: ملف الدخول ≤ 120 kB خام / ≤ 40 kB مضغوط + تسجيل رقم
      المراقبة (مجموع أول تحميل؛ خط الأساس 679.17 / 199.30 kB).
      (الدخول 58.39 / 16.77 kB ✅؛ أول تحميل 679.14 / 199.33 kB.)
- [x] 4.5 بوابة المرحلة 4 كاملة + تحديث `ARCH-PHASES.md` بالأرقام.
      (lint ✅ / build ✅ 7.71s / test ✅ 597/597 — تشغيل أول 596/597 بتراجع حقيقي واحد أُصلح داخل المرحلة؛ تشغيل ثانٍ 597/597.)

## المرحلة 5 — توحيد منطق المحادثات وتبسيط العارض ‏(spec: chat-ui)

- [x] 5.1 تحقق أولاً: `use-inbox-controller.ts` موجود ومستخدم مرتين في
      `src/pages/chats.tsx:82,217` — لا إعادة بناء للخطاف؛ سجّل أي تكرار
      متبقٍّ بين العرضين في `ARCH-PHASES.md` قبل توحيده.
- [x] 5.2 تقسيم `src/features/chat/chat-list.tsx` ‏(1309 سطراً) إلى صف +
      أدوات/تبويبات + إجراءات جماعية خلف نفس الخصائص والبنية الظاهرية.
- [x] 5.3 تقسيم `src/features/chat/message-view.tsx` ‏(1075 سطراً): نقل ما تبقى
      من منطق مضمّن إلى `use-message-history.ts` و`use-message-timeline-scroll.ts`
      وخطاف إجراءات الرسائل والحوارات المنفصلة.
- [x] 5.4 تحقق سلوكي: الجلب التلقائي عند فتح محادثة بلا رسائل + التحديث
      التفاؤلي + منع كتابة نتائج «تحميل المزيد» القديمة (اختبارات
      `empty-conversation` و`timeline-scroll-stability` و`live-query-sync`).
- [x] 5.5 بوابة المرحلة 5 كاملة + فحص الحزمة + تحديث `ARCH-PHASES.md`.

## المرحلة 6 — الشاشات الإدارية والمراجعة النهائية ‏(spec: admin-screens)

- [x] 6.1 فصل حوارات `src/pages/users.tsx` ‏(359 سطراً) إلى ملفات حوار مستقلة.
      (الحوارات كانت مفصولة أصلاً في `src/features/users/user-dialogs.tsx`
      ‏(629) — فُصل هو إلى 5 ملفات حوار + ملف أنواع + واجهة 35 سطراً؛
      `users.tsx` لم يُلمس؛ `roles.tsx` لم يُلمس.)
- [x] 6.2 تبسيط `src/pages/account.tsx` ‏(693 ← 260) و`src/pages/scheduled.tsx`
      ‏(759 ← 379) و`src/pages/misc.tsx` ‏(725 ← 533) باستخراج الألواح والمحددات المشتركة.
      (لوحات المجدولات في `src/features/schedules/` ولوحات المتنوعات في
      `src/features/misc/` — بيوتهما القائمة — ولوحات الحساب في
      `src/features/accounts/`؛ نموذج الاكتشاف بقي في `misc.tsx` لشرط
      الـ`<select>` الوحيد في الحارس.)
- [x] 6.3 تبسيط `src/features/groups/group-workspace-panel.tsx` ‏(891 ← 533).
      (3 لوحات: نظرة عامة/مشاركون/إعدادات؛ الطفرات والـtoasts بقيت في المنسّق.)
- [x] 6.4 تطبيق impeccable (Operate + craft-floor) على أي تعديل واجهة هنا.
      (نقل حرفي بلا تغيير بصري؛ الكاشف `[]`؛ فحص صفر-بصري 273/273 سلسلة className.)
- [x] 6.5 تسليم قائمة فحص التحقق البصري الحي (24 حالة، عربي/إنجليزي،
      390px/1440px، تركيز/أسهم/`Escape`/مقسّم/`prefers-reduced-motion`) —
      `docs/superpowers/plans/2026-11-30-arch-simplify-visual-checklist.md`؛
      التنفيذ الحي من الوكيل الأب؛ الحالة «جاهز للتحقق الحي» حتى يتم.
- [x] 6.6 بوابة المرحلة 6 كاملة + تحديث `ARCH-PHASES.md` وإغلاق المبادرة.
      (lint ✅ / build ✅ 2.37s / test ✅ 597/597 من التشغيل الأول؛ دخول
      58.39 / 16.78 kB؛ المبادرة مغلقة — المراحل 0–6 مكتملة.)
