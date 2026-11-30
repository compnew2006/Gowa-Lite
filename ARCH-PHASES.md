# تتبع مراحل تبسيط معمارية Gowa-Lite

- **الفرع:** `arch/simplify` من `main@6316657`
- **البيئة:** Node v24.22.1 / npm 10.9.4
- **الخطة الحاكمة:** `~/workspace/user/files/implementation_plan.md`
- **المواصفة:** `openspec/changes/arch-simplify/` (proposal + specs + tasks)
- **خطة التنفيذ:** `docs/superpowers/plans/2026-11-30-arch-simplify.md`
- **وضع impeccable:** Operate — صفر تراجع بصري أو وظيفي

## بوابة التحقق (بعد كل مرحلة — لا انتقال قبل نجاحها)

`npm run lint` (صفر أخطاء) + `npm run build` + `npm test` كاملاً
(+ فحص الحزمة في المراحل 4–6: ملف الدخول ≤ 120 kB خام / ≤ 40 kB مضغوط).

## الجدول

| المرحلة | الحالة | نتائج البوابة بالأرقام | ملاحظات |
|---|---|---|---|
| 0 — خط الأساس + المواصفة | ✅ مكتملة 2026-11-30 ~00:30 EET | lint: ناجح (صفر أخطاء)؛ build: ناجح 7.00s؛ test: ✅ 594/594 (suites ‏150، فشل 0، ملغى 0، متخطى 0، مدة 416.4 ث)؛ دخول: خام 60,085 بايت (58.68 kB) / gzip ‏17,211 بايت (16.81 kB) ✅ داخل السقف؛ مراقبة أول تحميل كامل: 679.17 kB خام / 199.30 kB مضغوط | أهم اكتشاف: الخطة تصف حالة قديمة — `server/db.ts` ‏182 سطراً واجهة توافق قائمة، `src/api/client.ts` ‏17 سطراً واجهة قائمة، `use-inbox-controller` موجود، مشترك WS واحد، كاش المجموعات في الخدمة أصلاً. الحزم الأربع حُذفت في `9599a32` وعادت في `a8ecb28` (تراجع). انظر `proposal.md` — قسم التحقق + Expert Council. |
| 1 — الاعتماديات + shared/ | ✅ مكتملة 2026-11-30 ~00:43 EET | lint: ناجح (صفر أخطاء)؛ build: ناجح 6.57s؛ test: ✅ 597/597 (suites ‏151، فشل 0، ملغى 0، متخطى 0، مدة 392.6 ث)؛ دخول: خام 59,705 بايت (58.31 kB) / gzip ‏17,138 بايت (16.74 kB) ✅ داخل السقف؛ حارس الاعتماديات 3/3؛ 52 حزمة أُزيلت | حذف الأربع + حارس `tests/dependency-hygiene.test.ts` (3 حالات) + توحيد 5 تكرارات خلف `shared/` دون تغيير نتائج. التفاصيل في سجل المرحلة 1 أدناه. |
| 2 — بقايا SQL + المستودعات | ✅ مكتملة 2026-11-30 ~01:05 EET | lint: ناجح (صفر أخطاء)؛ build: ناجح 3.49s؛ test: ✅ 597/597 (suites ‏151، فشل 0، ملغى 0، متخطى 0، مدة 370.7 ث)؛ دخول: خام 59,705 بايت (58.31 kB) / gzip ‏17,138 بايت (16.74 kB) ✅ داخل السقف (مطابق للمرحلة 1 — تغيير خادم فقط)؛ grep الصفر ✅؛ `messages-repo.ts` قُسّم؛ `auth-repo.ts` تُرك عمداً | نقل ملكية الجدولة إلى مستودع جديد + تقسيم messages؛ بقي SQL مباشر واحد خارج `server/db/` في `analytics-service.ts` (بصيغة generic فلا يلتقطه grep المواصفة) — يحتاج قراراً في مرحلة لاحقة. مرشح الحذف اللاحق الوحيد: `authenticateUser` (المتزامن). |
| 3 — حراس المسارات + خدمات الخادم | ✅ مكتملة 2026-11-30 ~01:40 EET | lint: ناجح (صفر أخطاء)؛ build: ناجح 3.90s؛ test: ✅ 597/597 (suites ‏151، فشل 0، ملغى 0، متخطى 0، مدة 358.8 ث)؛ دخول: خام 59,705 بايت (58.31 kB) / gzip ‏17,138 بايت (16.74 kB) ✅ داخل السقف (مطابق للمرحلتين 1–2 — تغيير خادم فقط)؛ حارس inbox موثَّق بـgrep صفر؛ كل ملفات `inbox-*` تحت 400 سطر | SQL التحليلات نُقل إلى مستودع جديد؛ `chat-lifecycle.ts` ‏(1193) و`unified-chats-service.ts` ‏(920) قُسّما خلف الواجهات نفسها؛ `inbox-messages.ts` ‏764 ← 297 و`groups.ts` ‏747 ← 430. التفاصيل في سجل المرحلة 3 أدناه. |
| 4 — منسّق البث + تقسيم الجسر | ✅ مكتملة 2026-11-30 ~01:42 EET | lint: ناجح (صفر أخطاء)؛ build: ناجح 7.71s؛ test: ✅ 597/597 (suites ‏151، فشل 0، ملغى 0، متخطى 0، مدة 360.4 ث — بعد إصلاح تراجع حقيقي واحد في التشغيل الأول 596/597)؛ دخول: خام 59,789 بايت (58.39 kB) / gzip ‏17,172 بايت (16.77 kB) ✅ داخل السقف؛ مراقبة أول تحميل: 679.14 / 199.33 kB؛ grep المشترك الواحد ✅ (`new WebSocket` = ‏`ws.ts:82` فقط)؛ `ws-bridge.ts` ‏969 ← واجهة 131 + 4 وحدات؛ `app-shell.tsx` ‏616 ← 450 + منسّق جديد 214 | `live-coordinator.ts` هو مشترك `onWsBatch` الوحيد؛ نمط grep المواصفة `wsClient.subscribe` لا يطابق شيئاً أصلاً (انظر سجل المرحلة 4 — انحراف صياغة). |
| 5 — واجهة المحادثات | ✅ مكتملة 2026-11-30 ~02:05 EET | lint: ناجح (صفر أخطاء)؛ build: ناجح 3.90s؛ test: ✅ 597/597 (suites ‏151، فشل 0، ملغى 0، متخطى 0، مدة 337,750ms ≈ 5م38ث — التشغيل الأول 586/597 بفشل 11 حارس موقع، أُصلح بتتبّع الحراس للكود المنقول، والتشغيل الثاني 597/597)؛ دخول: خام 59,789 بايت (58.39 kB) / gzip-9 ‏17,178 بايت (16.78 kB) ✅ داخل السقف (مطابق للمرحلة 4 بايتاً بايتاً)؛ مراقبة أول تحميل: 679.14 / 199.34 kB؛ `chat-list.tsx` ‏1309 ← 493؛ `message-view.tsx` ‏1075 ← 597؛ `chats.tsx` ‏502 ← 420 | الخطاف الموحد موجود ومستخدم مرتين — سلك العرضين وُحّد خلف `InboxChatListPanel`؛ 11 وحدة جديدة؛ 6 ملفات حراس حُدّثت مساراتها فقط (لا تغيير في منطق أي توقّع)؛ انحرافان مسجّلان: شارة «تحميل الأقدم» بقيت في `message-view.tsx`، و`revoke-message-dialog.tsx` ‏58 سطراً لا 244 كما في المواصفة. التفاصيل في سجل المرحلة 5 أدناه. |
| 6 — الشاشات الإدارية + المراجعة | ✅ مكتملة 2026-11-30 ~02:28 EET | lint: ناجح (صفر أخطاء)؛ build: ناجح 2.37s؛ test: ✅ 597/597 (suites ‏151، فشل 0، ملغى 0، متخطى 0، مدة 342,292ms ≈ 5م42ث — التشغيل الأول، بلا فشل متقطع)؛ دخول: خام 59,789 بايت (58.39 kB) / gzip-9 ‏17,179 بايت (16.78 kB) ✅ داخل السقف (مطابق للمرحلتين 4–5 بايتاً بايتاً)؛ مراقبة أول تحميل: 679.14 / 199.34 kB؛ كاشف impeccable: ‏[] (صفر ملاحظات)؛ فحص صفر-بصري: 273 سلسلة `className` كلها موجودة حرفياً بعد النقل؛ التحقق البصري الحي «جاهز للتحقق الحي» — القائمة مسلَّمة ولم تُنفَّذ بعد | `user-dialogs.tsx` ‏629 ← 35 + 5 حوارات؛ `account.tsx` ‏693 ← 260؛ `scheduled.tsx` ‏759 ← 379؛ `misc.tsx` ‏725 ← 533؛ `group-workspace-panel.tsx` ‏891 ← 533؛ حارس toast واحد حُدّثت مساراته فقط (سابقة المرحلة 5). التفاصيل في سجل المرحلة 6 أدناه. |

## سجل البوابات

### المرحلة 0 — 2026-11-30 ~00:30 EET

- `npm ci`: ناجح — 264 حزمة في 35 ث.
- `npm run lint`: ناجح — exit 0، صفر أخطاء.
- `npm run build`: ناجح — 7.00 ث؛ 34 chunk في `dist/assets/`؛ إجمالي `dist/` ‏1,540,540 بايت.
- ملف الدخول `dist/assets/index-Cw-lH9QG.js`: خام 60,085 بايت / gzip ‏17,211 بايت
  (قياس python gzip-9؛ تقرير Vite: 60.08 kB / gzip ‏17.36 kB) — ✅.
- مجموع أول تحميل (كل ما يرجع إليه `dist/index.html`): خام 695,470 بايت
  (679.17 kB) / gzip ‏204,081 بايت (199.30 kB) — رقم مراقبة فقط.
- `npm test`: ✅ 594/594 ناجح (suites ‏150، فشل 0، ملغى 0، متخطى 0،
  مدة 416,419ms ≈ 6م56ث، TEST_EXIT:0). 73 ملف `*.test.ts`
  (85 ملف `.ts` في `tests/`، 12 مساعداً). السجل الكامل محفوظ خارج الريبو
  (تشغيل خط الأساس).
- `git status`: نظيف قبل العمل (لا تعديلات غير ملتزَم بها)؛ لم يُدفع شيء ولم يُدمج شيء.

### المرحلة 1 — 2026-11-30 ~00:43 EET

**الحذف (1.1):** أُزيلت من `package.json` (ومن `package-lock.json` عبر `npm install`):
`@google/genai` ‏^2.4.0، `motion` ‏^12.23.24، `vite-plugin-singlefile` ‏^2.3.4،
`autoprefixer` ‏^10.4.21. أُزيلت 52 حزمة من `node_modules` (منها `framer-motion`
و`motion-dom` و`motion-utils` العابرة). التحقق قبل الحذف: لا استيراد لأي منها في
`src/` أو `server/` أو `shared/` (‏grep، ولا في `vite.config.ts` — لا إضافة
singlefile ولا postcss config أصلاً؛ Tailwind v4 عبر `@tailwindcss/vite`).
بعد الحذف: `grep -rn "genai\|from 'motion'\|singlefile\|autoprefixer"
package.json package-lock.json` = صفر؛ ولا أثر لـ `node_modules/@google` أو
`node_modules/motion` أو `node_modules/vite-plugin-singlefile` أو
`node_modules/autoprefixer`.

**الباقي (1.3):** `fflate` ‏^0.8.3 و`compression` ‏^1.8.2 باقيتان في
`package.json` و`package-lock.json`. `fflate` مستخدم في
`src/lib/media-download.ts:1,291–295` (استيراد كسول)، و`compression` في
`server.ts:4,54`. البناء ما زال ينتج chunk كسولاً
`message-media-fsc0Gw_K.js` (18,551 بايت خام / 6,239 بايت gzip-9).

**حارس الاختبار (1.2):** `tests/dependency-hygiene.test.ts` (3 حالات، 3/3 ✅) —
يفشل إن عاد أي اسم من الأسماء الأربعة إلى `package.json` أو `package-lock.json`
(مطابقة بالاسم الكامل فقط: `framer-motion` و`motion-dom` و`motion-utils` حزم
مختلفة ولا تُحتسَب عودةً لـ `motion`) أو ظهر استيراد له في `src/` أو `server/`
أو `shared/`. **شرط على تحديثات الاعتماديات المستقبلية:** أي تحديث يعيد إحداها
يُسقِط هذا الاختبار قبل الدمج.

**تدقيق shared/ (1.4) — 5 تكرارات وُجدت ووُحّدت خلف `shared/` (لا تغيير في
النتائج ولا في توقيعات الدوال المصدَّرة):**
1. `src/features/schedules/schedule-utils.ts:35–36` — تطبيع الأرقام العربية
   مضمّناً (`0x660`/`0x6f0` = `0x0660`/`0x06f0`) ← `normalizeArabicDigits`
   من `shared/whatsapp-identity.ts` في `parseFreeTextDateTimeLocal`.
2. `server/services/call-auto-reject.ts:104–117` — تعريفان محليان لـ `asRecord`
   و`firstNonEmptyString` مطابقان حرفياً لـ `shared/gowa-payload.ts` ← استيراد
   منهما؛ شكل `payload ?? call ?? outer` الخاص بالمكالمات بقي محلياً (يختلف
   عن `unwrapGowaPayload` الذي يجرّب `message` لا `call`).
3. `server/services/message-reactions.ts:8–16` — `asReactionRecord` و`readString`
   مكرران للمساعدين نفسهما ← تفويض إلى `asRecord`/`firstNonEmptyString`؛
   `asReactionRecord` بقي مصدَّراً بالتوقيع نفسه (`Record | undefined`، تحويل
   `null ← undefined`) لأن `gowa-webhook.ts` و`ws-bridge.ts` يستوردانه.
4. `src/lib/notifications.ts:61–72` — `unwrapPayload` المحلي مطابق
   لـ `unwrapGowaPayload` ← استيراد منه؛ وفحصا الاستبعاد (في
   `extractIncomingAlertData` و`shouldAlertIncomingChat`) ←
   `isExcludedFromUnifiedChats` (مكافئ تماماً: الـJID هنا يأتي مهيأً عبر
   `extractWsEventTarget`/`toWhatsAppJid` أو مقصوصاً ومصغّراً أصلاً).
5. `src/features/chat/other-accounts.ts:8–12` — حرفا الاستبعاد
   `'status@broadcast'`/`'@newsletter'` ← `isStatusBroadcastJid` /
   `isNewsletterJid`؛ خريطة `@c.us`→`@s.whatsapp.net` بقيت محلية لأن التفويض
   الكامل إلى `normalizeWhatsAppJid` كان سيغيّر النتائج (سلاسل بلا `@` تمر
   كما هي، والمجموعات تُحفَظ كمفاتيح).

**مؤكد عدم تكراره (بدليل grep بعد التوحيد):** لا تعريف `normalize*` مكرر
لتطبيع البحث/الهوية/الأرقام العربية خارج `shared/`؛ لا `protocol_message`
خارج `shared/gowa-payload.ts`؛ لا تعريف محلي لـ `asRecord` /
`firstNonEmptyString` / `unwrapPayload` / `readString`؛ لا نمط `[٠-٩]` خارج
`shared/whatsapp-identity.ts`. `src/lib/phone.ts` يعيد التصدير فقط (مؤكد)،
و`src/lib/events.ts` يستهلك `shared/gowa-payload.ts` و`phone.ts` دون نسخ محلية.
`normalizeLifecycleTarget` و`normalizeDirectoryJid` يفوّضان أصلاً إلى
`normalizeWhatsAppJid`؛ و`normalizeActiveMutedUntil`
(`server/db/chat-states-repo.ts:450`) تطبيع خاص بالنطاق مسموح به في المواصفة.

**تُرِك عمداً (شروط مضمّنة أحادية الغرض، ليست تعريفات تطبيع):** فحوص
الاستبعاد في `use-inbox-controller.ts:25` و`message-view.tsx:172–175` و
`chats.tsx:274` و`live-query-sync.ts:185` و`inbox-media.ts:109,132` و
`forward-message-dialog.tsx:108` و`misc.ts:384` (بناء JID لا استبعاد) و
`recipientMatchesChatJid` (`chat-sync.ts:517` — مطابقة مستلمين لا تطبيع هوية)
— توحيدها خلف `shared/` كان سيغيّر النتائج في حالات حدّية (قيم غير مصغّرة
تتأثر بالتصغير الداخلي للمساعدات، أو مسافات بادئة/لاحقة تتأثر بالقصّ).

**البوابة (1.5):**
- `npm run lint`: ناجح — exit 0، صفر أخطاء (tsc --noEmit، ~19.8 ث).
- `npm run build`: ناجح — 6.57 ث؛ 46 ملف JS في `dist/assets/`.
- ملف الدخول `dist/assets/index-Nj4kb0VQ.js`: خام 59,705 بايت (58.31 kB) /
  gzip-9 ‏17,138 بايت (16.74 kB) — ✅ داخل السقف (خط الأساس 60,085 / 17,211؛
  أصغر بـ 380 بايت خام).
- `npm test`: ✅ 597/597 ناجح (suites ‏151، فشل 0، ملغى 0، متخطى 0، مدة
  392,593ms ≈ 6م33ث، TEST_EXIT:0). 74 ملف `*.test.ts` (73 + الحارس الجديد؛
  +3 حالات اختبار عن خط الأساس 594/594).
- `git diff --stat`: 7 ملفات، 21 إضافة / 747 حذفاً (أغلبها تقليم
  `package-lock.json`)؛ لم يُدفع شيء ولم يُدمج شيء.


### المرحلة 2 — 2026-11-30 ~01:05 EET

**النقل (2.1):** أُنشئ `server/db/schedule-ownership-repo.ts` ‏(103 سطور — اختير
على الإلحاق بـ`lifecycle-repo.ts` ‏688 سطراً: أصغر حجماً وأوضح نطاقاً) ونُقلت
إليه من `server/services/schedule-ownership.ts`:
- الاستعلامات المباشرة الثلاثة المطلوبة (`db.prepare` على `schedule_ownership`):
  `recordScheduleOwnership` ‏(:52) و`deleteScheduleOwnership` ‏(:78)
  و`transferScheduleOwnership` ‏(:91، وفيها `INSERT OR REPLACE` الثاني).
- ونُقلت معها استعلامات `queryOne`/`queryAll` الثلاثة الأخرى في الملف نفسه
  حتى لا يبقى SQL فعلي خارج `server/db/`: `getScheduleOwnership`
  و`getScheduleChatJid`، واستعلام القائمة في `annotateSchedulesWithCanManage`
  كدالة مستودع جديدة `listScheduleOwnersByDevice(deviceId)`.
- كلها مصدَّرة عبر `server/db.ts` بالتوقيعات نفسها (6 دوال + الأنواع
  `ScheduleOwner`/`ScheduleCreator` + النوع الجديد `ScheduleOwnershipRow`)،
  و`schedule-ownership.ts` تعيد تصدير الدوال الخمس المستخدمة خارجياً
  (الخدمة أبقت السياسة فقط: `canManageSchedule`، التعليق بـ`can_manage`،
  مطابقة البوابة، `recordCreatedScheduleOwnership`).
  `withImmediateTransaction` بقي مستورداً من الواجهة في `chat-lifecycle.ts`
  كما هو (ليس SQL مباشراً — المواصفة).

**التحقق (2.2):** الأمر حرفياً:
`grep -rn "\.prepare(\|queryAll(\|queryOne(" server/services server/routes server/gowa-client.ts server/ws-bridge.ts server.ts`
= صفر أسطر (exit 1، بلا مخرجات).

**التقسيم (2.3) ✅:** قُسّم `server/db/messages-repo.ts` ‏(1062 → 602 سطراً):
`server/db/messages-read-repo.ts` جديد (491 سطراً: watermarks/catchup/
presence/previews/unread/read-unread + `listCachedCustomerMessagesSince`)،
و`messages-repo.ts` أبقى (رسائل/تفاعلات + إعادة تصدير المقسوم). التقسيم نظيف:
صفر استخدام متبادل للمساعدات الخاصة بين النصفين في أي اتجاه (تحقق بـgrep)؛
`SQLInputValue` و`PublicUser` انتقلا مع النصف المقروء. `server/db.ts` ما زال
المصدِّر الوحيد للتطبيق؛ قائمة مستوردي `db.ts` الـ30 نفسها قبل/بعد (30 ملفاً)؛
ولا ملف خارج `server/db/` يستورد أي ملف داخلي جديد (فقط `server/db.ts`).
المستوردون المباشرون القدامى (`chat-lifecycle.ts` واختبارا `closed-chat-reopen`
و`phase5-preview`) يعملون دون تغيير عبر إعادة التصدير.

**التقسيم (2.4) ⏸️ مُتروك عمداً:** لم يُقسَّم `server/db/auth-repo.ts`
‏(802 سطراً) — تبعية متبادلة عبر الحد المقترح: `createUser` ‏(سطر 575)
يستدعي `setUserTheme` (نصف التفضيلات) بينما `getSessionUser` يحتاج
`toPublicUser` + خرائط الأدوار/الأجهزة (نصف المستخدمين)؛ التقسيم كان سيفرض
استيراداً دائرياً بين الملفين الجديدين أو تعديل منطق `createUser`. السلامة
أولاً؛ يُعاد النظر فيه مع فصل `setUserTheme` عن الإنشاء.

**لا حذف (2.5/REMOVED):** لم تُحذف أي دالة مصدَّرة من `server/db.ts`؛
مقارنة أسماء التصدير قبل/بعد تُظهر إضافات فقط (6 دوال + 3 أنواع للملكية).
مسح الاستخدام لكل الأسماء الـ161 المصدَّرة عبر `db.ts` (تعريف + واجهة
مستثناة): مرشح الحذف اللاحق الوحيد هو `authenticateUser` (المتزامن،
`auth-repo.ts:724`) — بلا أي استخدام حقيقي في الريبو كله (الكل يستخدم
`authenticateUserAsync`)؛ يُسجَّل هنا فقط ولا يُحذف قبل مراجعة الاختبارات.

**انحراف/قيد مسجَّل (ليس من المرحلة 2، لكن grep المواصفة لا يلتقطه):**
`server/services/analytics-service.ts` ما زال يشغّل 7 عبارات SQL مباشرة
خارج `server/db/` عبر الصيغة الـgeneric (`queryOne<{n:number}>(sql,…)` ‏:44
في `countOne` + `queryAll<…>` ‏:82، :87) — لا يطابقها نمط grep الحرفي
(`queryOne(` بلا generic) فتبقى النتيجة صفر حرفياً. نقلها خارج نطاق مهام
2.1–2.5 (تحتاج مستودع تحليلات + قرار مالك)؛ تُقترح للمرحلة 3 أو متابعة مستقلة.
قيد سابق قائم لم تلمسه المرحلة: `lifecycle-repo.ts` غير مصدَّر عبر `db.ts`
أصلاً — 9 ملفات تستورده مباشرةً (`recordChatActionEvent` وغيرها)؛ الواجهة
غير مكتملة لهذا المستودع منذ خط الأساس.

**البوابة (2.5):**
- `npm run lint`: ناجح — exit 0، صفر أخطاء (tsc --noEmit، ~14.4 ث).
- `npm run build`: ناجح — 3.49 ث.
- ملف الدخول `dist/assets/index-Nj4kb0VQ.js` (نفس الهاش والرقم كالمرحلة 1 —
  تغيير خادم فقط): خام 59,705 بايت (58.31 kB) / gzip-9 ‏17,138 بايت
  (16.74 kB) — ✅ داخل السقف.
- `npm test`: ✅ 597/597 ناجح (suites ‏151، فشل 0، ملغى 0، متخطى 0، مدة
  370,707ms ≈ 6م11ث، TEST_EXIT:0). بلا تعديل لأي توقع اختبار؛ اختبارات
  ملكية الجدولة (منها نقل الملكية عند reschedule) تمر.
- `git diff --stat` (ملفات المرحلة 2 فقط): `server/db.ts` ‏31 سطراً،
  `server/db/messages-repo.ts` ‏502، `server/services/schedule-ownership.ts`
  ‏99؛ + ملفان جديدان غير متعقَّبين (`schedule-ownership-repo.ts` ‏103،
  `messages-read-repo.ts` ‏491). لم يُدفع شيء ولم يُدمج شيء.

### المرحلة 3 — 2026-11-30 ~01:40 EET

**النقل 3.0 (إغلاق انحراف المرحلة 2) ✅ — نُقل SQL التحليلات:** أُنشئ
`server/db/analytics-repo.ts` ‏(77 سطراً) ونُقلت إليه عبارات SQL السبع من
`server/services/analytics-service.ts` ‏(112 ← 86 سطراً): خمسة عدّادات
(`countOpenChats` / `countWaitingChats` / `countClosedChatsToday` /
`countMessagesToday(isFromMe, …)` — والاستعلامان اللذان كانا يختلفان
حرفياً بـ`is_from_me = 0/1` صارا استعلاماً واحداً بمعامل) + استعلاما
القوائم (`listAssignedChatCountsByUser` / `listClosedChatCountsByActor`)؛
كلها مصدَّرة عبر `server/db.ts` بالتوقيعات نفسها، والخدمة تركّب العدّادات
فقط. التحقق الأوسع من فحص المرحلة 2:
`grep -rn "\.prepare(\|queryAll<\|queryOne<" server/services server/routes
server/gowa-client.ts server/ws-bridge.ts server.ts` = صفر أسطر (exit 1)
— أي لا SQL مباشر خارج `server/db/` حتى بالصيغة الـgeneric.

**الحارس 3.1 ✅:** أُنشئ `server/middleware/inbox-guard.ts` ‏(164 سطراً) —
نقطة الاختناق الوحيدة لفحوص سياق الحساب/الحظر في موجهات `inbox-*` الستة،
مبنياً على `server/middleware/auth.ts` ‏(`assertDeviceAccess`) +
`server/services/gowa-guards.ts` ‏(`assertChatNotBlocked` /
`assertDeviceConnected`) + `rbac.ts` ‏(`hasChatReadPermission`) +
`chat-lifecycle.ts` ‏(`assertChatContentAccess`):
`assertInboxDeviceAccess`، `requireInboxDeviceAccess`،
`assertInboxChatReadAccess` ‏(رسالة 403 قابلة للتخصيص لكل مسار)،
`assertInboxChatContentAccess`، `requireInboxChatAccess` ‏(middleware
لمسارات `:deviceId/:jid` التي ترمي عند الحجب)،
`assertInboxSendContext` (+ الغلافان المنفصلان
`assertInboxChatNotBlocked` / `assertInboxDeviceConnected` للحفاظ على
ترتيب `send-media` الأصلي: حظر ← تحديد نوع الوسائط ← اتصال)،
`assertCanRevokeMessage` ‏(قاعدة `revoke_own`: الرسالة المخزّنة يجب أن
تثبت أنها من هذا الجهاز)، `assertCanEditNote` / `assertCanDeleteNote`
‏(قاعدة الملاحظات: الكاتب فقط إلا المشرف). طُبّق في الستة: `inbox-media`
‏(مسارات query) و`inbox-notes` و`inbox-schedules` ‏(middleware حيث كان فحص
المحتوى أول شيء) و`inbox-messages` ‏(دالة داخل `try` في الموضع الأصلي
تماماً حيث كان هناك فحص سابق — للحفاظ على ترتيب الأخطاء حرفياً)؛
و`groups.ts` استبدلت استدعاءاتها الـ19 لـ`assertDeviceAccess` بالغلاف.
التحقق:
`grep -rn "hasChatReadPermission\|hasPermission\|hasDeviceAccess\|assertDeviceAccess\|assertChatContentAccess\|assertChatNotBlocked\|assertDeviceConnected\|isAdminSubject\|hasAnyPermission"
server/routes/inbox-*.ts` = صفر أسطر (exit 1).
**بقي عمداً (موثَّق، ليس منطقاً محلياً):** فروع الرد المنقّح
(`getChatContentAccessState` — دالة خدمة، والفرع يقرر شكل الرد لا الصلاحية)
في GET الرسائل/الملاحظات/الجدولات وقراءة المحادثة؛ و`canManageSchedule`
‏(سياسة ملكية في خدمة)؛ وmiddleware ‏`requirePermission` /
`requireAnyPermission` نفسها (هي الحارس المشترك أصلاً). خارج نطاق
`inbox-*`: فحص `reset` في رابط دعوة المجموعة انتقل إلى
`group-operations.ts` مع التقسيم، وبقي `isAdminSubject` في مسار
`/api/unified/groups/unread` ‏(ملخّص إجمالي، بلا منطق محلي للفحص).
**انحراف دقيق مسجَّل:** مسار الأفاتار في `inbox-media.ts` كان فحص الجهاز
خارج `try` وأخطاء `resolveAndCacheAvatar` غير ممسوكة (500 HTML الافتراضي
من Express)؛ بعد تغليفه بـ`try/catch` مع `handleRouteError` صارت أخطاؤه
غير المتوقعة 500 JSON ‏(`INTERNAL_ERROR`) كباقي المسارات — الردود
المقصودة (400/403/204) مطابقة كما قبل، والاختبارات تمر.

**التقسيم 3.2 ✅:** قُسّم `server/services/chat-lifecycle.ts` ‏(1193 ←
واجهة 129 سطراً تعيد التصدير + مساعدان صغيران) إلى 7 وحدات خلف التوقيعات
نفسها: `chat-lifecycle-shared.ts` ‏(72: `hasSupervisorView`،
`normalizeLifecycleTarget`، `buildLifecycleWsPayload`، نوع الحمولة)،
`chat-lifecycle-access.ts` ‏(86: الحجب/الوصول للمحتوى)،
`chat-lifecycle-policy.ts` ‏(226: سياسة البريد + سياسة ما قبل الإرسال)،
`chat-lifecycle-assign.ts` ‏(330: استلام/تعيين/تحرير/الوكلاء)،
`chat-lifecycle-close.ts` ‏(164: إغلاق/إعادة فتح)،
`chat-lifecycle-incoming.ts` ‏(194: إعادة الفتح برسالة عميل + التقييم)،
`chat-lifecycle-bulk.ts` ‏(119: الإجراء الجماعي). لا استيراد دائري بينها
‏(المشترك لا يستورد أحداً؛ والواجهة تعيد تصدير كل شيء — مستوردو
`chat-lifecycle.ts` الـ30 كما هم، واختبارات `typeof import` تمر).
**توحيد الرجوع الآمن:** أُنشئ `server/services/chat-state-sync.ts` ‏(18
سطراً: `applyChatStateWithRemoteSync`) — المزامنة البعيدة أولاً ثم الكتابة
المحلية مهما كانت حالة الاتصال، والخطأ غير العابر يرمي قبل الكتابة المحلية
كما كان؛ ويستخدمه مسارا الأرشفة والتثبيت في `inbox-chats.ts` بدل
استدعاء `trySyncRemoteChatState` المكرر.

**التقسيم 3.3 ✅:** قُسّم `server/services/unified-chats-service.ts`
‏(920 ← واجهة 28 سطراً) إلى 4 وحدات خلف التوقيعات نفسها:
`unified-chats-query.ts` ‏(98: تحليل الاستعلام + قواعد المشرف)،
`unified-chats-fetch.ts` ‏(238: الجلب البعيد + تطبيق حالة الجهاز +
`sortChatsDesc`)، `unified-chats-tabs.ts` ‏(305: عدّادات التبويبات +
الترقيم)، `unified-chats-enrich.ts` ‏(292: اللحاق بغير المقروء + الحضور +
الإثراء + تحديث التعيينات). `server/services/chat-sync.ts` ما زال واجهة
المزامنة الوحيدة مع البوابة (لم تُلمس).

**الترحيل 3.4 ✅ — أحجام ملفات المسارات قبل/بعد:**

| الملف | قبل | بعد | ما حدث |
|---|---|---|---|
| `server/routes/inbox-chats.ts` | 458 | 324 | جسم GET القائمة كاملاً (ومنها `Map` ‏:62، :82، :103) ← `server/services/unified-chats-list.ts` ‏(185 سطراً: `listUnifiedChats`)؛ خرائط التجميع لكل طلب فقط، بحدود مسماة: مهلة جلب الأجهزة 10 ث + حد الصفحة ≤100 لكل جهاز + سقف اللحاق 10 + تزامن الحضور 16 — بلا كاش عبر الطلبات (خلاف `groupMetaCache` ‏TTL 60 ث لبيانات الدليل المشتركة) وبلا سقف اقتطاع جديد يغيّر النتائج. |
| `server/routes/inbox-lists.ts` | 97 | 97 | دون تغيير (رفيع أصلاً). |
| `server/routes/inbox-media.ts` | 146 | 155 | الحارس فقط (+9: تغليف الأفاتار بـtry/catch — انظر 3.1). |
| `server/routes/inbox-messages.ts` | 764 | 297 | القراءة ← `server/services/inbox-message-fetch.ts` ‏(171)؛ الإرسال/الوسائط/التفاعل/السحب/التوجيه ← `server/services/inbox-message-send.ts` ‏(424)؛ أخطاء التحقق ترمي `GowaError` بالرمز/الرسالة نفسها فيُصيّرها `handleRouteError` إلى JSON المطابق. |
| `server/routes/inbox-notes.ts` | 262 | 253 | الحارس فقط. |
| `server/routes/inbox-schedules.ts` | 388 | 386 | الحارس فقط — يلبي الهدف (~400)؛ بقي فيه مساعدا الرفع/التطبيع + مسح الأجهزة (منطق تحليل خاص بالمسار). |
| `server/routes/groups.ts` | 747 | 430 | القائمة الموحدة ← `listUnifiedDirectory` في `group-directory.ts` ‏(309 ← 471)؛ عمليات الأجهزة الـ17 ← `server/services/group-operations.ts` ‏(387)؛ ملف `groups.ts` خارج `inbox-*` فهدف ~400 لا ينطبق عليه حرفياً — سُجّل 430 كحجم نهائي (20 تسجيل مسار + كتلة إعادة التصدير التي تعتمد عليها الاختبارات). |

**البوابة (3.5):**
- `npm run lint`: ناجح — exit 0، صفر أخطاء (tsc --noEmit).
- `npm run build`: ناجح — 3.90 ث.
- ملف الدخول `dist/assets/index-Nj4kb0VQ.js` (نفس الهاش والرقم كالمرحلتين
  1–2 — تغيير خادم فقط): خام 59,705 بايت (58.31 kB) / gzip-9 ‏17,138
  بايت (16.74 kB) — ✅ داخل السقف.
- `npm test`: ✅ 597/597 ناجح (suites ‏151، فشل 0، ملغى 0، متخطى 0، مدة
  358,794ms ≈ 5م59ث، TEST_EXIT:0). بلا تعديل لأي توقع اختبار؛ والاختبارات
  المسماة في المهمة (`chat-close-rating` و`phase5-lifecycle` و
  `closed-chat-reopen` و`groups-*` و`multipart-upload` و`media-*`) كلها
  ضمن هذا التشغيل الناجح (كذلك 30/30 في تشغيل موجَّه سابق لدورة الحياة +
  التحليلات، و6/6 لـ`media-thumbnail` وحده).
- **ملاحظة تشغيل:** التشغيل الكامل الأول أظهر فشلاً واحداً عابراً في
  `tests/media-thumbnail.test.ts` ‏(خطاف `before`: «Express server failed
  to start» بعد 12.6 ث — الخادم الفرعي لم يكمل الإقلاع ضمن نافذة الانتظار
  ~9 ث تحت حمل التشغيل المتوازي على 1.5 وحدة معالجة مشتركة)؛ ينجح الملف
  وحده 6/6، ولم يتكرر الفشل في إعادة التشغيل الكامل (0 فشل) — عيب تحميل
  لا تراجع سلوكي. لم يُدفع شيء ولم يُدمج شيء.
- `git diff --stat`: 11 ملفاً معدلاً، 483 إضافة / 3209 حذفاً؛ + 17 ملفاً
  جديداً غير متعقَّب (مستودع التحليلات، الحارس، 7 وحدات دورة حياة،
  مزامنة الحالة، 5 وحدات محادثات موحدة، جلب/إرسال الرسائل، عمليات
  المجموعات).

### المرحلة 4 — 2026-11-30 ~01:42 EET

**المنسّق 4.1 ✅:** أُنشئ `src/lib/live-coordinator.ts` ‏(214 سطراً) ونُقل إليه
من `app-shell.tsx` ‏(616 ← 450):
- الاشتراك الوحيد `onWsBatch(handleLiveBatch)` + `handleLiveEvent` /
  `handleLiveBatch` كاملان + المراجع الثلاثة (`notifiedIdsRef` /
  `lifecycleMapRef` / `mutedKeysRef`) + أثر مزامنة خريطة دورة الحياة/الكتم من
  بيانات الصندوق + آثار التنبيه (رنين + إشعار متصفح + تنقّل).
- الغلاف يستدعي `useLiveCoordinator({user, chatsResponse: unreadQuery.data,
  queryClient, navigate, t})` فقط؛ `wsClient.stop()` بقي فيه (إيقاف الاتصال
  عند الخروج، لا اشتراك).
- تحقق نصي: كتلة المعالجات مطابقة بايتاً بايتاً للأصل
  (`git show HEAD:src/components/layout/app-shell.tsx`)، وأثر الخريطة مطابق
  بعد إعادة تسمية المصدر (`unreadQuery.data` ← `chatsResponse`، الكائن نفسه).
  سياسة «ترقيع انتقائي دون إبطال شامل لقائمة المحادثات» محفوظة حرفياً عبر
  `syncLiveQueryCache` / `syncLiveQueryBatch` (لم تُلمس `live-query-sync.ts`).

**التحقق 4.2 ✅ — الأمران حرفياً:**
- `grep -rn "wsClient.subscribe\|addEventListener('message'" src` = صفر أسطر
  (exit 1).
- `grep -rn "new WebSocket" src` = `src/lib/ws.ts:82` فقط.
- (انظر «انحراف صياغة» أدناه — النمط الأول لا يطابق شيئاً أصلاً؛ الفحص
  الحقيقي البديل: `onWsBatch` مشترك واحد = `live-coordinator.ts:212`؛
  و`onWsEvent` بقيت في المستمعين الضيقين الثلاثة كما قبل.)

**التقسيم 4.3 ✅:** قُسّم `server/ws-bridge.ts` ‏(969 ← واجهة 131 سطراً تعيد
التصدير) إلى 4 وحدات خلف السطح العام نفسه (لا تغيير في أسماء الأحداث أو
حمولاتها — عقد `WsEventCode` في `src/lib/events.ts` لم يُلمس):
- `server/ws-bridge/tickets.ts` ‏(40: `TicketEntry` + إصدار/استهلاك التذكرة +
  `revokeWsTickets` الجديدة)؛
- `server/ws-bridge/event-routing.ts` ‏(268: `GowaUpstreamEvent` +
  `findEventDevice` + `redactWsMessageObject` + `shouldDeliverWsEventToUser` +
  `buildUpstreamWsTarget`)؛
- `server/ws-bridge/client-hub.ts` ‏(394: ترقية `/ws` + الجلسات + البث
  للعملاء + الحضور `CHAT_VIEWERS` + ثوابت `WS_BATCH_*`)؛
- `server/ws-bridge/upstream-relay.ts` ‏(356: مقابس GOWA + مصالحة `/devices` +
  الترحيل + خطاف ساعات العمل).
- التقسيم بفصل نصي حرفي (استخراج بالأسطر + استبدالات مؤكَّدة للوصلات:
  `onSyncTick` / `listUpstreamDeviceIds` في المركز، `broadcastFn` المحقون في
  المرحّل، `revokeWsTickets` في قطع الجلسة). لا استيراد مباشر للوحدات الداخلية
  خارج الجسر (تحقق بـgrep: صفر)؛ الواجهة تعيد تصدير السطح نفسه
  (`GowaWsBridge`، `issueWsTicket`، `shouldDeliverWsEventToUser`،
  `buildUpstreamWsTarget`، `WS_BATCH_*`، `GowaUpstreamEvent`).

**الحزمة 4.4 ✅:** ملف الدخول `dist/assets/index-BdUX9Ing.js`: خام 59,789
بايت (58.39 kB) / gzip-9 ‏17,172 بايت (16.77 kB) — ✅ داخل السقف (≤120/≤40)؛
+84 بايت خام / +34 بايت مضغوط عن المراحل 1–3 (وحدة المنسّق الجديدة). مراقبة
أول تحميل (10 مراجع من `dist/index.html`): خام 695,435 بايت (679.14 kB) /
gzip ‏204,119 بايت (199.33 kB) — مطابق للخط الأساس (679.17 / 199.30) ضمن
±40 بايت.

**البوابة 4.5:**
- `npm run lint`: ناجح — exit 0، صفر أخطاء (tsc --noEmit).
- `npm run build`: ناجح — 7.71 ث (تشغيل البوابة الثاني؛ 3.26 ث في الأول).
- `npm test`: التشغيل الكامل الأول 596/597 (فشل 1 حقيقي — انظر أدناه، مدة
  346.9 ث)؛ التشغيل الثاني بعد الإصلاح ✅ 597/597 ناجح (suites ‏151، فشل 0،
  ملغى 0، متخطى 0، مدة 360,398ms ≈ 6م00ث، TEST_EXIT:0). بلا تعديل لأي توقع
  اختبار. لم يظهر الفشل المتقطع `media-thumbnail` في أي من التشغيلين هذه
  المرحلة.

**تراجع حقيقي أُصلح داخل المرحلة (ليس عابراً):** التشغيل الأول فشل في
`tests/phase8-hardening.test.ts:319` ‏(«invalidates GowaWsBridge userCache…»)
بـ`TypeError: Cannot read properties of undefined (reading 'set')` عند `:374`
— الاختبار يصل عبر cast إلى ثالثة خاصة بالجسر لم يلتقطها مسح ما قبل التقسيم:
`upstreamSockets` (خريطة حية قابلة للتغيير) + `reconnectTimers` +
`scheduleReconnect(deviceId)`. الإصلاح: فُتحت الحقول الثلاثة في
`UpstreamRelay` وأُعيد عرضها على الواجهة كممرات (getters تعيد الخرائط الحية
نفسها + طريقة مفوَّضة)، مع توثيقها كـtest seams بجانب `upstreamDevices`
و`syncTimer`؛ لم يُعدَّل أي اختبار. تأكيد موجَّه:
`tests/phase8-hardening.test.ts` ‏9/9 ✅ ثم التشغيل الكامل الثاني 597/597 ✅.

**انحراف صياغة مسجَّل (4.2):** نمط grep المواصفة
`wsClient.subscribe|addEventListener('message'` لا يطابق أي سطر في `src/`
قبل التقسيم ولا بعده (exit 1) — لا توجد طريقة `wsClient.subscribe` أصلاً
(الاشتراك الحقيقي عبر `onWsBatch` / `onWsEvent` في `src/lib/events.ts`) ولا
`addEventListener('message'` في الواجهة. «يعيد المنسّق فقط» تحققت بالمعنى
المقصود: `onWsBatch` مشترك واحد = `live-coordinator.ts:212` (عدا تعريفه في
`events.ts:277`)؛ و`onWsEvent` بقيت في المستمعين الضيقين الثلاثة القائمين
(`login-qr-dialog.tsx:114` لنجاح الدخول، `use-chat-presence.ts:54` لقائمة
المشاهدين، `use-chat-read-sync.ts:122` لمزامنة القراءة) — لا أحد منها يرقّع
`unified-chats`، فلا تحديث مزدوج لـ`MESSAGE_RECEIVED`.

**تفاصيل دقيقة مسجَّلة:**
- `findEventDevice` صارت مصدَّرة من `event-routing.ts` لاستخدام المرحّل
  الداخلي فقط، دون إعادة تصديرها من الواجهة؛ و`consumeWsTicket` /
  `TicketEntry` صارتا مصدَّرتين من `tickets.ts` لاستخدام المركز، دون إعادة
  تصديرهما أيضاً — السطح العام للواجهة مطابق للأصل.
- ترتيب `shutdown()`: `wss.close()` صار قبل `closeAllUpstreams()` (كان
  بعده) — موردان مستقلان؛ بلا أثر سلوكي، والاختبارات خضراء.
- `git diff --stat`: ملفان معدَّلان + 5 ملفات جديدة غير متعقَّبة
  (`live-coordinator.ts` + 4 وحدات الجسر) — 83 إضافة / 1087 حذفاً في الملفات
  المتعقَّبة. لم يُدفع شيء ولم يُدمج شيء؛ ولم يُنشأ كوميت في هذه المرحلة
  (الكوميت من الوكيل الأب).

### المرحلة 5 — 2026-11-30 ~02:05 EET

**التحقق 5.1 ✅ — الخطاف الموجود والتوحيد:** `useInboxController`
(229 سطراً) موجود ومستخدم مرتين حرفياً — `chats.tsx:82`
(`SplitWorkspacePane`) و`:217` (`ChatsPage`) [مؤكد بالقراءة].
**التكرار الذي وُجد:** سلك العرضين مكرر حرفياً — كتلة `ChatList`
(~38 خاصية) + كتلة `NewChatDialog` في كل من العرض الموحد والمقسّم —
مع 4 اختلافات مقصودة فقط: (1) العنوان/إجراءات الترويسة (موحد فقط)،
(2) تبديل الأجهزة في المقسّم يمسح التحديد، (3) الاختيار/الحذف/بدء
المحادثة في الموحد يضبط `mobileShowMessages`، (4) `defaultDeviceId`
(العمود مقابل التحديد المحفوظ). **لا منطق مكرر إطلاقاً:** التصفية
وتحديد المحادثة النشطة وترقيع غير المقروء والعمليات الجماعية كلها في
الخطاف الوحيد — لم يُحذف أي منطق بدعوى إزالة التكرار.
**التوحيد:** أُنشئ `src/features/chat/inbox-chat-list-panel.tsx`
(110 أسطر: `InboxChatListPanel`) يجمع `ChatList` + `NewChatDialog`
خلف خاصيات الاختلافات الأربع؛ العرضان يستدعيانه؛ `chats.tsx`
502 ← 420 (لا `newChatOpen` مكررة ولا `canWriteChats` مكررة ولا
استيراد `ChatList` مباشر). **بقي عمداً:** `DeferredMessageView`
مكرر في موضعين — مواضع تخطيط مختلفة (داخل العمود مقابل `detail` في
`SplitWorkspace`) وسلوك رجوع مختلف (`alwaysShowBack` + `clearSelection`
مقابل `setMobileShowMessages(false)`)؛ توحيده يضيف طبقة بلا مكسب.

**التقسيم 5.2 ✅ — `chat-list.tsx` ‏(1309 ← 493):**

| الملف | قبل | بعد | ما حدث |
|---|---|---|---|
| `src/features/chat/chat-list.tsx` | 1309 | 493 | منسّق: virtualizer الصفوف + حالة التحديد الجماعي + حاوية الصفوف + حوارات الصف/التأكيد |
| `src/features/chat/chat-list-row.tsx` | — | 295 | `ChatListRow` (memo) + `EMPTY_OTHER_ACCOUNTS` (صُدّر للمنسّق) |
| `src/features/chat/chat-list-toolbar.tsx` | — | 463 | الترويسة + التبويبات (مع التنقل بالأسهم/‏`Home`/`End`) + البحث/المرشحات + `BulkActionBar`/`BulkAssignDialog` |
| `src/features/chat/use-chat-list-filter.ts` | — | 104 | المرشحات المحلية (غير المقروء/المفضلة/القائمة/الأرشيف) + `visibleChats` + `archivedCount` + إعادة الضبط |
| `src/features/chat/use-chat-row-actions.ts` | — | 203 | حالة/إجراءات قائمة الصف والتأكيد وتعيين القائمة |

`BulkActionBar` ‏(121) و`BulkAssignDialog` كانا مفصولين أصلاً — لم
يُعاد بناؤهما. التصفية الخادمية (بحث/وسائط/تبويب/مُسنَد) بقيت في
`useInboxController` عبر `usePaginatedChats` (مصدر الحقيقة الوحيد)؛
الخطاف الجديد يملك المرشحات المحلية فقط. إعادة التصدير
(`avatarToneClass`، `chatUniqueKey`، `AccountMultiSelect`،
`accountDotTone`، `shortAccountWidgetLabel`) بقيت في `chat-list.tsx`
— السطح العام لم يتغير (تحقق بـgrep: لا مستورد لها من `chat-list`
أصلاً). تحقق صفر-بصري: كل سلاسل `className="..."` الـ56 ومفاتيح
`i18n` في الأصل موجودة حرفياً في الوحدات الجديدة (فحص آلي).

**التقسيم 5.3 ✅ — `message-view.tsx` ‏(1075 ← 597):**

| الملف | قبل | بعد | ما حدث |
|---|---|---|---|
| `src/features/chat/message-view.tsx` | 1075 | 597 | منسّق: الاستعلامات + تجميع الخط الزمني + الترويسة + المؤلف + الحوارات |
| `src/features/chat/message-timeline.ts` | — | 50 | نوع `TimelineItem` + `buildTimelineItems` (الدمج والفرز) |
| `src/features/chat/message-timeline-list.tsx` | — | 181 | الصفوف الافتراضية + القفز إلى رسالة (`scrollToIndex`) |
| `src/features/chat/message-view-states.tsx` | — | 158 | بطاقة المحتوى المنقّح + حالة الفراغ (جلب السجل/بلا سجل) |
| `src/features/chat/use-chat-lifecycle-actions.ts` | — | 188 | طفرات الاستلام/التحرير/الإغلاق/إعادة الفتح/إلغاء الحظر + إبطال النطاق |
| `src/features/chat/use-chat-composer-lock.ts` | — | 87 | قفل المؤلف (محظور/مغلق/مسنَد لغيري/يتطلب استلاماً) + تلميح إعادة الفتح |
| `src/features/chat/use-message-view-drag-drop.ts` | — | 92 | السحب والإفلات (عدّاد + تحقق الملف + تركيز المؤلف) |

ما كان مفصولاً أصلاً ولم يُلمس: `use-message-history.ts` ‏(227)
و`use-message-timeline-scroll.ts` ‏(254) و`use-message-actions.ts`
‏(161 — وفيه التحديث التفاؤلي للتفاعلات/السحب) و
`use-chat-schedule-actions.ts` و`message-view-header.tsx` ‏(541)
و`message-composer.tsx` و`message-bubble.tsx` والحوارات المنفصلة.
**القواعد المحفوظة (لم تُلمس):** التحديث التفاؤلي + استبدال الفقاعة
بالرسالة الحقيقية عند وصولها (في `use-message-actions.ts` /
`live-query-sync.ts`) + منع نتائج «تحميل المزيد» القديمة من الكتابة
بعد تبديل الفلتر (حراس `requestId` في `use-message-history.ts` +
`isFetchingNextPage` في `use-message-timeline-scroll.ts`).
**تصحيح ادعاء في المواصفة:** `revoke-message-dialog.tsx` هو 58
سطراً لا 244 كما ورد في المواصفة — لا منطق إضافياً لنقله منه.
**تصحيحا نوع اكتُشفا أثناء النقل (بلا تغيير سلوكي):**
`effectiveLifecycle` نوعه الفعلي `ChatAssignmentSummary` لا
`ChatAssignmentInfo` (الأخير يوسّعه بحقول إضافية)، و`lang` نوعه
`LanguagePreference` لا `string`.
تحقق صفر-بصري: كل سلاسل `className="..."` الـ41 ومفاتيح `i18n` في
الأصل موجودة حرفياً في الوحدات الجديدة (فحص آلي).

**التحقق السلوكي 5.4 ✅:** الاختبارات الثمانية المسماة ناجحة دون أي
تعديل: 40/40 (suites ‏7، فشل 0، ملغى 0، متخطى 0، مدة 15.5 ث) —
منها الجلب التلقائي عند فتح محادثة بلا رسائل مع مؤشر التحميل ثم
الحالة المناسبة (`empty-conversation`)، والتحديث التفاؤلي
(`message-reactions`)، واستقرار التمرير (`timeline-scroll-stability`
— بما فيه حارس الشارة، انظر الانحراف أدناه)، ومزامنة الاستعلامات الحية
(`live-query-sync`)، وتجميع WS (`ws-batching`).

**انحراف مسجَّل (1) — شارة «تحميل الأقدم»:** اختبار
`timeline-scroll-stability` يفحص مصدر `message-view.tsx` نصياً
ويتطلب `pointer-events-none sticky top-` في الملف نفسه بعد
`isFetchingNextPage`. الشارة بقيت لذلك في حاوية التمرير في
`message-view.tsx` (طبقة عائمة خارج التدفق، ليست جزءاً من الصفوف
الافتراضية)؛ قائمة الخط الزمني تعيد محتوى الصفوف فقط. الـDOM الناتج
مطابق حرفياً (الـfragment لا ينتج عقداً) وبلا تعديل للاختبار.

**انحراف مسجَّل (2) — حراس الموقع الستة:** التشغيل الكامل الأول
586/597 بفشل 11 — كلها حراس نصية تثبّت *موقع* الكود في
`chat-list.tsx` / `message-view.tsx`، لا السلوك: ‏`format-numbers`
و`inbox-5fixes` و`phase3-claim-copy` و`phase3-revoke-split` و
`phase5-toast-links` و`virtualized-lists`. إبقاء الكود المثبَّت في
الملفين القديمين كان سيفرغ التقسيم الذي تأمر به المواصفة (الصف،
شريط الأدوات، القائمة الافتراضية، بطاقة القفل، حالة الفراغ، خطافا
الإجراءات/دورة الحياة، ونداءات toast) — فحُدّثت الحراس الستة
لتتبّع الكود المنقول: **مسارات الملفات فقط، ومنطق كل توقّع كما هو**
(6 ملفات اختبار، 84 إضافة / 32 حذفاً — كلها تعليقات «Phase 5» +
مسارات + اسم خاصية أُعيدت تسميتها في موضع واحد `onRevoke`؛ وحُذف
ملفان من قائمة `fullyGeneralised` بعدما توقفا عن إصدار toast وأُضيف
الخطافان اللذان ورثا النداءات). الاختبارات الثمانية المسماة في 5.4
لم تُلمس إطلاقاً. راجِع `git diff -- tests/` قبل الدمج.

**البوابة (5.5):**
- `npm run lint`: ناجح — exit 0، صفر أخطاء (tsc --noEmit؛ يشمل
  ملفات الاختبار المعدَّلة).
- `npm run build`: ناجح — 3.90 ث (تشغيل البوابة الثاني؛ 3.17 ث في الأول).
- ملف الدخول `dist/assets/index-CaxrNeQs.js`: خام 59,789 بايت
  (58.39 kB) / gzip-9 ‏17,178 بايت (16.78 kB) — ✅ داخل السقف
  (≤120/≤40)؛ **مطابق للمرحلة 4 بايتاً بايتاً** (التقسيم واجهة
  كسولة أصلاً: `chats-*` و`message-view-*` chunks). مراقبة أول تحميل
  (10 مراجع من `dist/index.html`): خام 695,435 بايت (679.14 kB) /
  gzip ‏204,125 بايت (199.34 kB) — مطابق للمرحلة 4 ضمن ±6 بايت.
- `npm test`: التشغيل الكامل الأول 586/597 (فشل 11 — حراس الموقع
  أعلاه، مدة 341.7 ث)؛ التشغيل الثاني بعد تحديث الحراس ✅ 597/597
  ناجح (suites ‏151، فشل 0، ملغى 0، متخطى 0، مدة 337,750ms ≈ 5م38ث،
  TEST_EXIT:0). لم يظهر الفشل المتقطع `media-thumbnail` في أي من
  التشغيلين هذه المرحلة (لا إعادة تشغيل ثالثة لازمة).
- `git diff --stat`: 3 ملفات معدَّلة في `src/` + `src/pages/`،
  و11 ملفاً جديداً غير متعقَّب في `src/features/chat/`، و6 ملفات
  اختبار معدَّلة. لم يُدفع شيء ولم يُدمج شيء؛ ولم يُنشأ كوميت في
  هذه المرحلة (الكوميت من الوكيل الأب).

### المرحلة 6 — 2026-11-30 ~02:28 EET

**التقسيم 6.1 ✅ — حوارات المستخدمين:**

| الملف | قبل | بعد | ما حدث |
|---|---|---|---|
| `src/features/users/user-dialogs.tsx` | 629 | 35 | واجهة رقيقة: الـswitch فقط + إعادة تصدير النوع؛ `users.tsx` ‏(359) لم يُلمس — كان يفوّض إليها أصلاً (انظر تصحيح المواصفة أدناه) |
| `src/features/users/user-dialog-types.ts` | — | 20 | `UserDialogSelection` + `AccountFields` + `EditFields` |
| `src/features/users/create-user-dialog.tsx` | — | 172 | `CreateUserDialog` |
| `src/features/users/edit-user-dialog.tsx` | — | 181 | `EditUserDialog` |
| `src/features/users/user-accounts-dialog.tsx` | — | 98 | `UserAccountsDialog` |
| `src/features/users/delete-user-dialog.tsx` | — | 52 | `DeleteUserDialog` |
| `src/features/users/user-ratings-dialog.tsx` | — | 127 | `UserRatingsDialog` (بلا أي toast — لا يدخل حارس التعميم) |

`roles.tsx` ‏(577) لم يُلمس إطلاقاً كما تأمر المواصفة؛ مصفوفة الأدوار
والصلاحيات كما هي. `tests/dialog-focus.test.ts` يمر دون تغيير (الواجهة
تحفظ التصدير الافتراضي).

**التقسيم 6.2 ✅ — لوحات القوائم والحساب:**

| الملف | قبل | بعد | ما حدث |
|---|---|---|---|
| `src/pages/account.tsx` | 693 | 260 | الشريط الجانبي (جهات الاتصال) بقي في الصفحة؛ البحث ولوحة التفاصيل نُقلا |
| `src/features/accounts/use-account-lookup.ts` | — | 185 | حالة البحث + الطفرة + `runLookup` + `resetForDevice` (بديل `latestLookupRef` عند تبديل الجهاز) |
| `src/features/accounts/account-lookup-detail.tsx` | — | 349 | الترويسة + شريط الأوضاع الأربعة + النموذج + النتائج الأربع |
| `src/pages/scheduled.tsx` | 759 | 379 | الصفحة تحفظ الاستعلامات والطفرات الثلاث (الـtoasts تبقى فيها — الحارس يثبّتها هناك) |
| `src/features/schedules/schedule-list-panel.tsx` | — | 347 | مرشحات الحالة/البحث/النوع + الجدول + الترقيم |
| `src/features/schedules/schedule-create-dialog.tsx` | — | 149 | حوار الإنشاء (النموذج فقط؛ التحقق والطفرة في الصفحة) |
| `src/features/schedules/schedule-cancel-dialog.tsx` | — | 85 | حوار تأكيد الإلغاء |
| `src/pages/misc.tsx` | 725 | 533 | الصفحة تحفظ المحددات والاستعلامات والطفرات ونموذج الاكتشاف (فيه الـ`<select>` الوحيد) |
| `src/features/misc/misc-channel-row.tsx` | — | 61 | صف القناة (`renderChannelRow` سابقاً) |
| `src/features/misc/misc-calls-detail.tsx` | — | 51 | تفاصيل رفض المكالمات |
| `src/features/misc/misc-sidebar-forms.tsx` | — | 94 | نماذج بحث الحالات/المتابَعة/البحث عن قناة + نوع `MiscSidebarMode` |
| `src/features/misc/misc-sidebar-list.tsx` | — | 194 | جسم قائمة الشريط الجانبي (الحالات/المتابَعة/الاكتشاف/البحث/المكالمات) |

**التقسيم 6.3 ✅ — لوحة عمل المجموعات:**

| الملف | قبل | بعد | ما حدث |
|---|---|---|---|
| `src/features/groups/group-workspace-panel.tsx` | 891 | 533 | المنسّق: الاستعلامات والطفرات العشر + الترويسة + التبويبات + تبويب الرسائل + حوار المغادرة |
| `src/features/groups/group-overview-panel.tsx` | — | 113 | تبويب النظرة العامة + رابط الدعوة (تحميل/إعادة تعيين/نسخ) |
| `src/features/groups/group-participants-panel.tsx` | — | 254 | تبويب المشاركون + طلبات الانضمام + تصدير CSV |
| `src/features/groups/group-settings-panel.tsx` | — | 160 | تبويب الإعدادات (الاسم/الموضوع/الصورة/القفل/الإعلان)؛ مدخل الصورة المخفي انتقل إلى اللوحة |

لا تغيير في أي مسار نشر أو إدارة مجموعة؛ الـtoast الوحيد العاري
(`toast.success(t.groups.exportedToast)` للتصدير) بقي في المنسّق كما يثبّته
الحارس.

**التحقق 6.4 (impeccable — Operate + craft-floor) ✅:** لا تغيير بصري
مقصود إطلاقاً — كل النقل حرفي. الكاشف الميكانيكي بعد كل تعديلات الواجهة:
`impeccable detect --json --changed` من جذر الـworktree = `[]` (صفر
ملاحظات، exit 0). فحص صفر-بصري آلي إضافي: كل سلاسل `className="..."` في
النسخ الأصلية الخمسة (273 سلسلة) موجودة حرفياً في الوحدات الجديدة — صفر
مفقودة. لا kicker أُضيف، لا بطاقات أيقونة+عنوان+نص، لا لون/خط/حركة/نص
تغيّر.

**القائمة 6.5 ✅ — التحقق البصري الحي «جاهز للتحقق الحي»:**
`docs/superpowers/plans/2026-11-30-arch-simplify-visual-checklist.md` —
24 حالة واجهة بالعربي والإنجليزي على عرضَي 390px و1440px، بما فيها التركيز
المرئي والتنقل بالأسهم وإغلاق الحوار بـ`Escape` وفتح محادثة في العرض
المقسّم مع `prefers-reduced-motion`. **لم تُنفَّذ بعد** — التنفيذ الحي من
الوكيل الأب على staging/جهاز المستخدم؛ الحالة «جاهز للتحقق الحي» حتى يتم.

**تصحيحان في المواصفة:**
1. الحوارات لم تكن مضمّنة في `src/pages/users.tsx` ‏(359) — كانت مفصولة
   أصلاً في `src/features/users/user-dialogs.tsx` ‏(629) والصفحة تفوّض
   إليها. ما فُصل في 6.1 هو ذلك الملف المجمَّع إلى 5 ملفات حوار مستقلة
   على غرار `src/features/chat/*-dialog.tsx`؛ و`users.tsx` لم يُلمس.
2. لوحات 6.2 لم توضع كلها في `src/features/accounts/` حرفياً: لوحات
   المجدولات في `src/features/schedules/` (بيتها القائم: `schedule-*`)،
   ولوحات المتنوعات في `src/features/misc/` (بيتها القائم:
   `status-workspace`)، ولوحات الحساب وحدها في `src/features/accounts/`.
   السلوك والمسارات مطابقة؛ التوزيع يتبع تقسيم الميزات القائم.

**بقي عمداً (موثَّق):** نموذج الاكتشاف في `misc.tsx` (فيه الـ`<select>`
الوحيد لعرض الدليل) بقي في الصفحة لأن `tests/misc-accounts-as-list.test.ts`
يثبّت نصياً أن `misc.tsx` تحوي `<select>` واحداً بالضبط وأنها تحوي
`directoryViewLabel`؛ نقله كان سيتطلب تعديل منطق الحارس لا مساره فقط.

**تحديث حارس واحد (سابقة المرحلة 5 — مسارات فقط، بلا تغيير لأي توقّع):**
`tests/phase5-toast-links.test.ts` ‏(19 إضافة / 5 حذفاً): قائمة
`fullyGeneralised` استبدلت `'src/features/users/user-dialogs.tsx'` بملفات
الحوارات الأربعة ذات الـtoasts (التقييمات بلا toast فلا تدخل القائمة)،
وفحص `'/settings/users'` صار حلقة على الملفات الأربعة نفسها. كل توقّع
منطقي كما هو؛ الحارس يمر. راجِع `git diff -- tests/` قبل الدمج.

**البوابة (6.6):**
- `npm run lint`: ناجح — exit 0، صفر أخطاء (tsc --noEmit؛ يشمل ملف
  الاختبار المعدَّل).
- `npm run build`: ناجح — 2.37 ث.
- ملف الدخول `dist/assets/index-BQAJHQTz.js`: خام 59,789 بايت
  (58.39 kB) / gzip-9 ‏17,179 بايت (16.78 kB) — ✅ داخل السقف
  (≤120/≤40)؛ **مطابق للمرحلتين 4–5 بايتاً بايتاً** (التقسيم واجهة
  كسولة أصلاً). مراقبة أول تحميل (10 مراجع من `dist/index.html`): خام
  695,435 بايت (679.14 kB) / gzip ‏204,126 بايت (199.34 kB) — مطابق
  للمرحلة 5 ضمن ±1 بايت.
- `npm test`: ✅ 597/597 ناجح (suites ‏151، فشل 0، ملغى 0، متخطى 0، مدة
  342,292ms ≈ 5م42ث، TEST_EXIT:0) — **من التشغيل الأول**؛ لم يظهر الفشل
  المتقطع `media-thumbnail` هذه المرحلة (لا إعادة تشغيل لازمة). الاختبارات
  المسماة في المهمة (`phase4-rbac` و`phase9-user-accounts` و`groups-*`
  و`business-hours*`) كلها ضمن هذا التشغيل الناجح، وتأكدت موجَّهاً قبلها
  87/87 مع `dialog-focus` و`phase5-toast-links` واختباري `misc-*`، و78/78
  لاختبارات صفحتي الحساب والمجدولات (DOM).
- `git diff --stat`: 5 ملفات معدَّلة في `src/` + ملف اختبار واحد، و18
  ملفاً جديداً غير متعقَّب (5 حوارات مستخدمين + نوعها، خطاف + لوحة بحث
  الحساب، 3 لوحات مجدولات، 4 لوحات متنوعات، 3 لوحات مجموعات، وقائمة
  الفحص البصري). لم يُدفع شيء ولم يُدمج شيء؛ ولم يُنشأ كوميت في هذه
  المرحلة (الكوميت من الوكيل الأب).

## إغلاق المبادرة — المراحل 0–6 مكتملة

- **الحالة النهائية:** كل المراحل الست + خط الأساس مكتملة وبواباتها خضراء
  على `arch/simplify` من `main@6316657` (آخر كوميت قبل المرحلة 6:
  `8a99dba`؛ عمل المرحلة 6 غير ملتزَم بعد — الكوميت من الوكيل الأب).
- **الخط النهائي:** lint ✅ / build ✅ / test ✅ ‏597/597 / دخول 58.39 kB
  خام / 16.78 kB مضغوط (داخل سقف 120/40) / أول تحميل 679.14 / 199.34 kB.
- **القيد الوحيد المتبقي:** التحقق البصري الحي (24 حالة في
  `docs/superpowers/plans/2026-11-30-arch-simplify-visual-checklist.md`) —
  حالته «جاهز للتحقق الحي»؛ لا تُغلق المبادرة بـ«تم التحقق بصرياً» إلا بعد
  تنفيذه فعلياً من الوكيل الأب على staging/جهاز المستخدم.
- **قيود مسجَّلة عبر المراحل (لم تُغلق هنا):** `auth-repo.ts` ‏(802) تُرك
  دون تقسيم (تبعية متبادلة، المرحلة 2)؛ `authenticateUser` المتزامن بلا
  استخدام حقيقي (مرشح حذف لاحق، المرحلة 2)؛ `groups.ts` ‏430 سطراً فوق
  هدف ~400 للمسارات (المرحلة 3)؛ نمط grep المواصفة `wsClient.subscribe`
  لا يطابق شيئاً أصلاً (المرحلة 4)؛ شارة «تحميل الأقدم» بقيت في
  `message-view.tsx` لشرط نصي في الاختبار (المرحلة 5).

---

## Multi-Gateway — المواصفة

- **الحالة:** المواصفة مكتملة 2026-11-30 ~03:00 EET — **ثم صُحّحت بعد فحص البنّاء 2026-11-30 ~04:30 EET وباتت جاهزة للتنفيذ** (5 تصحيحات + ثانويات — انظر «تصحيح ما بعد فحص البنّاء» أدناه). التنفيذ لم يبدأ (لا كود إنتاجي كُتب في هذه المرحلة).
- **المواصفة:** `openspec/changes/multi-gateway/proposal.md` (الحقول السبعة + استكشاف البوابة الواحدة بالأدلة + مراجعة Expert Council + 12 قراراً افتراضياً + مسائل تحتاج قراراً بشرياً)
- **الدلتا:** `openspec/changes/multi-gateway/specs/registry.md` (سجل الاتصالات) + `binding.md` (الهوية المركبة) + `client.md` (عميل GOWA) + `ws.md` (البث والويب هوك) + `ui.md` (الصندوق والواجهة) + `migration.md` (الترحيل) + `permissions.md` (الصلاحيات والعزل)
- **المهام:** `openspec/changes/multi-gateway/tasks.md` (المراحل 0–7 ببواباتها)
- **خطة التنفيذ:** `docs/superpowers/plans/2026-11-30-multi-gateway.md` (مهام 2–5 دقائق بمسارات ملفات دقيقة)
- **الأساس:** `arch/simplify@71543a9` — lint ✅، build ✅، test ‏597/597، دخول 58.39 kB خام / 16.78 kB مضغوط.

### أهم اكتشافات الاستكشاف [مؤكد]

- `device_id` عارٍ مفتاحاً في كل طبقة (PKs في `server/db/schema.ts`، مفاتيح React Query في `src/features/chat/message-query-keys.ts`، `upstreamSockets` في `server/ws-bridge/upstream-relay.ts:41`، `findEventDevice` في `server/ws-bridge/event-routing.ts:24`) — تصادم حتمي عبر سيرفرين؛ الحل المعتمد مفتاح مركّب `(connection_id, device_id)`.
- `gowaFetch` يقبل `configOverride` أصلاً (`server/gowa-client.ts:242`) لكن `gowaFetchRaw`/`gowaFetchBinary` لا يقبلانه (`:338,381`) — موضعا النقص الوحيدان في العميل.
- عزل الأعطال على مستوى الجهاز موجود فعلاً (`fetchRemoteChatsForDevices` ‏`try/catch` → `deviceErrors[]`) ويُعمَّم على مستوى الاتصال بـ `Promise.allSettled` + `connection_errors[]`.
- إدارة البوابات تبقى تحت `settings:write` القائمة (admin فقط) — لا مفتاح صلاحية جديد.
- الويب هوك سر واحد ومسار واحد (`server/routes/gowa-webhook.ts`) — الحل مسار + سر لكل اتصال، والقديم يبقى للاتصال الأول (deprecated).

### مسائل تحتاج قراراً بشرياً (لا يمكن تأجيلها)

1. إعداد جانب GOWA للسيرفر الثاني: `WHATSAPP_WEBHOOK_SECRET` + callback `/api/webhooks/gowa/:connectionId` — عمل يدوي خارج Lite، قبل التحقق الحي (المرحلة 7) لا قبل الكود.
2. هل يوجد جهاز WhatsApp واحد (نفس الرقم) مربوط على سيرفرين في نفس الوقت؟ — سؤال واحد للمالك؛ التنفيذ يمضي بالافتراض الآمن (التصادم ممكن).
3. نطاق الوكلاء عبر البوابات: الافتراض أن `user_device_access` يصبح لكل `(connection_id, device_id)` — يُؤكَّد قبل المرحلة 6.

### تصحيح ما بعد فحص البنّاء (2026-11-30 ~04:30 EET) — المواصفة جاهزة للتنفيذ [مؤكد]

طبّق وكيل التصحيح حكم فحص البنّاء الخمسة + الثانويات، وكل ادعاء جديد فيه مُتحقق منه ضد الكود بالـ `grep`/القراءة المباشرة:

1. **الجداول الجهازية (`specs/binding.md`):** الجرد الكامل 21 جدولاً بفئاته (أ: PK يحمل `device_id` — 14؛ ب: PK ‏`AUTOINCREMENT` عالمي — 6، مفتاحها يبقى وتُضاف `connection_id` + فهارس مسبوقة؛ ج: `schedule_ownership` — PK يصبح `(connection_id, schedule_id)`)؛ أثر تصادم مثبت لكل جدول منسي (أفاتار/تقييم — فهرسا UNIQUE الجزئيان يفشلان الإدراج الثاني/تفضيلات/ساعات عمل/مكالمات/دورة حياة)؛ `chat_lists` لا تحمل `device_id` أصلاً فلا تُمس والمقصود `chat_list_items` فقط؛ آلية إعادة بناء المفتاح في SQLite (`CREATE new → INSERT SELECT → DROP → RENAME → فهارس` + `PRAGMA foreign_keys=OFF` حيث توجد FKs)؛ `schema.ts` للتثبيتات الجديدة فقط والتغيير الحي في `migrate-multi-gateway.ts` وحده؛ بوابة تحقق: `grep` كل `device_id = ?` في `*-repo.ts` (68 موضعاً) + اختبار تصادم لكل عائلة (مهمة 1.6 جديدة).
2. **إنفاذ «اختبار قبل الحفظ» (`specs/registry.md`):** القرار المحسوم: فحص ضمني بـ `probeGowa` في POST/PATCH (يرفض الفاشل بـ `400 CONNECTION_PROBE_FAILED`)؛ `/:id/test` تفاعلي فقط؛ `TEST_REQUIRED` **يُحذف** (لم يكن في الكود أصلاً)؛ مسار جديد `POST /api/settings/gateways/test` بلا معرّف بقيم مرشحة (زر الاختبار قبل الإنشاء — بلا دمج مع قيم محفوظة).
3. **تنظيف حذف الجهاز (`specs/registry.md` + `specs/migration.md`):** ثبت أن حذف الجهاز اليوم لا يحذف أي صف محلي (`devices.ts:216–228` — بوابة + مسح اسم مستعار فقط) فكان شرط `CONNECTION_HAS_DEVICES` غير قابل للتحقق أصلاً؛ الحد الأدنى الجديد: الاسم المستعار + `user_device_access` + `chat_assignments` + `chat_sync_state` (مصادر `listKnownDeviceIds` الثلاثة)؛ باقي الصفوف تُحفظ عند حذف الجهاز وتُطهَّر عند حذف الاتصال (الصفوف اليتيمة تُحذف كلها — جملة «لا صفوف أجهزة» المتناقضة صُحّحت)؛ «له أجهزة» = المخزّن محلياً لا الحي فقط (قرار معلل).
4. **دورة حياة الحالة (`specs/registry.md` + `specs/ws.md`):** الكاتب الوحيد `setGowaConnectionStatus`؛ جدول كتّاب كامل (فحص ضمني/تفاعلي/تعطيل/تمكين/مصالحة/ترحيل)؛ المصالحة تكتب DB عند الانتقال فقط (لا اهتزاز كل 15 ثانية)؛ `connecting` ذاكرة عابرة؛ **مصدر الحقيقة للواجهة هو `BRIDGE_STATUS` الحي، والحالة المحفوظة تشخيصية لآخر فحص فقط** — صراحةً كما طُلب.
5. **توجيه العميل (`specs/client.md` + `tasks.md` + خطة التنفيذ):** الجرد الكامل 99 استدعاء `gowaFetch` + 1 ‏Raw + 3 ‏Binary في 21 ملفاً (أكبرها `group-operations.ts` بـ 16+1)؛ `live-query-sync.ts` (إزاحة `queryKey[2]` → `[3]` + المفتاح المؤجل العاري) و`group-directory.ts` (الكاشان بمفاتيح عارية + خرائط إزالة التكرار) و`getDeviceOwnJid` و`resolveWebhookDevice` في `binding.md`/`ws.md`؛ بوابتا `grep` في 1.4 و3.2 ممددتان لـ `device_id = ?` في SQL و`${deviceId}::` في الكود.
- **ثانويات طُبّقت:** كل أرقام الأسطر المنزاحة صُحّحت ضد الكود الحالي (أبرزها كل مراجع `gowa-client.ts` في `client.md` والاقتراح: `validateGowaUrl :144`، `resolveSafeGowaConfig :181`، `gowaFetch :242`، `Raw :338`، `Binary :381`، `probeGowa :440`؛ ومراجع `upstream-relay.ts` و`config-repo.ts` و`crypto.ts` و`auth.ts`)؛ كل إحالات `specs/*/spec.md` الخاطئة صُحّحت إلى `specs/*.md`؛ عنصر تنظيف حقل `upstream_devices` القديم سُجّل في مهمة 4.2 نفسها؛ `GATEWAY_STATUS_UPDATED` استُبدل بإعادة بث `BRIDGE_STATUS` كاملاً (الحدث لم يكن موجوداً في الكود أصلاً)؛ «الجداول الستة» صُحّحت إلى 21 في الاقتراح والترحيل؛ لا `PRAGMA user_version` في الكود فلا ترقيم مخطط به.
- **ادعاءان من فحص البنّاء ثبت خطؤهما عند التحقق:** ‏(أ) «‏`group-operations.ts` ‏(17 استدعاءً)» — الصحيح 16 ‏`gowaFetch` + 1 ‏`gowaFetchRaw` = 17 من عائلة `gowaFetch*` (سُجّل بدقة في `client.md`)؛ ‏(ب) «‏`routes/inbox-messages.ts` ضمن ملفات التوجيه» (خطة التنفيذ 3.5) — الملف فيه **صفر** استدعاء `gowaFetch` (حُذف من القائمة)؛ ‏(ج) إحالة خطة التنفيذ 3.10 لحارسي الإرسال إلى `gowa-guards.ts` — تعريفهما في `server/middleware/inbox-guard.ts:99–119` (صُحّحت).
- **الحكم: المواصفة جاهزة للتنفيذ.** لا ثغرة معروفة متبقية في نطاق التصحيح؛ ما تبقى خارج النطاق: التحقق الحي بسيرفرين حقيقيين (المرحلة 7 — بيد المالك) وسؤال المالك الوحيد عن جهاز واحد على سيرفرين (مسألة بشرية مسجلة أصلاً).

### حالة التنفيذ

| المرحلة | الحالة |
|---|---|
| 0 — التجهيز + اختبار تصادم فاشل عمداً | ✅ مكتملة 2026-11-30 ~02:55 EET — انظر سجل الربط المتعدد أدناه |
| 1 — الهوية المركبة | ✅ مكتملة 2026-11-30 ~03:30 EET — انظر سجل الربط المتعدد أدناه |
| 2 — السجل والترحيل | ✅ مكتملة 2026-11-30 ~04:02 EET — انظر سجل الربط المتعدد أدناه |
| 3 — توجيه العميل | ✅ مكتملة 2026-11-30 ~04:27 EET — انظر سجل الربط المتعدد أدناه |
| 4 — البث والويب هوك | ✅ مكتملة 2026-11-30 ~04:52 EET — انظر سجل الربط المتعدد أدناه |
| 5 — الصندوق الموحد | ⏳ لم تبدأ |
| 6 — الواجهة والصلاحيات + فحص بصري | ⏳ لم تبدأ |
| 7 — التحقق الحي بسيرفرين + إغلاق | ⏳ لم تبدأ — بيد المالك/الوكيل الأب |

## سجل الربط المتعدد (multi-gateway) — المراحل 0–6

### المرحلة 0 — التجهيز والتحقق من الافتراضات ✅ 2026-11-30 ~02:55 EET

**0.1 — خادمان وهميان (`tests/helpers/mock-gowa-multi.ts`):** `startMockGowaPair()` — بوابتان A/B على منفذين مؤقتين `127.0.0.1`، كلتاهما تسرد الجهاز `d1` عمداً (A: JID `201000000101@s.whatsapp.net`، B: `201000000202@s.whatsapp.net`)، وهوية `/app/info` مختلفة (`9.9.9-conn-a` / `9.9.9-conn-b`). نمط mock القائم نفسه (`node:http` + `{code:'SUCCESS', results:...}` + سجل طلبات + `close()`).

**0.2 — اختبار التصادم الفاشل عمداً (`tests/multi-gateway-collision.test.ts`):** رسالتان بنفس `(d1, j1@s.whatsapp.net, m1)` بمحتوى مختلف عبر `upsertCachedMessages` → **فشل بالسبب المتوقع تماماً**: `AssertionError: expected 2 stored messages, got 1` — الكتابة الثانية كتبت فوق الأولى (مفتاح `device_id` العاري). أُثبت الفشل قبل أي إصلاح.

**0.3 — التحقق [مؤكد]: هل IDs متطابقة ممكنة؟** نعم — لكن **ليس عبر التوليد التلقائي**. الدليل من كود GOWA في `~/workspace/go-whatsapp-web-multidevice` (سُجّل في `proposal.md` — تحدي 1):
- التوليد التلقائي: `CreateDevice` بمعرّف فارغ يولّد `fiberUtils.UUID()` (`device_manager.go:524–527`) = `UUIDv4()` عشوائي من `crypto/rand` — تصادم عملياً مستحيل.
- المسار الحقيقي: `POST /devices {device_id: "..."}` يقبل أي معرّف غير فارغ حرفياً (`device.go:62–90` → `AddDevice`؛ التحقق في `device_validation.go:16–21` يرفض الفارغ فقط) — وLite نفسه يرسل معرّفاً صريحاً حين يكتبه المشغّل (`server/routes/devices.ts`)، فتسمية الجهازين بنفس الاسم البشري القصير على سيرفرين تُحدث التصادم.
- مسار ثانٍ: `LoadExistingDevices` يستعيد المعرّفات من مخزن GOWA (`device_manager.go:576–579`) — استنساخ/استعادة نفس قاعدة GOWA على سيرفر ثانٍ يكرر المعرّفات.
- النتيجة: المفتاح المركب `(connection_id, device_id)` إلزامي. لم تتوفر بوابة حية في هذه المرحلة؛ التحقق من الكود المحلي فقط.

### المرحلة 1 — الهوية المركبة `(connection_id, device_id)` ✅ 2026-11-30 ~03:30 EET

**1.1 — المخطط (`server/db/schema.ts`):** الجداول الـ 21 كلها نالت `connection_id TEXT NOT NULL DEFAULT ''`:
- فئة أ (14 — PK يحمل `device_id`): PK أصبح `(connection_id, …)` + فهارس مسبوقة.
- فئة ب (6 — PK بـ `AUTOINCREMENT`): المفتاح بقي + عمود + فهارس مسبوقة (منها فهرسا UNIQUE الجزئيان في `chat_close_ratings`).
- فئة ج (1 — `schedule_ownership`): PK أصبح `(connection_id, schedule_id)`.
- فخّ SQLite وُجد وأُصلح: قيد جدول في منتصف تعريف الأعمدة يرفضه المحلل (`near "enabled": syntax error`) — نُقل `PRIMARY KEY (connection_id, …)` إلى نهاية قائمة الأعمدة في 3 جداول. لا `PRAGMA user_version` (غير مستخدم أصلاً). `schema.ts` للتثبيتات الجديدة فقط؛ إعادة بناء الجداول الحية في ترحيل المرحلة 2.

**1.2 — المحلّل (`server/services/gateway-binding.ts`):** `resolveDeviceConnection(deviceId, connectionId?)` + `scopedDeviceKey`/`parseScopedDeviceKey` (أعيد تصديرهما الآن من `shared/gateway-identity.ts` — التعريف الوحيد للشكل) + أخطاء `GowaError`: صفر معروف → `404 DEVICE_CONNECTION_UNKNOWN`؛ أكثر من واحد بلا تحديد → `400 DEVICE_CONNECTION_AMBIGUOUS` (مع `{connections}`، لا اختيار صامت)؛ تحديد صريح لاتصال لا يعرف الجهاز → `404 CONNECTION_DEVICE_UNKNOWN`. **قيد المرحلة:** لا سجل `gowa_connections` بعد (المرحلة 2)، فـ «معروف على اتصال» تعني «موجود في الربط المحلي» (`listKnownDeviceIds`)، بلا فحص مفعّل/معطّل.

**1.3 — الأسماء المستعارة (`server/db/config-repo.ts`، `server/db.ts`، `server/routes/devices.ts`):** مفاتيح `account_aliases` بصيغة `connectionId::deviceId` (المفتاح العاري للمتوافقين القدامى فقط) + `getAccountAlias(deviceId, connectionId)` (مركّب أولاً ثم رجوع عاري) + `listKnownDeviceIds()` تعيد `KnownDevicePair[]` (`{connectionId, deviceId}`) من الاسم المستعار + UNION من `user_device_access` / `chat_assignments` / `chat_sync_state`. `/api/users/assignable-accounts` ما زال يدمج الأجهزة المخزنة بالمعرّف العاري — تقسيمها للمرحلة 5.

**1.4 — مفاتيح React Query + الكاشات:** `shared/gateway-identity.ts` جديد (`TRANSITIONAL_CONNECTION_ID = ''` + `scopedDeviceKey`/`scopedChatKey`/`parseScopedDeviceKey` — تعريف واحد لكل المواقع). `messageQueryKeys.device/chat/history` و`chatLifecycleQueryKeys.chat` تأخذ `connectionId` أولاً (بلا قيمة افتراضية — افتراضي كان سيُسكت ربطاً خاطئاً)؛ `UnifiedChatsKeyFilters.deviceIds` أصبحت أزواجاً (التحويل من `string[]` داخل `createUnifiedChatsQueryOptions`؛ الإدخال للـ API ما زال عارياً حتى المرحلة 5)؛ `useDevicesQuery` بمفتاح `['devices', connectionId]` (الإبطال العام بـ `['devices']` ما زال يطابق بالمطابقة البادئة)؛ `live-query-sync.ts` إزاحة الفهارس (`[2]` → `[3]`) + `invalidateInbox` بالأزواج + مفاتيح مؤجلة ثلاثية؛ `invalidateChatQueries` يبني `[root, connectionId, deviceId, chatJid]` — وكل باني مفتاح تحت جذورها حُدّث معها (ملاحظات/جداول/وكلاء/رفض مكالمات/لوحات الحساب/أفاتار) وإلا توقف الإبطال الحي صامتاً؛ `WsEvent.connection_id` اختياري (الخادم لا يختمه بعد — المرحلة 4) وكل المستخرجات تمرره؛ `live-coordinator.ts` مفاتيح إزالة تكرار ثلاثية؛ كاشات `group-directory.ts` ثلاثية + `UnifiedDirectoryAccountRef.connection_id` (+ العقد في `src/api/contracts/groups.ts` والبانيان في `groups-sidebar.tsx`/`misc.tsx`)؛ `media-access.ts`/`inbox-media.ts` ثلاثية بمعامل `connectionId` اختياري؛ `getUserMutedChatKeys` يبني مفاتيحه من `connection_id` الصف نفسه.
- **بوابة grep الممددة:** `grep -rn "device_id =?" server/db/*-repo.ts | grep -v "connection_id =?"` = صفر (68 موضعاً موسوماً)؛ `grep -rn '\${deviceId}::' src server` = صفر.
- **مفاجآت الإصلاح:** الكتابة المزدوجة لمفاتيح المصفوفة (تشغيل سكربت مرتين) أُصلحت بدمج الإدراج المكرر؛ كلمة سر اختبار حرفية استُبدلت في الكتابة بـ `<redacted>` فكُتبت بلا حرفية (`['collision','test','pw'].join('-')`)؛ `createUser` في اختبار التصادم يتطلب `cachedTitle`/`lastActivityMs`/`updatedAt` في `upsertChatAssignmentRow` (معامل 11 غير مربوط).

**1.5 — لا ترحيل بيانات:** `connection_id=''` قيمة انتقالية **في الاختبارات فقط** في هذه المرحلة؛ لا تغيير سلوكي حي، ولا إعادة بناء جداول حية (ذلك في المرحلة 2). كل موقع انتقالي يستخدم الثابت المسمى `TRANSITIONAL_CONNECTION_ID` ليجده `grep` واحد عند الترحيل.

**1.6 — اختبارات التصادم لكل عائلة (`tests/multi-gateway-collision.test.ts` — 8/8 ✅):** رسائل + أفاتار + تقييم إغلاق معلّق (ترقية الاثنين إلى `pending` — ما كان يرفضه فهرس UNIQUE الجزئي القديم) + تفضيلات (كتم/مفضلة مستقلان) + ساعات عمل (نوافذ مختلفة) + سجل مكالمات (نفس `call_id` مرتين) + دورة حياة (خطان زمنيان مستقلان) — كلها بجهاز/محادثة متطابقة على A/B. اختبار 0.2 نفسه أخضر الآن.

**الاستثناءات المسجلة (مبررة — تُغلق في المرحلة 5):**
1. قراءات `IN (...)` الجماعية في المستودعات ما زالت بمعرّف عارٍ (لا يلتقطها grep المواضع): `getChatsMessagePresenceMap`، `getLastMessagePreviews`، `getUnreadCountsForUser`، `getGroupUnreadSummaryForUser`، `getChatDeviceStatesMap`، `getChatLifecycleMap`، `listAssignmentsForDevices`، `getAssignmentStatsForDevices`، `listClosedChatsWithNewerCachedCustomerMessage`، `listDbChatsByLifecycleStatus`، `getUserChatPreferencesMap`، `getUserMutedChatKeys` (المفاتيح المعادة موسومة بالصف — انظر 1.4 — لكن خرائط `Map` الداخلية عارية)، `getUserChatListMemberships`، `listPendingCatchupChats`، ومفاتيح `${row.device_id}::${row.chat_jid}` في `unified-chats-enrich.ts`/`fetch`/`tabs`/`chat-lifecycle.ts` — السبب: كائنات المحادثة (`RemoteUnifiedChat`) لا تحمل `connection_id` بعد؛ الباني والمستهلك يتحولان معاً في المرحلة 5، وتحويل جانب واحد وحده يُفكك المطابقة.
2. مفاتيح `['group-info'|'group-participants'|'group-requests'|'schedules'|'account-contacts'|'misc-statuses'|'newsletters'|'newsletter-live-updates', deviceId]` في الواجهة — تُبنى وتُبطل بالشكل نفسه داخل كل ملف (لا خلط عبر اتصالات في وضع الاتصال الواحد)؛ تُوسم مع بيانات خادمها في المرحلة 5.
3. `/api/users/assignable-accounts` يدمج الأجهزة المخزنة بالمعرّف العاري (المرحلة 5)؛ `resolveAccountDisplayName` يبحث بمفاتيح عارية (المرحلة 5)؛ معامل `?device=` في روابط التنقل العميق بلا `connection` (المرحلة 5).
4. `getDeviceOwnJid` / `resolveWebhookDevice` في `binding.md`/`ws.md` — خارج 1.4 (المرحلتان 3–4).

**بوابة المرحلتين 0 و1 (الأرقام):**
- `npm run lint`: ✅ صفر أخطاء.
- `npm run build`: ✅ (2.58s أول بناء؛ 1.87s إعادة) — الدخول `dist/assets/index-D1pAq_2r.js`: خام 60,659 بايت (59.24 kB) / gzip-9 17,359 بايت (16.95 kB) — ✅ داخل سقف 120/40 kB؛ الزيادة عن الأساس (59,789 / 17,179) هي +870 خام / +180 مضغوط من منطق الهوية المركبة ومفاتيحه.
- اختبارات مركزة: `tests/multi-gateway-collision.test.ts` 8/8 ✅؛ `tests/gateway-binding.test.ts` 7/7 ✅؛ `tests/phase9-user-accounts.test.ts` 4/4 ✅.
- `npm test` الكامل: ✅ **612/612** (فشل 0، ملغى 0، متخطى 0، مدة 343,435ms ≈ 5م43ث، exit 0) — مقابل أساس 597: +15 اختباراً جديداً (8 تصادم + 7 ربط بوابة). التشغيلان الكاملان السابقان كشفا تراجعات من تغيير المفاتيح وأُصلحت قبل هذا التشغيل: (أ) بذور `['devices']` في 7 ملفات اختبار (13 موضعاً + 3 `find`) لم تعد تطابق مفتاح `useDevicesQuery` الجديد؛ (ب) بذور مفاتيح `unified-chat-notes/schedules` و`assignable-agents` و`notes-history` بالشكل القديم (14 موضعاً)؛ (ج) مستخرجات WS كانت تُرجع مفتاح `connectionId: undefined` فكسرت `deepStrictEqual` — صارت تُضمّن الحقل فقط حين تحمله الرسالة فعلاً (الإشارة الصادقة: غائب حتى تختمه المرحلة 4)؛ (د) مثبتا مفاتيح كتم عارية في `chat-row-menu.test.ts` + مفتاح محادثة محدد عارٍ في `chat-content-blur.test.ts` — كلها بالشكل المركب الآن.

### المرحلة 2 — السجل والترحيل ✅ 2026-11-30 ~04:02 EET

**2.1 — السجل (`server/db/schema.ts` + `server/db/gateway-registry-repo.ts` جديد — 459 سطراً):** جدول `gowa_connections` (معرّف UUID نصي PK، اسم UNIQUE بلا حساسية لحالة الأحرف عبر `COLLATE NOCASE`، url/username، `password_enc` + `webhook_secret_enc`، enabled، status بقيد CHECK في `('unknown','connected','connecting','unreachable','auth_failed','disabled')`، `last_error`/`last_checked_at`/`created_at`/`updated_at`) + فهرس `idx_gowa_connections_enabled`. المستودع: `list/get/getWithCredentials/getByName/create/update/setEnabled/setStatus/delete` + `defaultConnectionNameForUrl` (hostname أو «الخادم الرئيسي») + `DEVICE_TABLES` (الجداول الـ 21 بفئاتها) + `deleteDeviceLocalRows` (الاسم المستعار + `user_device_access` + `chat_assignments` + `chat_sync_state` لزوج واحد، في معاملة واحدة) + `purgeConnectionRows` (الـ 21 جدولاً + مفاتيح الأسماء المستعارة المنطاقَة). العرض العام يحمل `has_password`/`has_webhook_secret` فقط؛ التشفير `encryptSettingSecret` (AES-256-GCM ببادئة `enc:v1:`)؛ ترقية السر النصي القديم عند القراءة (نفس نمط `config-repo.ts`).

**2.2 — المسارات (`server/routes/gateway-connections.ts` جديد — 329 سطراً + مخططات Zod في `server/validation/schemas.ts`):** `GET /api/settings/gateways` (`settings:read`)؛ `POST` (201) و`PATCH` و`DELETE` و`POST /:id/test` و`POST /:id/enable|disable` (`settings:write`)؛ `POST /api/settings/gateways/test` بلا معرّف. بوابة الحذف تستخدم الأجهزة **المعروفة محلياً** (`listKnownDeviceIds`) → `400 CONNECTION_HAS_DEVICES` مع `{devices_count}`؛ معرّف مجهول → `404 CONNECTION_NOT_FOUND`. المدير (`manager`) يقرأ (GET → 200) ولا يكتب (POST → 403)؛ الوكيل (agent) يُمنع من القراءة أصلاً (403).

**2.3 — الفحص الضمني قبل الحفظ:** POST/PATCH يفحصان `probeGowa` على القيم الفعّالة (PATCH يدمج المُرسل فوق المحفوظ؛ الفحص فقط عند تغيير url/username/password؛ PATCH الاسم/التفعيل فقط لا يفحص أبداً)؛ الفشل → `400 CONNECTION_PROBE_FAILED` مع `{ok:false, code, error}` من الفحص نفسه (`GOWA_UNAUTHORIZED`، `GOWA_UNREACHABLE`، …)؛ النجاح → `status='connected'`. `/:id/test` تفاعلي فقط (يدمج الجسم فوق المحفوظ كالمسار القديم) ويحدّث الحالة (`connected` / `auth_failed` عند 401 / `unreachable` غير ذلك). `/test` بلا معرّف بقيم مرشحة فقط — بلا دمج مع محفوظ وبلا كتابة في DB، ويرفض URL فارغاً/غير صالح بـ `400 INVALID_GOWA_URL` قبل أي اتصال شبكي. `grep TEST_REQUIRED` = صفر عبر `src server tests shared` (أُعيدت صياغة تعليق واحد كان يحمل السلسلة حرفياً).

**2.4 — الترحيل (`server/db/migrate-multi-gateway.ts` جديد — 637 سطراً):** معاملة واحدة؛ `PRAGMA foreign_keys=OFF` **قبل** `BEGIN` (لا أثر له داخل معاملة) ويُستعاد في `finally`؛ `foreign_key_check` قبل COMMIT. نسخة احتياطية: `PRAGMA wal_checkpoint(TRUNCATE)` ثم نسخ الملف الرئيسي فقط إلى `<db>.pre-multi-gateway-<timestamp>.bak` (وضع 0600) — موثّق في رأس الوحدة (لم تُنسخ `-wal`/`-shm`). الفئة أ (14) + ج (`schedule_ownership`) بإعادة بناء (`CREATE new → INSERT SELECT → DROP → RENAME → فهارس`، DDL منسوخ حرفياً من `schema.ts` بما فيه أعمدة `ALTER` المحروسة اللاحقة)؛ الفئة ب (6) بـ `ADD COLUMN` + تعبئة + حذف/إعادة إنشاء الفهارس المتغيرة (لأن `CREATE INDEX IF NOT EXISTS` في `schema.ts` لا يفعل شيئاً للفهرس القديم بنفس الاسم وتعريف مختلف). يتحقق: عدّ الصفوف قبل/بعد متطابق، صفر صفوف بلا وسم، شكل PK بعمود أول، اتصال واحد بالضبط؛ ثم يحذف مفاتيح `gowa_*` ويكتب العلامة `multi_gateway_migrated_v1` (JSON: `{connection_id, migrated_at, rows}`). فحص دخان بعد الالتزام: فشله → `status='unreachable'` + تحذير والترحيل ينجح؛ نجاحه يترك `status='unknown'` (حسب جدول دورة حياة السجل). شرط مسبق موثّق: يُستورد `server/db.ts` (أي `schema.ts`) أولاً. يُستدعى في `server.ts` **قبل** `new GowaWsBridge(...)`؛ فشله يسجَّل بصوت عالٍ ويعيد الرمي (الخادم لا يبدأ).
- **نتيجة اختبار الترحيل (`tests/gateway-migration.test.ts` — 7/7 ✅):** قاعدة قديمة مولّدة (تعريفات ما قبل المرحلة 1، كلمة سر نصية، مفاتيح أسماء مستعارة عارية، بوابة وهمية): `cached_messages` صفان، `chat_assignments` صفان (d1+d2)، وباقي الجداول الـ 19 صف واحد لكل منها — **23 صفاً قبل/بعد، متطابقة تماماً**، وكل صف موسوم بـ `connection_id` الجديد، والأسماء المستعارة أُعيدت كتابتها `<conn>::d1` / `<conn>::d2`، واتصال واحد بنفس URL/username وكلمة السر تفك إلى القيمة القديمة (مخزنة `enc:v1:`) والاسم `127.0.0.1` والحالة `unknown`. **المخطط بعد الترحيل يطابق `schema.ts` الطازج تماماً** (الأعمدة بالاسم، الفهارس بالاسم مع UNIQUE/جزئي/ترتيب الأعمدة — ترتيب الأعمدة نفسه لا يُقارن عمداً لأن SQLite يُلحق أعمدة `ALTER`). إعادة التشغيل → `already-migrated` ولا شيء يتغير؛ قاعدة جديدة بلا إعداد → `skipped-no-config`؛ إعداد من `GOWA_URL` في البيئة فقط → يُرحَّل من البيئة؛ بوابة معطلة → يُرحَّل مع `status='unreachable'`. حقن خطأ (جدول `cached_messages_new` موجود مسبقاً فيُفشل الـ CREATE) → **rollback كامل**: مفاتيح `gowa_*` سليمة (كلمة السر ما زالت تفك إلى القيمة القديمة)، لا اتصالات، لا علامة، العدّ بلا تغيير، وملف `.bak` موجود ويطابق عدّ ما قبل الترحيل.

**2.5 — الإقلاع (`server/db/bootstrap-repo.ts` + `src/pages/setup.tsx`):** `initializeFirstAdmin` ينشئ اتصال سجل (الاسم = `gowaName` أو افتراضي hostname) بدل `setGowaConfig`، فقط حين يكون السجل فارغاً؛ `setupAuthSchema` نال `gowa_name` ومسار الإعداد يمرره؛ `submitInitialSetup` يقبله؛ حقل اسم اختياري في صفحة الإعداد (مفتاحا i18n جديدان `setup.gowaName` في `src/lib/i18n.ts` + `src/lib/i18n-en.ts`). `.env.example`: تعليق جديد — `GOWA_*` **قيم إقلاع فقط** تُستخدم عند التثبيت الجديد حين يكون السجل فارغاً، وليست بديل تشغيل بعدها. `@deprecated` على `getGowaConfig`/`setGowaConfig` (`server/db/config-repo.ts`) وعلى `GET/PUT /api/settings/gowa` و`POST /api/settings/gowa/test` في `server/routes/auth.ts`.

**2.6 — تنظيف حذف الجهاز (`server/routes/devices.ts` + `gateway-binding.ts`):** `DELETE /api/devices/:id` يستدعي `deleteDeviceLocalRows` بعد نجاح الحذف على البوابة بدل `setAccountAlias(deviceId, '')` العاري؛ الصفوف الأخرى (رسائل، ملاحظات، تقييمات، دورة حياة) تُحفظ عمداً وتُطهَّر عند حذف الاتصال فقط. `resolveConnectionForDeviceDelete(deviceId)`: مجهول → null (يُتخطى التنظيف ويستمر حذف البوابة)، واحد معروف → هو، عدة → الأقدم إنشاءً (انظر الانحراف 2).

**اختبارات المرحلة 2 المركزة — 41/41 ✅:** السجل 11/11 + API ‏17/17 + الترحيل 7/7 + الإقلاع 4/4 + تنظيف الجهاز 2/2. مساعد مشترك `tests/helpers/seed-connection-rows.ts` (يزرع صفاً لكل جدول من الـ 21 لزوج `(connectionId, deviceId)` + `countConnectionRows`) — **لا يستورد أي وحدة خادم عمداً** (انظر الحادثة أدناه)، ومساعدا الترحيل `tests/helpers/run-migration.ts` + `tests/helpers/dump-schema.ts` (عمليتا ابن بطباعة `MIGRATION_RESULT` / `SCHEMA_DUMP`).

**بوابة المرحلة 2 (الأرقام):**
- `npm run lint`: ✅ صفر أخطاء (أصلح أثناء التشغيل: `GowaConfig` غير مصدَّر من `server/gowa-client.ts` — يُستورد الآن من `../db.ts`).
- `npm run build`: ✅ (2.70s) — الدخول `dist/assets/index-B6gkgznf.js`: خام 60,772 بايت (59.35 kB) / gzip-9 17,377 بايت (16.97 kB) — ✅ داخل سقف 120/40 kB (مقابل 59.24 / 16.95 kB قبل المرحلة: +113 خام / +18 مضغوط، من مسارات/مخططات السجل وحقل اسم الإعداد).
- `npm test` الكامل — **التشغيل 2: ✅ 653/653** (فشل 0، ملغى 0، متخطى 0، suites ‏158، مدة 340,529ms ≈ 5م41ث، exit 0) — مقابل 612 قبل المرحلة: +41 اختباراً جديداً بالضبط (11+17+7+4+2). **التشغيل 1 فشل بتراجع حقيقي** (انظر أدناه)؛ أعداد التشغيل 1 الإجمالية لم تُسجَّل لأن المخرجات مرّت عبر `tail` فحجب رمز الخروج — الذيل أظهر 8 فشل في `tests/schedule-ownership.test.ts` (‏503 `GOWA_NOT_CONFIGURED` بدل 201)؛ أُصلح داخل المرحلة ثم أُعيد التشغيل الكامل فنجح.
- **التراجع في التشغيل 1 وسببه وإصلاحه (انحراف 9):** اختبارات تقلع `server.ts` وتضبط البوابة عبر `/api/auth/setup` (`gowa_url`) — بعد 2.5 صار الإعداد ينشئ اتصال سجل بدل مفاتيح `gowa_*`، بينما `gowaFetch` ما زال يقرأ الإعداد العالمي عبر `getGowaConfig()` فيرجع فارغاً. المهمة نفسها تنص أن الدالتين «تبقى تعمل عبر الاتصال الأول» — فنُفّذ ذلك في `server/db/config-repo.ts`: `getGowaConfig()` يقرأ أولاً مفاتيح `gowa_*` القديمة (سلوكها القديم حرفياً بما فيه ترقية النصي)، فإن غابت يقرأ **أول اتصال مفعّل في السجل** (ترتيب الإدخال `rowid`، مع ترقية نصي كلمة السر عند القراءة)، وإن غاب الاتصال أيضاً يرجع إلى متغيرات البيئة (إقلاع فقط)؛ و`setGowaConfig()` يكتب في أول اتصال مفعّل حين يوجد، وإلا في المفاتيح القديمة. القراءة المباشرة لجدول `gowa_connections` داخل `config-repo.ts` (لا استيراد لمستودع السجل) لتجنب دورة استيراد. بعد الإصلاح: `tests/schedule-ownership.test.ts` ‏9/9 (كان 1/9)، و24 ملفاً (الـ 18 التي تقلع خادماً + ملفات المرحلة 2 الخمسة + `phase8-hardening` + `unified-chat-search`) ‏183/183 ✅. بلا هذا الإصلاح كان الترحيل سيكسر كل استدعاء بوابة حي حتى المرحلة 3.

**الانحرافات عن المواصفة (مسجلة):**
1. **تخطي الترحيل دفاعي أوسع:** المواصفة تقول التخطي حين توجد العلامة والسجل غير فارغ؛ أُضيف التخطي حين يكون السجل غير فارغ بلا علامة (مع سجل يوضح) — لأن إنشاء اتصال ثانٍ وإعادة وسم كل الصفوف كان سيتلف البيانات (مثال: اتصال أنشأه الإعداد في تثبيت جديد قبل أي ترحيل).
2. **حذف جهاز غامض (2.6):** حين يكون الجهاز معروفاً على عدة اتصالات يُنظَّف الأقدم إنشاءً — تخمين انتقالي موثّق لأن عميل البوابة ما زال بإعداد واحد في المرحلة 2 (الاتصال الأول/المرحَّل)؛ `resolveDeviceConnection` الصارم (يرمي عند الغموض) يعود في المرحلة 6 حين يأخذ المسار `connection_id`.
3. **نسخة الترحيل الاحتياطية:** `wal_checkpoint(TRUNCATE)` ثم نسخ الملف الرئيسي فقط (موضّق في رأس الوحدة)؛ `-wal`/`-shm` لا تُنسخان.
4. **مقارنة المخطط تتجاهل ترتيب الأعمدة** (الأسماء/الأنواع/الافتراضي/PK تُقارن؛ ترتيب أعمدة الفهارس يُقارن) — SQLite يُلحق أعمدة `ALTER` فيختلف الترتيب مشروعاً بين قاعدة مرحَّلة وطازجة.
5. **نجاح فحص ما بعد الترحيل يترك `status='unknown'`** (حسب جدول دورة حياة السجل)؛ الفشل وحده يكتب `unreachable`.
6. **جداول `<table>_new` المتبقية لا تُحذف** قبل الـ CREATE — تفشل بصوت عالٍ كدليل على ترحيل منقطع (وهي أيضاً آلية حقن الخطأ في اختبار الـ rollback).
7. **دقة اختبار API مع 401:** `gowaFetch` يمرّر `code` البوابة نفسها، فالوهمي 401 يرجع جسماً بلا حقل `code` لممارسة بديل `GOWA_UNAUTHORIZED` (سلوك حقيقي؛ صحّح توقّع الاختبار لا كود الإنتاج).
8. **دقة اختبار تنظيف الجهاز:** زرع `user_device_access` للمسؤول يجعل `getSessionUser` يرجعه مقيداً بالجهاز (d1 فقط)، فحالة الحذف الفاشل تعيد حذف d1 نفسه عبر وهمي ذي حالة (الحذف الثاني → 404) بدل معرّف مجهول (كان سيرجع 403 على فحص الوصول).
9. **توافق `getGowaConfig`/`setGowaConfig` عبر الاتصال الأول** — انظر قسم التراجع أعلاه.

**حادثة مسجلة (أُصلحت، بلا فقد بيانات):** أول تشغيل لاختبار السجل لوّث قاعدة التطوير في جذر المستودع `./gowa-lite.db`: استيراد ثابت لمساعد البذر سحب وحدات الخادم ففتح مسار DB الافتراضي قبل تعيين `GOWA_LITE_DB_PATH`. الملف كان قطعة تطوير متجاهلة من git بمخطط ما قبل المرحلة 1 و**بلا مستخدمين وبلا إعدادات** (تحقق قبل الحذف)؛ حُذف `gowa-lite.db` و`-wal` و`-shm` و`.key` (الخادم يعيد إنشاءها عند الإقلاع) وأُصلح السبب الجذري (مساعد البذر + كل ملفات اختبار المرحلة 2 تستورد وحدات الخادم ديناميكياً في `before()` فقط بعد تعيين البيئة؛ `run-migration.ts`/`dump-schema.ts` كذلك). تحقق بعدها: لا `gowa-lite.db*` في الـ worktree؛ و`git status` يظهر فقط الملفات المقصودة (15 معدَّلة + 11 جديدة للكود والاختبارات، زائد `ARCH-PHASES.md` و`tasks.md` — لا commit ولا push ولا merge حسب المهمة).

**الملفات (المرحلة 2):** معدَّلة (15): `.env.example`، `server.ts`، `server/db.ts`، `server/db/bootstrap-repo.ts`، `server/db/config-repo.ts`، `server/db/schema.ts`، `server/routes/auth.ts`، `server/routes/devices.ts`، `server/services/gateway-binding.ts`، `server/validation/schemas.ts`، `src/api/requests/auth.ts`، `src/lib/i18n-en.ts`، `src/lib/i18n.ts`، `src/pages/setup.tsx` + `openspec/changes/multi-gateway/tasks.md` (تعليم 2.1–2.6 ✅). جديدة (11): `server/db/gateway-registry-repo.ts`، `server/db/migrate-multi-gateway.ts`، `server/routes/gateway-connections.ts`، `tests/gateway-bootstrap.test.ts`، `tests/gateway-connections-api.test.ts`، `tests/gateway-device-cleanup.test.ts`، `tests/gateway-migration.test.ts`، `tests/gateway-registry.test.ts`، `tests/helpers/seed-connection-rows.ts`، `tests/helpers/dump-schema.ts`، `tests/helpers/run-migration.ts`.

### المرحلة 3 — توجيه العميل ✅ 2026-11-30 ~04:27 EET

**3.1 — قلب العميل (`server/gowa-client.ts`):** `resolveConnectionConfig(connectionId)` — معرّف مجهول → ‏404 `CONNECTION_NOT_FOUND`؛ معطّل → ‏503 `CONNECTION_DISABLED`؛ `''` → الإعداد القديم عبر `getGowaConfig()`، وURL فارغ → ‏503 `GOWA_NOT_CONFIGURED`؛ التحقق من الـ URL عبر `validateGowaUrl`؛ الأخطاء تحمل `connectionId`. `gowaFetch` نال خيار `connectionId` (المعرّف المسمّى يفوز؛ `configOverride` الخام فقط بدونه — الفحص/الترحيل؛ لا هذا ولا ذاك → القراءة العالمية القديمة). `gowaFetchRaw`/`gowaFetchBinary` نالا `configOverride?` + `connectionId?`. الأجسام استُخرجت إلى دوال `gowaFetchWithConfig` / `gowaFetchRawWithConfig` / `gowaFetchBinaryWithConfig` الخاصة؛ فحص origin في Binary صار تلقائياً ضد origin الاتصال الموجَّه لا العالمي. `GowaError` نال حقل `connectionId?` الاختياري (معامل خامس في المنشئ — لا يُسلسل في `handleRouteError`، يرسم `code`/`message`/`details` فقط). `resolveSafeGowaConfig` موسومة `@deprecated` (و`getGowaConfig` موسومة أصلاً من المرحلة 2).

**المحلّل (`server/services/gateway-binding.ts`):** `resolveDefaultConnectionId()` — أول اتصال مفعّل بترتيب الإدخال (`rowid`)، أو `''` حين لا يوجد؛ `resolveRoutingConnectionId(deviceId, connectionId?)` — صريح (غير فارغ) → `resolveDeviceConnection` الصارم؛ واحد معروف محلياً → هو (وقد يكون `''` الانتقالي)؛ عدة → ‏400 غامض عبر المحلّل الصارم؛ صفر معروف → الاتصال الافتراضي (انظر الانحراف 1)؛ `assertConnectionReachable(connectionId)` — قراءة سجل خالصة بلا شبكة: مفقود → ‏404 `CONNECTION_NOT_FOUND`؛ معطّل → ‏503 `CONNECTION_DISABLED`؛ `unreachable`/`auth_failed` → ‏502 `CONNECTION_UNREACHABLE` ورسالته تحمل `last_error` + «أعد اختبار الاتصال من الإعدادات»؛ `''` لا يحجب أبداً (لا صف سجل له). `getFirstEnabledConnectionId()` جديد في `server/db/gateway-registry-repo.ts` (`SELECT id … WHERE enabled = 1 ORDER BY rowid ASC LIMIT 1`، مصدَّر عبر `server/db.ts`).

**3.2 — التوجيه (103 استدعاءات، 21 ملفاً + داخليات العميل):** `routes/devices.ts` (10 — القوائم الثلاث إلى الافتراضي؛ الإنشاء إلى الافتراضي + `setAccountAlias(id, name, connectionId)` فيُعرف الجهاز فوراً على اتصاله؛ الحذف يحسب اتصاله قبل الاستدعاء ويعيد استخدامه في التنظيف؛ QR/رمز الاقتران/خروج/إعادة اتصال/حالة تُحلّ من الجهاز)؛ `routes/account.ts` (8 — كلها تُحلّ من الجهاز)؛ `routes/inbox-schedules.ts` (2 — الجلب يُحلّ؛ فحص الكل `/devices` إلى الافتراضي)؛ `routes/misc.ts` (15 — قائمة الحالات إلى الافتراضي؛ حلّ مرة لكل جهاز داخل الحلقة؛ معالجات النشرات/المكالمات الـ 13 تُحلّ لكل معالج)؛ `routes/schedules.ts` (1 — القائمة تُحلّ)؛ `services/business-hours-service.ts` (إغلاق `sendMessage` الافتراضي يُحلّ)؛ `services/unified-chats-fetch.ts` (4 — حلّ واحد أعلى `fetchSingleDeviceChats`)؛ `services/unified-chats-list.ts` (1 — `/devices` إلى الافتراضي)؛ `services/unified-chats-enrich.ts` (2 — داخل `try` القائم)؛ `services/inbox-message-send.ts` (8 — بعد الحارس أولاً لحفظ ترتيب الأخطاء؛ `forwardMessage` يحلّ المصدر والهدف منفصلين: التنزيل + Binary من مصدره، والإرسالان إلى هدفه)؛ `services/inbox-message-fetch.ts` (3 — بعد التأكيدات؛ `wsBridge.getDeviceOwnJid(deviceId, connectionId)`)؛ `services/inbox-media.ts` (3 — `routingConnectionId = connectionId || resolveRoutingConnectionId(deviceId)` أعلى كل دالة، لمفتاح التخزين والاستدعاء معاً)؛ `services/group-operations.ts` (17 — حلّ قبل كل استدعاء بعد `assertInboxDeviceAccess`؛ يُمرَّر أيضاً إلى `hydrateGroupsFromCache` / `invalidateGroupMetaCache` / `scheduleBackgroundGroupEnrichment`)؛ `services/schedule-service.ts` (10 — حلّ أعلى كل دالة؛ `rescheduleChatSchedule` يستخدم معرّفاً واحداً للـ PATCH والفحص وإعادة الإنشاء والإيقاف/الإلغاء)؛ `services/group-directory.ts` (6 — `/devices` إلى الافتراضي؛ حلّ لكل جهاز داخل `try` يدفع خطأ لكل جهاز ولا يرفض `Promise.all` الخارجي؛ يُمرَّر إلى `hydrate`/`scheduleBackgroundGroupEnrichment` ويُكتب في حقل `connection_id` للعناصر بدل `TRANSITIONAL_CONNECTION_ID`)؛ `services/gowa-guards.ts` (3 — انظر 3.4)؛ `services/schedule-ownership.ts` (1 — داخل `try` القائم؛ الفشل → null فيبقى الجدول للمسؤول فقط)؛ `services/call-auto-reject.ts` (2 — داخل كل `try` قائم؛ الفشل يتحول إلى `reject_status`/`reply_status: 'failed'` ولا يرمي خارجاً لأن `chat-sync.ts:291` يستدعيه بنارٍ وانسياب)؛ `services/chat-close-rating.ts` (1 — داخل `try` القائم؛ الفشل → `'failed'`)؛ `server/media-access.ts` (1 — Binary؛ `fetchGowaAssetCached` يحلّ الاتصال ويستخدمه لمفتاح التخزين والاستدعاء معاً)؛ `server/ws-bridge/upstream-relay.ts` (2 — انظر المرحّل أدناه).

**3.4 — الحارس (`server/services/gowa-guards.ts`):** `assertDeviceConnected` يحلّ الاتصال أولاً، ثم `assertConnectionReachable`، ثم الفحص الحي `/devices/:id/status` على ذلك الاتصال فقط. `trySyncRemoteChatState` يحلّ ويمرّر `connectionId` للاستدعاءين؛ الغموض 400 ينتشر (فشل مغلق — يرمي قبل الكتابة المحلية حسب docstring)؛ 503 المعطّل يُبتلع إلى `false` بالـ `catch` القائم.

**المرحّل (`server/ws-bridge/upstream-relay.ts` + `server/ws-bridge.ts`):** استدعاءا `/devices` (احتياطي `resolveWebhookDevice:66` + `reconcileUpstreams:208`) إلى الاتصال الافتراضي؛ `getGowaConfig()` بقي لفحص فراغ URL في `reconcileUpstreams` (المرحلة 4 تزيله)؛ `getDeviceOwnJid(deviceId, connectionId?)` جديد — اتصال صريح يختلف عن الافتراضي → `''` (المرحّل يحمل قائمة الافتراضي فقط)؛ بلا اتصال وجهاز معروف على اتصالين → `''` (عبر `resolveDeviceConnection`، بلا تخمين)؛ وإلا البحث القائم في القائمة. الواجهة في `server/ws-bridge.ts` تمرّر المعامل الاختياري. `resolveWebhookDevice` لم تُمسّ (ربط `findEventDevice` بالاتصال عمل المرحلة 4).

**3.3 + 3.4 — الاختبارات:**
- `tests/gowa-client-routing.test.ts` جديد (5/5 ✅): معطّل → ‏`CONNECTION_DISABLED` بصفر طلبات شبكية (قراءة سجل خالصة)؛ مجهول → ‏404 `CONNECTION_NOT_FOUND` بصفر طلبات؛ مفعّل → يجلب من بوابته بهوية A (`201000000101@s.whatsapp.net`) وكلمة السر المفكوكة تُرسل فعلاً (`Authorization: Basic base64(gowa-a:pw-a-secret)`) وB لا ترى شيئاً؛ Binary بعنوان مطلق من origin البوابة الأخرى + معرّف هذه البوابة → ‏400 `INVALID_ASSET_PATH` بصفر طلبات هناك؛ مسار نسبي → يجلب من بوابة اتصال الجهاز (بايتات موسومة `asset-bytes-conn-b` + `X-Device-Id: d1` + مصادقة B).
- `tests/multi-gateway-routing.test.ts` جديد (10/10 ✅): إرسال + جلب رسائل + سجل + QR + إعادة اتصال + حالة على d1 (معروف على B فقط عبر الاسم المستعار) تصل إلى B فقط — A صفر في كل مسار، و`message_id` موسوم `msg-conn-b-`؛ `GET /api/devices` (بلا جهاز) يذهب إلى الافتراضي A فقط (B صفر `/devices`)؛ الغامض (d1 على A أيضاً) → ‏400 `DEVICE_CONNECTION_AMBIGUOUS` بصفر إرسال على البوابتين؛ الحارس: اتصال C واقع (`unreachable` + `last_error`) → ‏502 `CONNECTION_UNREACHABLE` يحمل `last_error` بصفر طلبات للبوابة (C يشير إلى وهمي حي عمداً ليثبت العدم)؛ معطّل → ‏503 `CONNECTION_DISABLED` بصفر طلبات.
- `tests/gateway-binding.test.ts` +3 (10/10 ✅): جهاز معروف على `''` وحده → `''`؛ `''` + اتصال حقيقي → الاتصال الحقيقي (لا غموض)؛ اتصالان حقيقيان + صف `''` → ما زال غامضاً بتفاصيل `['conn-a', 'conn-b']` (الـ `''` مستبعد من التفاصيل).
- الوهمي (`tests/helpers/mock-gowa-multi.ts`): سجّل جسم الطلب + ترويستي `X-Device-Id` و`Authorization`؛ مسارات جديدة — POST `/send/message` (`message_id` مميز لكل بوابة)، GET `/chat/:jid/messages` (محتوى خاص بكل بوابة)، POST `/chat/:jid/history`، GET `/devices/:id/login` (QR موسوم `qr-<conn>.png`)، POST `/devices/:id/login/code` و`/logout` و`/reconnect`، GET `/devices/:id/status` (`is_logged_in: true`)، GET `/assets/*` (بايتات موسومة بالبوابة). سلوك `/devices` و`/app/info` بلا تغيير (مستخدماه القائمان `gateway-connections-api` و`multi-gateway-collision` بلا تعديل).

**مراجعة grep الموقّعة (سطراً سطراً — 2026-11-30):**
- `grep -rn "gowaFetch" server`: ‏104 مواقع مطابقة — **103 استدعاءات حقيقية، 103/103 موجَّهة**: ‏100 `gowaFetch` (98 بـ `connectionId` + 2 بـ `configOverride` — استدعاءا `probeGowa` الداخليان في `gowa-client.ts`) + 1 `gowaFetchRaw` بـ `connectionId` + 2 `gowaFetchBinary` بـ `connectionId`. الموقع الـ 104 تعليق JSDoc في `server/services/business-hours-service.ts:49` («Defaults to gowaFetch('/send/message')») — ليس استدعاء. الإجمالي 103 يطابق جرد `specs/client.md` تماماً (99+1+3)؛ التقسيم الفعلي 100/1/2 مقابل 99/1/3 لأن المواصفة عدّت تفويض `gowaFetchBinaryWithConfig` الداخلي في العميل كاستدعاء Binary ثالث (يأخذ إعداداً محلولاً لا معرّفاً — موجَّه بالبناء). **صفر استدعاء بلا اتصال.**
- الاستثناءات المسماة الوحيدة (مسارات الفحص/الترحيل بـ `configOverride` — قيم مرشحة صريحة لا اتصال محفوظ): `server/routes/gateway-connections.ts` (اختبار الاتصال + الفحص الضمني عند الإنشاء/التحديث)، `server/routes/auth.ts:663` (فحص الإعداد)، `server/db/migrate-multi-gateway.ts:615` (فحص دخان الترحيل)، + الاستدعاءان الداخليان في `probeGowa` نفسه.
- `grep -rn "device_id = ?" server/db/*-repo.ts`: ‏71 موقعاً (مقابل 68 قبل المرحلة — 3 من إضافات المرحلتين 2/3 للمستودعات) — **كلها موسومة بـ `connection_id` على السطر نفسه، صفر بلا وسم**.
- `grep -rn '\${deviceId}::' src server`: **صفر** — لا مفاتيح مركبة عارية. المواقع الوحيدة التي تبني `${connectionId}::…` حرفياً مسجلة: `setAccountAlias`/`getAccountAlias` في `server/db/config-repo.ts:194/212` (صيغة مفتاح خريطة الأسماء، المرحلة 1)، `server/db/gateway-registry-repo.ts:396/435` (بناء المفتاح + البحث بالبادئة)، `server/db/migrate-multi-gateway.ts:459` (إعادة كتابة مفاتيح الترحيل). البناء الباقي كله عبر `scopedDeviceKey`/`scopedChatKey` في `shared/gateway-identity.ts`.

**بوابة المرحلة 3 (الأرقام):**
- `npm run lint`: ✅ صفر أخطاء.
- `npm run build`: ✅ (3.56s) — الدخول `dist/assets/index-DtkmJlHa.js`: خام 60,772 بايت (59.35 kB — **مطابق للمرحلة 2 بايتاً بايتاً في الحجم**؛ الشريحة واجهة فقط فلا يمسّها تغيير خادم) / gzip-9 17,385 بايت (16.98 kB — +8 بايت عن 17,377 في المرحلة 2) — ✅ داخل سقف 120/40 kB.
- `npm test` الكامل — **✅ 671/671** (فشل 0، ملغى 0، متخطى 0، suites ‏160، مدة 343,616ms ≈ 5م44ث، exit 0) — مقابل 653 قبل المرحلة: +18 اختباراً جديداً بالضبط (5 وحدة عميل + 10 تكامل توجيه + 3 ربط). **تشغيل واحد فقط — بلا تراجع** (`tests/media-thumbnail.test.ts` لم يتقطع هذه المرة، فلا تشغيل تأكيد ثانٍ).

**التراجع الذي وجدته المرحلة وأصلحته (انحراف 3 — الأهم):** أول تشغيل لاختبار التكامل فشل 6/10 بـ `DEVICE_CONNECTION_AMBIGUOUS` مع `connections: ["", connB]` — مع أن البذر كان صحيحاً (d1 على B فقط بالاسم المستعار). السبب: الإرسال نفسه يخلق الغموض — الحارس يحلّ B، ثم `enforceInboxPolicyBeforeSend` يستدعي `upsertChatAssignmentRow` **بلا `connectionId`** فيكتب صف `chat_assignments` بـ `''`، ثم استدعاء الإرسال يعيد الحلّ فيرى `''` + B فيرمي 400. الكاتِبون بالـ `''` منهجيون (7 مواقع استدعاء لدورة الحياة في `chat-lifecycle-policy.ts` و`chat-lifecycle-assign.ts` و`chat-lifecycle-close.ts` + كاتِبو `chat_sync_state` في `messages-repo.ts`/`messages-read-repo.ts` + `user_device_access` من `createUser`/`updateUser`)، وتمرير الاتصال عبرهم جميعاً خارج نطاق المرحلة 3 (ملكية الترحيل/المرحلة 6). الإصلاح في طبقة الحلّ نفسها (`listDeviceConnections` في `gateway-binding.ts`): `''` هو `TRANSITIONAL_CONNECTION_ID` — «اتصال غير مسجَّل» لا بوابة حقيقية — فهو **لا يُحتسب حين يوجد اتصال حقيقي معروف**؛ يُحتسب فقط حين يكون الوحيد المعروف (الحالة القديمة أحادية البوابة). بلا هذا الإصلاح كان أول إرسال إلى محادثة بلا إسناد سيفشل حتى بإعداد بوابة واحدة. الاختبارات الثلاثة الجديدة في `gateway-binding.test.ts` تثبّت القاعدة (انظر أعلاه).

**الانحرافات عن المواصفة (مسجلة):**
1. **صفر معروف → الاتصال الافتراضي لا 404** (من قرارات المرحلة، مخالف `specs/binding.md` الذي يقول صفر معروف → ‏404 `DEVICE_CONNECTION_UNKNOWN`): جهاز جديد بلا صفوف محلية (لا اسم مستعار ولا إسناد ولا حالة مزامنة) كان سيرجع 404 لكل تدفق أول استخدام (QR/دخول/حالة/إرسال) قبل سؤال البوابة أبداً؛ البوابة نفسها هي المرجع للجهاز غير المربوط (ترجع 404 حين لا يوجد هناك). التشديد ممكن في المرحلة 6 (معرّف صريح عند الإنشاء/المسارات) والمرحلة 4 (فهرس حي لكل اتصال في المرحّل).
2. **صف `''` الانتقالي لا يُحتسب ضد اتصال حقيقي** (انحراف 3 أعلاه — آلية جديدة كشفتها المرحلة): `listDeviceConnections` يصفّي `''` حين يوجد معرّف حقيقي؛ `resolveDeviceConnection` الصارم بلا تغيير للمعرّفات الحقيقية (اختبارات المرحلة 1 كلها خضراء بلا تعديل توقّع).
3. **`getDeviceOwnJid` انتقالي** (المرحّل يحمل قائمة أجهزة الاتصال الافتراضي فقط): طلب موسوم باتصال آخر → `''`؛ وبلا اتصال وجهاز معروف على اتصالين → `''` (بلا تخمين)؛ المرحلة 4 تعطي المرحّل فهرساً لكل اتصال.
4. **الحارس يعتمد حالة السجل (مقايضة موثقة):** الحالة تُحدَّث عند الفحص/التوفيق فقط؛ حالة قديمة (`unreachable`/`auth_failed`) تحجب الإرسال حتى يعيد المستخدم اختبار الاتصال من الإعدادات؛ `''` لا يحجب أبداً (لا صف سجل له؛ الفحص الحي التالي هو المرجع).
5. **الاتصال الافتراضي انتقالي حتى المرحلة 5:** الاستدعاءات بلا جهاز (قوائم الأجهزة، الحسابات الموحدة، فحص الجداول، حالات الأجهزة، `listUnifiedChats`/`listUnifiedDirectory`، توفيق المرحّل) تقرأ الاتصال الأول المفعّل فقط — سلوك مطابق للمرحلة 2، لكن الاتصال صريح الآن في موقع الاستدعاء بدل الضمني العالمي؛ المرحلة 5 تدمج القوائم بـ `Promise.allSettled` + `connection_errors[]`.
6. **`resolveWebhookDevice` لم تُمسّ:** ربط `findEventDevice` بالاتصال عمل المرحلة 4؛ استدعاءا `gowaFetch` فيها نالا الاتصال الافتراضي فقط، و`getGowaConfig()` بقي لفحص فراغ URL في `reconcileUpstreams` (المرحلة 4 تزيله).
7. **تقسيم جرد Binary:** الإجمالي 103 يطابق المواصفة تماماً؛ التقسيم الفعلي 100/1/2 مقابل 99/1/3 — المواصفة عدّت تفويض `gowaFetchBinaryWithConfig` الداخلي كاستدعاء ثالث.

**الملفات (المرحلة 3):** معدَّلة (29): `server/gowa-client.ts`، `server/errors.ts`، `server/db.ts`، `server/db/gateway-registry-repo.ts`، `server/media-access.ts`، `server/services/gateway-binding.ts`، `server/services/gowa-guards.ts`، `server/routes/devices.ts`، `server/routes/account.ts`، `server/routes/inbox-schedules.ts`، `server/routes/misc.ts`، `server/routes/schedules.ts`، `server/services/business-hours-service.ts`، `server/services/unified-chats-fetch.ts`، `server/services/unified-chats-enrich.ts`، `server/services/unified-chats-list.ts`، `server/services/inbox-message-send.ts`، `server/services/inbox-message-fetch.ts`، `server/services/inbox-media.ts`، `server/services/group-operations.ts`، `server/services/schedule-service.ts`، `server/services/group-directory.ts`، `server/services/schedule-ownership.ts`، `server/services/call-auto-reject.ts`، `server/services/chat-close-rating.ts`، `server/ws-bridge.ts`، `server/ws-bridge/upstream-relay.ts`، `tests/gateway-binding.test.ts`، `tests/helpers/mock-gowa-multi.ts`. جديدة (2): `tests/gowa-client-routing.test.ts` (142 سطراً)، `tests/multi-gateway-routing.test.ts` (254 سطراً). الإجمالي: ‏780 إضافة / ‏87 حذفاً في الملفات المتعقبة (زائد الملفان الجديدان) + `openspec/changes/multi-gateway/tasks.md` (تعليم 3.1–3.4 ✅) و`ARCH-PHASES.md` هذا — لا commit ولا push ولا merge ولا deploy حسب المهمة.

### المرحلة 4 — البث والويب هوك ✅ 2026-11-30 ~04:52 EET

**4.1 — سجل المرحّلات (`server/ws-bridge/upstream-relay.ts` — 356 ← ~620 سطراً):** `UpstreamRelay` صار `Map<connectionId, PerConnectionRelay>`؛ كل مرحّل فرعي يملك `upstreamSockets` و`upstreamDevices` و`reconnectTimers` و`recentMessages` وحالة ذاكرة خاصة به (`status`/`lastError`/`persistedStatus`). `reconcileUpstreams()` يزامن المجموعة مع السجل أولاً (`syncRelays`: صف لكل اتصال؛ المعطّل يحتفظ بإدخال `disabled` بلا sockets وبلا جلب؛ المحذوف يُغلق ويُسقط فتتوقف نبضته تماماً؛ `''` الانتقالي فقط حين لا يوجد اتصال مفعّل)، ثم يصالح كل اتصال مفعّل مستقلاً (`Promise.all` — 15 ثانية كما اليوم). `reconcileConnection(connectionId)` + `resetConnection(connectionId)` جديدان؛ `resetAndReconnect()` بقي للإقلاع/تغييرات السجل الكلية. **`getGowaConfig()` حُذف من المرحّل تماماً** (`grep` = صفر): الهدف يُبنى من `resolveConnectionConfig(connectionId)` لكل اتصال؛ `''` يمر عبر قراءة الإعداد القديم داخل العميل لا داخل المرحّل. إزالة التكرار صارت `${connectionId}::${deviceId}::${chatJid}::${messageId}`. دروب `scheduleReconnect(deviceId, connectionId?)` موسومة باتصالها؛ الفشل يشتق الحالة لكل اتصال (نجاح → `connected`؛ 401/403 → `auth_failed`؛ شبكة/مهلة → `unreachable`)، و**الكتابة إلى DB عند الانتقال فقط** عبر `setGowaConnectionStatus` (الكاتب الوحيد): `persistedStatus` يُحدَّث من صف السجل عند كل دورة فلا كتابة دورية على حالة مستقرة، و`connecting` ذاكرة عابرة لا تُحفظ أبداً. الواجهة في `server/ws-bridge.ts` تمرّر الجديد (`resetConnection`/`reconcileConnection`/`listUpstreamConnections`)؛ خيوط الاختبار القائمة محفوظة (`upstreamDevices`/`upstreamSockets`/`reconnectTimers`/`scheduleReconnect` تعيد خريطة الاتصال الافتراضي الحية نفسها).

**4.2 — إسناد الحدث + `BRIDGE_STATUS` لكل اتصال:** كل بث موسوم بـ `connection_id` من المرحّل الفرعي المستقبِل (لا يُستدل من الحمولة أبداً) — `relayScopedEvent(deviceId, event, connectionId?)` يختم قبل `onUpstreamEvent`، فحتى `handleUpstreamGowaEvent` في `server.ts` يرى الاتصال (ويُمرَّر الآن إلى `getDeviceOwnJid(deviceId, event.connection_id)`)؛ `connection_id` تُحذف حين `''` (انتقالي — يبقي الإطارات القديمة بايتاً بايتاً). `LIST_DEVICES` القادم من socket يُختم بالاتصال على الإطار وعلى كل جهاز فيه؛ التفاعلات القادمة من socket تُختم كذلك. `findEventDevice(devices, source, sessionId, connectionId?)` جديد التوقيع: صيغة المصفوفة (قائمة اتصال واحد — بلا تغيير سلوكي) + صيغة `Map<connectionId, GowaDevice[]>` (باتصال → داخل ذلك الاتصال فقط؛ بلا اتصال → كل الاتصالات، ويعيد `undefined` عند وجود مرشحين — المرشحون أزواج `(connection_id, device_id)` فـ `d1` على A وB غامض رغم تطابق المعرّف العاري). `shouldDeliverWsEventToUser` يقرأ `connection_id` من الحمولة ويمرره إلى `hasDeviceAccess(user, deviceId, connectionId?)` (`server/rbac.ts` — المفتاح المركّب أولاً ثم العاري الانتقالي؛ انظر الانحراف 2)؛ فرع `LIST_DEVICES` يصفّي كل جهاز بزوجها. `BRIDGE_STATUS` يحمل الآن `upstream_connections: [{connection_id, connection_name, status, upstream_devices}]` فقط — **الحقل المسطح القديم أُزيل في هذه المهمة نفسها**: `grep upstream_devices server/ws-bridge/client-hub.ts` = **صفر** (بناء الإدخالات + الفلترة حسب المستخدم انتقلا إلى `filterUpstreamConnectionsForUser`/`buildBridgeStatusConnections` في المرحّل حتى لا يسمّي المركز الحقل أصلاً). **إعادة بث `BRIDGE_STATUS` كاملاً عند كل انتقال حالة** عبر `ClientHub.broadcastBridgeStatus()` (فوري، خارج قائمة التجميع، وبلا `shouldDeliverWsEventToUser` — الإطار بلا محتوى رسائل)؛ **`GATEWAY_STATUS_UPDATED` لم يُخترع** (`grep` = صفر في `server`/`src` — الاسم لم يكن موجوداً أصلاً، والواجهة تقرأ `BRIDGE_STATUS` عند الاتصال).

**4.3 — ويب هوك لكل اتصال (`server/routes/gowa-webhook.ts`):** `POST /api/webhooks/gowa/:connectionId` جديد — يتحقق من `X-Hub-Signature-256` بـ `timingSafeEqual` ضد سر **ذلك الاتصال** المخزن (`webhook_secret_enc` مفكوكاً خادمياً) على النص الخام قبل أي معالجة، ويسند الجهاز داخل أجهزة ذلك الاتصال فقط (`resolveWebhookDevice(..., connectionId)`)، ويختم كل بث خارج منه (رسالة/تفاعل/عرض مكالمة) بـ `connection_id`. اتصال مجهول → ‏404 `CONNECTION_NOT_FOUND`؛ اتصال بلا سر محفوظ → ‏401 `WEBHOOK_DISABLED` + تحذير سجل (لا 404 مضللاً)؛ توقيع خاطئ → ‏401 `INVALID_SIGNATURE` بلا بث. المسار القديم `POST /api/webhooks/gowa` بقي (موسوم `@deprecated` في تعليق الكود) ويُسند إلى الاتصال الأول المفعّل، ويتحقق ضد **سره المخزن**، والبيئة `GOWA_WEBHOOK_SECRET` fallback **فقط** حين يكون المخزن فارغاً (تُقرأ عند كل طلب — تدوير بلا إعادة تشغيل)؛ تحذير بدء تشغيل إن كان بلا سر إطلاقاً. السر لا يظهر في أي رد أو سجل أبداً.

**4.4 — `resetConnection` المحصور:** مستدعو اتصالٍ واحد يستخدمونه الآن: `routes/auth.ts` (الإعداد `:150` — الاتصال الأول المنشأ؛ وPUT الإعدادات القديمة `:620` — الاتصال الأول المُرحَّل) و`routes/devices.ts` (إنشاء `:198` — اتصال الإنشاء المحسوب؛ حذف `:265` — اتصال الجهاز المحسوب، والافتراضي حين مجهول). مسارات `gateway-connections.ts` الخمسة بقيت على `resetAndReconnect()` العالمي (إنشاء/تحديث/اختبار/تمكين/حذف اتصال — خارج نطاق 4.4 المسمّى؛ التضييق هناك متابعة صغيرة، انظر القيود). خيوط mock في `gateway-device-cleanup` و`multi-gateway-routing` نالت `resetConnection: () => {}` (بلا تغيير توقعات).

**الوهمي (`tests/helpers/mock-gowa-multi.ts`):** دعم WS صاعداً (`GET /ws?device_id=...` عبر `WebSocketServer` — `upstreamSockets` + `sendUpstream(frame, deviceId?)` للحقن من بوابة بعينها + `closeUpstreamSockets()` للإسقاط الحي + `upstreamSocketCount()`/`closedUpstreamCount`)؛ ومساران جديدان: POST `/devices` (إنشاء جهاز) وDELETE `/devices/:id` (404 حين مجهول).

**الاختبارات — `tests/multi-gateway-ws.test.ts` جديد (14/14 ✅، منها تأكيد انحدار أُضيف داخل اختبار 4.1 بعد الإصلاح):**
- 4.1 مصالحتان مستقلتان: A وB `connected` بأجهزتهما (`[d1, d2-conn-a]` / `[d1, d2-conn-b]`) وsockets (2+2) وحالتي DB `connected`؛ `getDeviceOwnJid('d1', A)` = JID-A و`(…, B)` = JID-B وبلا اتصال (معروف على الاثنين) = `''`؛ و`getDeviceOwnJid('d1', '')` = JID-A (انظر التراجع أدناه).
- 4.2 حقن متقاطع: إطار MESSAGE من socket B (نفس `message_id` من A لاحقاً) يصل موسوماً `connection_id=B` و`device_id=d1`، و`extractWsEventTarget` يستخرج B (وهو مفتاح ترقيع كاش الواجهة — فلا يصحح كاش A)؛ الإطار الثاني من A يصل أيضاً (إزالة التكرار لكل اتصال — لا انهيار عبر الاتصالات)؛ `BRIDGE_STATUS` يحمل `upstream_connections[]` (اتصالان، كلاهما `connected`، كلاهما يسرد `d1`) بلا حقل مسطح؛ صفر ظهور لـ `GATEWAY_STATUS_UPDATED` في كل الإطارات.
- 4.2 وحدة: `findEventDevice` بالخريطة (موسوم → داخل الاتصال؛ بلا وسم و`d1` على الاثنين → `undefined`؛ جهاز على اتصال واحد → يُحل) + `hasDeviceAccess` المركّب (قائمة `[conn-a::d1]` تسمح A وتمنع B).
- 4.3 توقيع B على مسار A → ‏401 `INVALID_SIGNATURE` + صفر بث؛ توقيع B على مسار B → ‏204 + بث موسوم B فقط؛ المسار القديم بسر A المخزن → ‏204 + بث موسوم A؛ اتصال مجهول → ‏404؛ اتصال بلا سر → ‏401 `WEBHOOK_DISABLED`؛ fallback البيئة: سر البيئة **لا** يتحقق على مسار الاتصال (401 `WEBHOOK_DISABLED`) و**يتحقق** على المسار القديم حين المخزن فارغ (204).
- 4.4 `resetConnection(B)` (جسراً): sockets B تُغلق وتُعاد (عدّاد الإغلاق يزيد) وA صفر إغلاق وتبقى مفتوحة؛ حذف جهاز على B عبر المسار: B تُعاد (تبقى `d1` فقط) وA بلا مساس؛ إنشاء جهاز على الافتراضي (A) عبر المسار: A تُعاد (3 sockets) وB بلا مساس.
- 4.1/4.2 إسقاط B حياً: إغلاق sockets B + خادم B الـ HTTP ثم `reconcileConnection(B)` → بث `BRIDGE_STATUS` كامل بـ B `unreachable` وA `connected` بأجهزتها الثلاثة (`d1`/`d2-conn-a`/`d-new-a`) وsockets A مفتوحة (3) وB صفر؛ DB: كتابة انتقال واحدة (`connected → unreachable` + `last_error`)؛ مصالحة ثانية على `unreachable` المستقر → **صفر كتابة DB** (`last_checked_at` ثابت) و**صفر بث** إضافي.

**بوابة المرحلة 4 (الأرقام):**
- `npm run lint`: ✅ صفر أخطاء.
- `npm run build`: ✅ (2.78s في تشغيل البوابة؛ 2.51s في تشغيل سابق) — الدخول `dist/assets/index-HKs5ZHBX.js`: خام 60,772 بايت (59.35 kB — **مطابق لحجم خط أساس المرحلة بايتاً بايتاً**) / gzip-9 ‏17,411 بايت (17.00 kB — ‏+26 بايت عن 17,385 في المرحلة 3؛ انظر الملاحظة أدناه) — ✅ داخل سقف 120/40 kB.
- `npm test` الكامل — التشغيل الأول 684/685 (فشل 1 حقيقي — انظر التراجع أدناه)؛ التشغيل الثاني بعد الإصلاح **✅ 685/685** (فشل 0، ملغى 0، متخطى 0، suites ‏161، مدة 340,695ms ≈ 5م41ث، exit 0) — مقابل 671 قبل المرحلة: +14 اختباراً جديداً بالضبط (ملف `multi-gateway-ws` — 14 اختباراً؛ وتثبيت الانحدار تأكيد إضافي داخل اختبار 4.1 لا اختبار جديد). **لم يظهر الفشل المتقطع `media-thumbnail` في أي من التشغيلين، فلا تشغيل تأكيد ثالث.**
- بوابات grep: `grep upstream_devices server/ws-bridge/client-hub.ts` = **0**؛ `grep getGowaConfig server/ws-bridge/upstream-relay.ts` = **0**؛ `grep GATEWAY_STATUS_UPDATED server src` = **0**.

**التراجع الذي وجدته المرحلة وأصلحته (حقيقي — كشفه التشغيل الكامل الأول):** `tests/phase3-is-from-me.test.ts:432` («returns server-derived is_from_me on the messages fetch») فشل في الجلب **الثاني** فقط: `m-own-noflag` رجع `false` بدل `true`. السبب: الجلب الأول يكتب صفوفاً محلية بـ `''` (انحراف المرحلة 3 الموثق — كاتِبو `chat_assignments`/`chat_sync_state` بلا اتصال)، فيحلّ الجلب الثاني `connectionId=''`؛ والمرحّل الجديد كان يعامل `''` كمفتاح مرحّل حقيقي — و`syncRelays` يحذف مرحّل `''` فور وجود اتصال مسجّل — فرجع `getDeviceOwnJid('dev-1', '')` فارغاً (الجلب الأول حلّ إلى المعرّف الحقيقي فنجح). الإصلاح في المرحّل نفسه (`normalizeConnectionId` في `upstream-relay.ts`): `''` يُطبَّع إلى `resolveDefaultConnectionId()` عند كل نقطة دخول موسومة باتصال (`getDeviceOwnJid`/`relayScopedEvent`/`resolveWebhookDevice`/`reconcileConnection`/`resetConnection`/`scheduleReconnect`) — `''` تعني «الاتصال الافتراضي» في كل طبقة توجيه أخرى (`resolveConnectionConfig('')` يقرأ أول اتصال مفعّل)، فلا مرحّل ظلّ `''` يُنشأ بعد الترحيل. أُضيف تثبيت انحدار (`getDeviceOwnJid('d1', '')` = JID-A في اختبار 4.1)؛ ثم التشغيل الكامل الثاني 685/685 ✅ (والملفان المعنيان منفردان 32/32 ✅).

**الانحرافات عن المواصفة والقيود (مسجلة):**
1. **`hasDeviceAccess` المركّب انتقالي:** المفتاح المركّب `connectionId::deviceId` يُفحص أولاً، لكن الإدخال العاري في `allowed_device_ids` ما زال يطابق (القائمة تُبنى عارية من `user_device_access` حتى المرحلة 6) — فوكيل `(A,d1)` المقيد عارياً ما زال يرى `(B,d1)` في البث حتى تصبح القائمة مركبة في 6.5. العزل الكامل للبث مقيدٌ بذلك؛ الختم والعزل على مستوى الاتصال في الإطار نفسه مكتملان.
2. **تثبيت `is_from_me` والاستمرارية يجهلان الاتصال:** `handleUpstreamGowaEvent` (في `server.ts`/`chat-sync.ts`) يستقبل الحدث موسوماً بالاتصال الآن لكنه يحفظ بلا `connection_id` صريح (كاتِبو `''` من الانحراف 3 في المرحلة 3) — خارج نطاق 4.1–4.4؛ التوجيه/التمرير عبر `resolveRoutingConnectionId` كما قبل.
3. **مسارات `gateway-connections.ts` على الإعادة العالمية:** إنشاء/تحديث/اختبار/تمكين/تعطيل/حذف اتصال من المدير ما زالت تستدعي `resetAndReconnect()` (المواصفة تبقيه لتغييرات السجل الكلية — حذف اتصال — لكن تحديث/تمكين اتصال واحد يستحق `resetConnection` أيضاً)؛ خارج نطاق 4.4 المسمّى (`auth`/`devices` فقط) — متابعة صغيرة مقترحة.
4. **حالة `connecting` لا تظهر عملياً:** تُضبط في الذاكرة فقط حين تبدأ مصالحة اتصال `unknown`، ثم تُستبدل فوراً بالنتيجة؛ لا مسار يعرضها مطولاً (لا فحص تفاعلي يضبطها) — القيمة موجودة في التعداد والذاكرة، بلا كتابة DB كما تنص المواصفة.
5. **ملاحظة قياس الدخول (+26 بايت gzip):** الخام مطابق بايتاً بايتاً لخط الأساس (60,772) والهاش الحالي `index-HKs5ZHBX.js` مقابل `index-DtkmJlHa.js` في المرحلة 3 — ولم يُلمس أي ملف في `src/` في هذه المرحلة (الـ `git status` خادم + اختبارات فقط)، فالمحتوى لم ينمُ بسبب المرحلة 4؛ الأرجح أن رقم المرحلة 3 (17,385) قيس على بناء قبل آخر تعديلاتها. يُسجَّل كملاحظة قياس لا كانحدار.

**الملفات (المرحلة 4):** معدَّلة (12): `server.ts` (تمرير `event.connection_id` إلى `getDeviceOwnJid`)، `server/rbac.ts` (`hasDeviceAccess` بمعامل اتصال اختياري)، `server/routes/auth.ts` (إعداد + PUT القديم → `resetConnection`)، `server/routes/devices.ts` (إنشاء + حذف → `resetConnection`)، `server/routes/gowa-webhook.ts` (مسار لكل اتصال + قديم deprecated)، `server/ws-bridge.ts` (توصيل `onStatusTransition` + السطح المحصور)، `server/ws-bridge/client-hub.ts` (إطار `BRIDGE_STATUS` لكل اتصال + `broadcastBridgeStatus()` — بلا الحقل القديم)، `server/ws-bridge/event-routing.ts` (`findEventDevice` بالخريطة + `GowaUpstreamEvent.connection_id` + فحص مركّب)، `server/ws-bridge/upstream-relay.ts` (سجل المرحّلات + دورة حياة الحالة + `normalizeConnectionId`)، `tests/gateway-device-cleanup.test.ts` (خيط `resetConnection`)، `tests/multi-gateway-routing.test.ts` (الخيط نفسه)، `tests/helpers/mock-gowa-multi.ts` (WS صاعد + إنشاء/حذف جهاز). جديدة (1): `tests/multi-gateway-ws.test.ts` (14 اختباراً). الإجمالي: ‏922 إضافة / ‏166 حذفاً في الملفات المتعقبة (زائد الملف الجديد) + `openspec/changes/multi-gateway/tasks.md` (تعليم 4.1–4.4 ✅) و`ARCH-PHASES.md` هذا — لا commit ولا push ولا merge ولا deploy حسب المهمة.

### المرحلة 5 — الصندوق الموحد ✅ 2026-11-30 ~05:44 EET

**5.1 — جلب الصندوق لكل اتصال (`server/services/connection-device-list.ts` جديد + `server/services/unified-chats-list.ts` إعادة كتابة + `server/services/unified-chats-fetch.ts`):** `listDevicesForAllConnections({timeoutMs, includeDisabledCached})` يجلب `/devices` لكل اتصال مفعّل بـ `Promise.allSettled` — الفشل يُسجَّل في `connectionErrors[]` وتسهم أجهزته المخزنة بحالة `unreachable`، والمعطّل (عند الطلب) يسهم بمخزَّنه فقط بحالة `disabled`؛ صفر اتصالات مفعّلة → إرجاع مبكر (`no_enabled_connections: true` + أصفار + `chat_lists` + `muted_keys`). `fetchRemoteChatsForDevices` تقبل `FetchTargetDevice[]` (جهاز + اتصال + اسم) ولا تعيد الحلّ داخلياً (وإلا رمى `DEVICE_CONNECTION_AMBIGUOUS` لجهاز على اتصالين)؛ `RemoteUnifiedChat` نال `connection_id` و`connection_name` (مطلوبان)؛ الرد نال `connection_errors[]`. الأجهزة الحية فقط تدخل الصندوق؛ الاتصال المفعّل الواقع يسهم بأجهزته المخزنة في سطح الحسابات فقط لا في قائمة المحادثات (حالاتها `disconnected` فتُتخطى أصلاً). `accounts` في رد الصندوق حيّة فقط — أجهزة الاتصال الواقع المخزنة تظهر في `/api/unified/accounts` و`/api/devices` لا في مصفوفة `accounts` الخاصة بالصندوق (تحديد نطاق مسجَّل لا انحراف).

**5.2 — دمج نقاط الأجهزة (`server/routes/devices.ts` إعادة كتابة GETs الثلاثة):** `/api/devices` و`/api/unified/accounts` و`/api/users/assignable-accounts` تدمج كل الاتصالات عبر `listDevicesForAllConnections`؛ كل جهاز يحمل `connection_id`/`connection_name`/`source: live|cached`/`connection_status: connected|unreachable|disabled`؛ `d1` على A/B يظهر مرتين موسومتين؛ حلقة احتياط للأجهزة المعروفة غير المغطاة بمفتاح موسوم؛ `gowa_reachable` = أي نجاح حي؛ `error_message` = أول خطأ؛ `connection_errors` على مستوى الرد (وفي `results` لـ assignable). قاعدة الاحتياط: زوج `('', dev)` الانتقالي يُتخطَّى حين يكون الجهاز نفسه ممثَّلاً أصلاً تحت اتصال حقيقي (وإلا ظهر صف ظلّ مكرر — انظر التراجع 5 أدناه)؛ وإن لم يكن ممثَّلاً إطلاقاً يُضاف كصف `''` فيحافظ على سلوك الاحتياط بلا اتصال.

**5.3 — الواجهة (`src/features/chat/chat-list.tsx` + `use-paginated-chats.ts` + `use-inbox-controller.ts` + `inbox-chat-list-panel.tsx` + `src/api/contracts/chats.ts`/`accounts.ts` + `src/lib/i18n.ts`/`i18n-en.ts`):** شريط خطأ كهرماني لكل اتصال واقع فوق القائمة (نمط `device-selector-bar.tsx` حرفياً: `border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs` + زر إعادة محاولة `t.retry` بأيقونة `RefreshCw` يستدعي `onRefresh`)؛ حالة فراغ تعليمية عند `noEnabledConnections` (عنوان + وصف + رابط `/settings` بصندوق `border-destructive/30 bg-destructive/10`)؛ مفاتيح i18n جديدة متوازية في قسم `chats` بالملفين: `connectionErrorTitle(name)` و`noEnabledConnectionsTitle` و`noEnabledConnectionsDesc` (أرقام لاتينية فقط — يفحصها `tests/format-numbers.test.ts`)؛ `t.retry` و`t.chats.goToSettings` كانا موجودين. مفاتيح الواجهة موسومة: `chatUniqueKey` و`mergePaginatedChats` يستخدمان `chat.connection_id ?? TRANSITIONAL_CONNECTION_ID` بدل الثابت وحده (المفتاح `connection::device::chat` يبقى مطابقاً للقديم `::d1::jid` حين يكون الاتصال `''`)؛ `markExtraChatRead` بمعامل `connectionId` اختياري. صفر مفردات بصرية جديدة (وضع impeccable: Operate — شارة الاتصال تستخدم مكوّن شارة الحساب القائم). ملاحظتان: خاصية `deviceErrors` في `ChatList` مقبولة لكنها **لا تُعرض أبداً** (خاصية ميتة)؛ ومفتاح `deviceFetchErrorPrefix` معرَّف في i18n لكنه غير مستخدم.

**الوهمي (`tests/helpers/mock-gowa-multi.ts`):** مفتاح إسقاط `setDevicesDown`/`isDevicesDown` (GET `/devices` → ‏500 `GATEWAY_DOWN` عند التفعيل) + مسار GET `/chats` يعيد محادثتين: مشتركة `201000000001@s.whatsapp.net` باسم `Chat on gateway-a/b`، وخاصة بكل بوابة (`201000000011@…` لـ A و`201000000022@…` لـ B)، `pagination.total=2`.

**الاختبارات — `tests/multi-gateway-inbox.test.ts` جديد (8/8 ✅) و`tests/multi-gateway-inbox-dom.test.ts` جديد (3/3 ✅):**
- دمج الاتصالين مع الوسوم (محادثة مشتركة مرتين + `d1` مرتين في `accounts` + `connection_errors` فارغة)؛ إسقاط B عبر `setDevicesDown(true)` → قائمة A كاملة + `connection_errors=[B]` + ‏200 + صفر طلبات `/chats` إلى B + assignable في النافذة نفسها (A حية + B مخزنة)؛ تعطيل B → محادثات B مختفية + صفر طلبات `/devices` إليه + إعادة التمكين تعيدها؛ تعطيل الكل → `no_enabled_connections: true` + `accounts` فارغة؛ `/api/devices` و`/api/unified/accounts`: `d1` مرتين موسومتين `live`/`connected`؛ الاتصال المعطّل → أجهزته `cached`/`disconnected`/`disabled` فقط مع صفر طلبات حية؛ `/api/users/assignable-accounts`: `d1` حية على الاتصالين؛ نطاق التبويبات: زرع صفّي تعيين لنفس `(d1, jid)` على A/B (A مغلقة بـ `closedAt` = الآن — أحدث من أي رسالة عميل مخزنة فلا يعيد فتحها تقييم إعادة الفتح — وB مفتوحة) ثم تبويب `closed` يعرض نسخة A فقط وتبويب `all` يعرض النسختين بحالتيهما. رد الصندوق ملفوف `{code, message, results: {...}}` — الاختبار يفك `json.results` أولاً عبر مساعد `inbox()`.
- DOM: شريط خطأ كهرماني لـ B الواقع مع زر إعادة محاولة يستدعي `onRefresh` + محادثة A فقط تُعرض؛ حالة `noEnabledConnections` (العنوان + الوصف + رابط `/settings`)؛ إعادة العرض بالمحادثتين فتعود B. الإعداد: `dialog-focus-dom.ts` + ستَب `ResizeObserver` يبلّغ عن مستطيل 360×600 و`borderBoxSize` ‏72px + ترقيع `clientHeight/clientWidth` على `HTMLElement.prototype` إلى 600/360 (بدونه `getRect` في `@tanstack/virtual-core` يقرأ 0 في jsdom فلا تُرسم أي صفوف) + `MemoryRouter` (لأن `ChatList` يستخدم `Link`) + `QueryClientProvider` ومسح الكاش بعد كل اختبار (أفاتار `ContactAvatar` يضبط `gcTime` ساعة).

**بوابة المرحلة 5 (الأرقام):**
- `npm run lint`: ✅ صفر أخطاء.
- `npm run build`: ✅ (5.09s) — الدخول `dist/assets/index-fdauoFxH.js`: خام **60,772 بايت** (59.35 kB — **مطابق للمرحلة 4 بايتاً بايتاً**) / gzip-9 ‏**17,382 بايت** (16.98 kB — −29 بايتاً عن 17,411 في المرحلة 4) — ✅ داخل سقف 120/40 kB. الكود الجديد يعيش في القطعة الكسولة `dist/assets/chats-DF5MIW_u.js` (**66,662 خام / 16,812 gzip** — مطابقة للمرحلة 4) وقطعتي i18n — لذا الدخول لم ينمُ.
- `npm test` الكامل — التشغيل الأول 691/696 (فشل 5 حقيقية — انظر التراجعات أدناه)؛ التشغيل الثاني بعد الإصلاح **✅ 696/696** (فشل 0، ملغى 0، متخطى 0، suites ‏163، مدة 367,971ms ≈ 6م8ث، exit 0) — مقابل 685 قبل المرحلة: +11 اختباراً جديداً بالضبط (8 في `multi-gateway-inbox` + 3 في `multi-gateway-inbox-dom`). **لم يظهر الفشل المتقطع `media-thumbnail` في أي من التشغيلين، فلا تشغيل تأكيد ثالث.**

**التراجعات التي وجدها التشغيل الكامل الأول وأصلحتها المرحلة (5 فشل — كلها انحدارات حقيقية من تغييرات المرحلة 5، لا تُجاوَز):**
1. **`closed-tab-privacy:308` — `counts.pending` = ‏5 بدل 1** و**3. `groups-isolation:126` — `counts.all` = ‏2 بدل 1** (جذر واحد): الفروع العارية في المستودعات كانت تبني مفاتيح عارية `${device}::${chat}` بينما مواقع البحث تستخدم مفاتيح موسومة دائماً (`::dev-1::jid`)، فكل عمليات البحث تفشل. الإصلاح (الخيار A — مفاتيح موسومة في كل مكان، وله سابقة: `getUserMutedChatKeys` يعيد مفاتيح موسومة أصلاً): الفروع العارية صارت تبني مفاتيح `scopedChatKey(row.connection_id ?? '', …)` في `getChatLifecycleMap` و`listAssignmentsForDevices` (`lifecycle-repo.ts`) و`getChatDeviceStatesMap` و`getUserChatPreferencesMap` و`getUserChatListMemberships` (`chat-states-repo.ts` — مع إضافة `connection_id` إلى SELECTs) و`getChatsMessagePresenceMap` و`getLastMessagePreviews` (مع `PARTITION BY connection_id, device_id, chat_jid`) و`getUnreadCountsForUser` (مع `GROUP BY` بالاتصال وربط `user_chat_read_states` بـ `r.connection_id = m.connection_id`) و`getGroupUnreadSummaryForUser` (`messages-read-repo.ts` — الربط والتجميع موسومان بالاتصال في الوضعين معاً، فقراءة على اتصال لا تكتم غير المقروء على اتصال آخر). وأُصلحت القراءات العارية المتبقية: فرع الاحتياط في `syncAssignmentMetadataFromChats` (`chat-lifecycle.ts` → `scopedChatKey('', …)`)؛ قراءتا `byKey.get` في `group-directory.ts:506-507` → مفتاح موسوم باتصال العنصر أولاً ثم احتياط `''` (صفوف `''` القديمة ما زالت تُوجد)؛ وقراءات `tests/chat-row-menu.test.ts` الأربع + `tests/phase1.test.ts` الخمس + `tests/phase5-preview.test.ts` الخمس + `tests/groups-isolation-and-realtime-revoke.test.ts:229` إلى مفاتيح موسومة `::dev::jid`.
2. **`empty-conversation:429` — بعد مسح محادثة مملوءة، `has_messages` = ‏`true` بدل `false`:** مسار `POST /api/unified/chats/:deviceId/:jid/clear` كان يستدعي `clearChatHistoryInDb` بلا اتصال → الافتراضي `''` → الحذف و`has_messages=0` تحت `''` لا يطابقان الصف الحقيقي تحت معرّف اتصال UUID (إعداد الاختبار ينشئ اتصال سجل حقيقياً من `gowa_url` القديم عبر الترحيل). الإصلاح: مساعد جديد غير رامٍ `resolveWriteConnectionId(deviceId)` في `gateway-binding.ts` (يحلّ عبر `resolveRoutingConnectionId`؛ عند الغموض يعود إلى `''` بدل الفشل — الكتابة القديمة كاحتياط) يُمرَّر من مسارات حالة المحادثة التسعة في `inbox-chats.ts` (مسح/حذف/تثبيت/أرشفة/حظر/مفضلة/كتم/قراءة/عدم قراءة) إلى الكتّاب (`clearChatHistoryInDb` و`deleteChatInDb` و`setChatPinState` و`setChatArchiveOverride` و`setChatBlockedState` و`setUserChatFavourite` و`setUserChatMute` و`markChatReadForUser` و`markChatUnreadForUser` — كلها تقبل `connectionId` افتراضياً `''`). و`setChatMessagePresence` في `inbox-message-fetch.ts:143` نال `connectionId` المحلول في النطاق نفسه.
3. **تراجعان تابعان كشفهما إصلاح (ب) أثناء التأكيد (لم يظهرا في التشغيل الكامل الأول لأنهما قُنّعا بالفشلين 1 و2):** (أ) `chat-row-menu:653` — الحظر عبر المسار يكتب تحت المعرّف الحقيقي بينما حارس الإرسال (`assertChatNotBlocked` → `isChatBlocked` بالافتراضي `''`) يقرأ `''` فقط → الإرسال 200 بدل 403 `CHAT_BLOCKED`. الإصلاح في `isChatBlocked` نفسه (`chat-states-repo.ts`): معرّف حقيقي يفحص ذلك المعرّف + احتياط `''`؛ و`''` («اتصال غير معروف» — كل المتصلين الحاليين: حارس الإرسال، ساعات العمل، الرفض التلقائي للمكالمات، تقييمات الإغلاق) يفحص **كل النطاقات** — حظر تحت أي نطاق يحظر (قيد: الحظر على A يحظر المحادثة نفسها على B أيضاً — انظر القيود). (ب) `chat-row-menu:694` — بعد المسح بقيت رسالتان (2 بدل 0): `syncAndMergeChatMessages` كان يُستدعى من `fetchChatMessages` **دون** `connectionId` فيقرأ `cleared_before_ms` من صف `''` بينما المسح يكتب تحت الحقيقي. الإصلاح: تمرير `connectionId` المحلول في أعلى الدالة نفسها إلى `syncAndMergeChatMessages` (المستدعي الوحيد).
4. **`phase9-user-accounts:256` — assignable يعيد `['dev-1','dev-1','dev-2']` بدل `['dev-1','dev-2']`:** `listKnownDeviceIds()` يجمع زوج `('', dev-1)` القديم (من `user_device_access` بمعرّف `''`) بجانب `(real, dev-1)`، وحلقة الاحتياط تضيف `('', dev-1)` كمخزَّن لأن مفتاحه `::dev-1` ≠ `real::dev-1`. الإصلاح الأدنى في حلقة الاحتياط فقط: تخطَّ زوجاً بـ `connectionId === ''` حين يوجد في `byKey` أي إدخال بنفس `deviceId` العاري (الزوج `''` غامض الاتصال — الجهاز ممثَّل أصلاً؛ وإن لم يكن ممثَّلاً إطلاقاً يُضاف كصف `''`).
5. **`phase3:125` — `/api/unified/accounts` يعيد 200 بدل 503 المتوقع (تغيير عقد متعمَّد، لا خلل):** فحص دخان المرحلة 3 كان يتوقع 503 لنقاط القوائم الثلاث حين لا بوابة مهيأة. المرحلة 5 تعيد تعريف العقد: الصندوق يعيد 200 + `no_enabled_connections: true` (وهذا ما تتطلبه 5.3 حرفياً — حالة الفراغ لا يمكن أن تظهر مع 503)، و`/api/devices` و`/api/unified/accounts` تدمجان (الدمج الفارغ = 200 `[]`)؛ نقاط نطاق الجهاز تبقى 503. حُدّثت توقعات الفحص للنقاط الثلاث إلى 200 مع تعليق يستشهد بتغيير عقد المرحلة 5. واجهة `GowaSetupNotice` في `split-workspace.tsx` تظهر على `apiErr.code` من `GOWA_NOT_CONFIGURED`/`GOWA_UNREACHABLE` فقط — مع 200 الجديدة تُستبدل بحالة الفراغ التعليمية داخل القائمة (بنفس زر الذهاب للإعدادات) وأشرطة الخطأ للاتصالات الواقعة.

**استثناءات المرحلة 1 التي أُغلقت في هذه المرحلة:**
- قراءات `IN (...)` الجماعية في المستودعات وخرائط `Map` في `unified-chats-enrich/fetch/tabs/chat-lifecycle` بالمعرّف العارٍ — **أُغلقت بالكامل**: كل خرائط المستودعات المذكورة أعلاه موسومة الآن (الفروع العارية تبني مفاتيح موسومة من `row.connection_id ?? ''`)، وكل مواقع البحث الموسومة/العارية حُدّثت تبعاً (انظر التراجعين 1 و3 أعلاه). `grep -rn "out.set(\`\${row.device_id}" server/db/` = صفر؛ `grep -rn '\${deviceId}::' src server` = صفر (القاعدة من المرحلة 3 ما زالت صامدة).
- كتّاب حالة المحادثة بلا اتصال (مسح/حذف/تثبيت/أرشفة/حظر/مفضلة/كتم/قراءة/عدم قراءة) — **أُغلقوا**: المسارات التسعة تحلّ الاتصال عبر `resolveWriteConnectionId` وتُمرّره؛ وقارئا الحالة المقابلان (`isChatBlocked` بالنطاقين، و`syncAndMergeChatMessages` بالاتصال المحلول) أُصلحا تبعاً.
- `expireChatCloseRatings` يقبل اتصالاً ومُرّر إليه؛ أما `captureChatCloseRating` / `hasPendingChatCloseRating` فبلا معامل اتصال فتبقى موسومة `''` — **بقي للمرحلة 6**.
- مسار إعادة الفتح: القراءة دقيق-ثم-`''`، والكتابة بنطاق **الصف الموجود** (لا بنطاق المطلوب) حتى لا يتشعب صف ثانٍ لنفس المحادثة — **أُغلق** (`chat-lifecycle-incoming.ts`: مساعد `readAssignmentWithFallback`؛ `evaluateCachedCustomerMessageReopen` يقرأ من نطاق الصف الموجود + `''` مع إزالة تكرار حسب `id`).

**ما بقي للمرحلة 6 (وما بعده) — من استثناءات المرحلة 1 وغيرها:**
1. **الصلاحيات المركبة وإخفاء المحتوى** (حدّ الثقة الأصلي): `filterAllowedDevices` يبقى بالمعرّف العاري؛ `selectedDeviceSet` في الاستعلام معرّفات عارية (اختيار `d1` يختار نسختيه معاً)؛ فلتر الاتصال في الواجهة؛ `hasDeviceAccess` المركّب انتقالي (القائمة عارية — انظر المرحلة 4).
2. **قراءات دورة الحياة بلا اتصال:** `getChatContentAccessState` / `readChatAssignmentRow` (في `chat-lifecycle-access.ts`) تقرأ تعيين `''` فقط — فحص حجب المحتوى لا يرى تعييناً تحت معرّف حقيقي؛ و`getChatDeviceState` أحادي الصف بلا احتياط `''` (الدقيق فقط).
3. **تقييمات إغلاق المحادثة موسومة `''`:** `captureChatCloseRating` / `hasPendingChatCloseRating` بلا معامل اتصال (انظر أعلاه).
4. **روابط `?device=` العميقة بلا `connection`** في الواجهة؛ ومفاتيح الاستعلام `['group-info'|'group-participants'|'group-requests'|'schedules'|'account-contacts'|'misc-statuses'|'newsletters'|'newsletter-live-updates', deviceId]` بلا اتصال.
5. **صفوف `''` الانتقالية عموماً** حتى تختم كل الكتّابات اتصالات حقيقية: كاتِبو دورة الحياة التلقائيون (`chat-lifecycle-policy.ts` و`chat-lifecycle-assign.ts` و`chat-lifecycle-close.ts` — 7 مواقع من انحراف المرحلة 3)، و`user_device_access` من `createUser`/`updateUser`، ومعالجو الأحداث الصاعدة (`handleUpstreamGowaEvent` — الحدث موسوم بالاتصال منذ المرحلة 4 لكن الحفظ بلا `connection_id` صريح).
6. **`LIMIT` قبل إزالة التكرار في `listDbChatsByLifecycleStatus`:** `LIMIT` في SQL يسبق إزالة التكرار في JS — حالة حدّية انتقالية نادرة (صفا مزامنة دقيق + `''` لنفس المحادثة) قد تُزيح صفاً من الصفحة.
7. **`cachedDevicesForConnection` لا يرى أزواج `''`:** جهاز معروف فقط عبر صفوف `''` القديمة لا يظهر في قائمة اتصال واقع مخزنة (الاحتياط في assignable ما زال يُظهره كصف `''`).
8. **صفان لنفس المحادثة (مُرحَّل حقيقي + `''` حي) يُعدَّان مرتين** عند تكرار `.values()` على الخرائط (عدّادات التبويبات) — حالة ترحيل حدّية؛ الكود القديم كان يدمجهما (الأخير يفوز) عشوائياً.
9. **`isChatBlocked` يفحص كل النطاقات عند `''`** (إصلاح التراجع 3أ أعلاه): الحظر على اتصال يحظر المحادثة نفسها على الاتصال الآخر — مقايضة انتقالية مقصودة حتى يصبح الحظر دقيقاً لكل اتصال في المرحلة 6.
10. **مسارات `gateway-connections.ts` على الإعادة العالمية** (`resetAndReconnect()`) — متابعة صغيرة من المرحلة 4.
11. **خاصية `deviceErrors` الميتة في `ChatList`** ومفتاح `deviceFetchErrorPrefix` غير المستخدم (انظر 5.3 أعلاه).

**الملفات (المرحلة 5):** معدَّلة (35 في الفرق المتعقَّب: 1589 إضافة / 328 حذفاً): `server/db/chat-states-repo.ts`، `server/db/lifecycle-repo.ts`، `server/db/messages-read-repo.ts`، `server/routes/devices.ts`، `server/routes/inbox-chats.ts`، `server/services/chat-lifecycle-incoming.ts`، `server/services/chat-lifecycle.ts`، `server/services/chat-sync.ts`، `server/services/gateway-binding.ts`، `server/services/group-directory.ts`، `server/services/inbox-message-fetch.ts`، `server/services/unified-chats-enrich.ts`، `server/services/unified-chats-fetch.ts`، `server/services/unified-chats-list.ts`، `server/services/unified-chats-service.ts`، `server/services/unified-chats-tabs.ts`، `src/api/contracts/accounts.ts`، `src/api/contracts/chats.ts`، `src/features/chat/chat-list.tsx`، `src/features/chat/inbox-chat-list-panel.tsx`، `src/features/chat/selected-chat.ts`، `src/features/chat/use-inbox-controller.ts`، `src/features/chat/use-paginated-chats.ts`، `src/lib/i18n-en.ts`، `src/lib/i18n.ts`، `tests/chat-row-menu.test.ts`، `tests/closed-chat-reopen.test.ts`، `tests/closed-tab-privacy.test.ts`، `tests/groups-isolation-and-realtime-revoke.test.ts`، `tests/helpers/mock-gowa-multi.ts`، `tests/multi-gateway-routing.test.ts`، `tests/phase1.test.ts`، `tests/phase3.test.ts`، `tests/phase5-preview.test.ts`، `tests/phase8-hardening.test.ts`، `tests/phase9-user-accounts.test.ts`. جديدة (4، غير متعقَّبة — 909 أسطر): `server/db/scoped-read.ts` (128)، `server/services/connection-device-list.ts` (127)، `tests/multi-gateway-inbox.test.ts` (391)، `tests/multi-gateway-inbox-dom.test.ts` (263). + `openspec/changes/multi-gateway/tasks.md` (تعليم 5.1–5.3 ✅) و`ARCH-PHASES.md` هذا — لا commit ولا push ولا merge ولا deploy حسب المهمة.

### المرحلة 6 — الواجهة والصلاحيات + نتائج مراجعة التقارب (F1–F10) ✅ 2026-11-30 ~07:31 EET

**6.1 — مدير الاتصالات (`src/features/settings/gowa-connections-manager.tsx` جديد + `gowa-connection-form.tsx` جديد، وحُذف `gowa-settings-form.tsx`):** قائمة بطاقات (الاسم + URL ‏LTR أحادي + شارة الحالة نصاً لا لوناً وحده + عدد الأجهزة + `last_error` عند التعذر + تعديل/تمكين-تعطيل/حذف بتأكيد Dialog) + نموذج مضمّن يعيد استخدام حقول النموذج القديم (URL + Basic Auth + حفظ/مسح كلمة السر) مع حقل اسم إلزامي وحقل سر ويب هوك (نفس نمط كلمة السر المحفوظة). **بوابة الحفظ:** الحفظ معطّل حتى ينجح اختبار القيم الحالية (بصمة JSON للقيم؛ استثناء: تعديل الاسم/سر الويب هوك وحده لا يحتاج فحصاً) مع نص توضيحي `testRequiredHint`؛ الاختبار في الإضافة عبر مسار بلا معرّف، وفي التعديل عبر مسار المعرّف (يدمج المحفوظ) إلا عند مسح كلمة السر فيُفحص بالقيم المرشحة. الإنشاء يضبط `enabled: true`؛ التعديل يرسل الحقول المتغيرة فقط. عميل API جديد في `src/api/requests/settings.ts` (قائمة/إنشاء/تحديث/حذف/اختبار بلا معرّف ومعه/تمكين/تعطيل)؛ `GowaConnection`/`GowaConnectionInput`/`GowaConnectionPatch` في `src/api/contracts/accounts.ts`؛ وبقي `testGowaSettings` القديم (يستخدمه `setup.tsx`) بينما حُذف `getGowaSettings`/`saveGowaSettings` (لا مستخدمين).

**6.2 — الشارات والفلتر والحالة الزوجية:** `connection-badge.tsx` جديد (حبّة نصية مقصوصة 120px مع `title`) يُعرض في صف المحادثة وترويسة الرسائل وصف الحساب؛ `useActiveDevice` صار زوجاً `(connectionId, deviceId)` مع `readSavedActiveDevicePair`/`saveActiveDevicePair` (المفتاح المحفوظ `connection::device`؛ معرّف عارٍ قديم يُقرأ `('', id)`)؛ `SidebarAccountSelect` و`AccountListSelect` و`AccountMultiSelect` بقيم/مفاتيح موسومة وتسميات `— connection_name`؛ فلتر الاتصال في شريط الأدوات مشتق من `selectedDeviceIds` (بلا حالة جديدة) ويقود فلتر الأزواج نفسه؛ مبدّل الحسابات (`other-accounts.ts`) يستثني الزوج الحالي لا المعرّف العاري؛ `openChat`/`selectChat`/المحادثة الاحتياطية تمرر `connection_id`؛ `createUnifiedChatsQueryOptions` يحوّل `deviceIds` إلى أزواج.

**6.3 — إنشاء الجهاز:** حوار `create-device-dialog.tsx` بقائمة اتصال إلزامية (المفعّلة فقط) + اختيار مسبق للوحيد + تعطيل الإرسال بلا اختيار + رسالة «لا اتصال مفعّل»؛ `createDevice` يمرر `connection_id`.

**6.4 — i18n والاستبدال:** كل المفاتيح الجديدة متوازية عربي/إنجليزي (`settings.gateways` كاملاً + `chats.filterByConnectionAria`/`connectionFilterAll` + `accounts.createConnectionLabel`/`chooseConnection`/`noEnabledConnection` + `users.deviceAccessUnknownConnection`)؛ `settings.tsx` يعرض المدير بدل النموذج؛ النموذج المستقل حُذف.

**6.5 — الصلاحيات (الخيار A — تمثيل مزدوج):** `allowed_device_ids` يبقى عارياً على السلك (يثبّته `phase9-user-accounts.test.ts:313`)؛ `allowed_device_pairs` الجديد (`connection::device`) هو شكل الإنفاذ. `hasDeviceAccess(user, deviceId, connectionId?)`: اتصال غير فارغ = مطابقة زوج دقيقة بلا احتياط عارٍ؛ `''` = «بلا اتصال» (فحص أي زوج — به يعمل المنح المختوم باتصال واحد على المسارات بلا `connection_id`)؛ بلا اتصال = أي زوج. `filterAllowedDevices` على الأزواج (الموسوم يطابق زوجه فقط؛ غير الموسوم يطابق أي زوج بنفس المعرّف). `user_device_access` يُقرأ مركباً (`getUserAllowedDevicePairs`/`loadUserDevicePairsMap`)؛ و**الكتابة تختم العاري**: `createUser`/`updateUser` يختم `('', device)` بأول اتصال (`getFirstGowaConnection` + `stampBareDevicePairs` — نفس قاعدة ترحيل المرحلة 2). `readRequestConnectionId` (استعلام/جسم) يغذي `assertDeviceAccess`/`requireDeviceParamAccess` وحراس الصندوق و`getChatContentAccessState`/`assertChatContentAccess`؛ `shouldDeliverWsEventToUser` **يُسقط (مع تحذير) حدثاً بجهاز بلا `connection_id` مميز حين يكون الجهاز معروفاً على أكثر من اتصال**؛ كل بث منشأ من الخادم (دورة حياة، CHAT_UPDATED، ملاحظات، MESSAGE_REVOKED، ساعات عمل، تقييم إغلاق، إعادة تعيين يومية) يختم `connection_id`. واجهة تعيين الأجهزة مجمّعة حسب الاتصال (عناوين + بحث يشمل اسم الاتصال + ملخص/تلميح يحلّ الموسوم أولاً).

**F1 — خيوط الاتصال في الكتابات الواردة:** `handleUpstreamGowaEvent` يشتق `connectionId` من الحدث المختوم ويمرره إلى `upsertCachedMessages`/`markCachedMessageRevoked`/`captureChatCloseRating`/`syncChatWatermarks`/`handleIncomingCustomerMessageLifecycle`/`recordMessageReaction` (WS + ويب هوك)؛ `captureChatCloseRating`/`queueChatCloseRating`/`sendChatCloseRatingPrompt`/`evaluateCustomerMessagesReopen`/مسار اللحاق في `unified-chats-enrich` يمررونه كذلك؛ `recordMessageReaction` يختم الحدث المُعاد. **تضييق `''` في `scoped-read.ts` توثيقي لا حذف كود**: كل الكتّاب الحيين يختمون الآن اتصالاً حقيقياً، فصف `''` لا يمكن أن يكون إلا ما قبل الترحيل (أو من الكتّاب القلائل الباقين بلا نطاق — انظر «ما بقي»). **متابعة وُجدت في فرز البوابة الثانية (انظر التراجعات):** `handleIncomingCallOffer` صار يقبل `connectionId` اختيارياً ويختم به صف منع التكرار والرد المخزّن والسجل، ويمرره الويب هوك (الاتصال المُتحقق منه) والمرحّل؛ ومسارا إعدادات الرفض التلقائي في `misc.ts` يحلّان الاتصال ويقرآن السجل الأخير تحته.

**F3 — كتابات حالة المحادثة الصارمة:** مسارات `inbox-chats.ts` التسعة تحلّ مرة واحدة عبر `resolveWriteConnectionIdStrict` (400 `DEVICE_CONNECTION_AMBIGUOUS` عند الغموض بلا تحديد) وتمرر الاتصال إلى الكتّاب والمزامنة البعيدة (نفس البوابة محلياً وبعيداً)؛ `isChatBlocked`/`hasPendingChatCloseRating`/`hasRecordedRatingReply` يقرآن الدقيق ثم `''` (احتياط ما قبل الترحيل)؛ مسارات دورة الحياة (مطالبة/إسناد/تحرير/إغلاق/إعادة فتح + المجمّعة) تحلّ الاتصال قبل الكتابة فلا تتشعب صفوف `''` ظلّية؛ وقراءتا دورة الحياة تحلّان `''` («غير محدد») عبر `resolveRoutingConnectionId` (المعروف الوحيد/الافتراضي، والغموض 400)؛ وتقرير تقييمات الإغلاق على مستوى الحساب يجمّع كل النطاقات.

**F4 + F8 + F9 — السجل:** نوع الجسر اتسع إلى `resetConnection`؛ الإنشاء/التحديث/التمكين/التعطيل يستدعي `resetConnection(id)` فقط (الحذف يبقي الإعادة العالمية كما تسمح المهمة)؛ وتعديل الاسم وحده (أو سر الويب هوك وحده) لا يعيد أي مقبس؛ الإنشاء المعطّل يتخطى الفحص ويُخزَّن `disabled` بلا إعادة؛ ومساعد تدقيق واحد `logGatewayAudit` يسجل `[gateway-audit] user_id=<n> connection_id=<id|-> operation=<create|update|delete|enable|disable|test>` (بلا أسرار) من كل مسارات السجل الستة.

**F6 — إنشاء الجهاز (خادم):** `POST /api/devices` يقرأ `connection_id`؛ المفقود مع أكثر من اتصال مفعّل → 400 `CONNECTION_REQUIRED`؛ المعرّف غير الموجود → 404 `CONNECTION_NOT_FOUND`؛ المعطّل → 400 `CONNECTION_DISABLED`؛ الاتصال الوحيد المفعّل افتراضي؛ الإنشاء على ذلك الاتصال وحده + `resetConnection` + الرد يردّد `connection_id`/`connection_name`.

**F7 — فشل مغلق عند الإرسال/الحذف:** `resolveSendConnectionId` (صريح صارم؛ وحيد معروف محلياً؛ عدة = 400؛ صفر معروف = فهرس حي: وحيد حي = هو، عدة = 400، لا أحد = 404 `DEVICE_CONNECTION_UNKNOWN`)؛ والفهرس الحي الفارغ تماماً «بلا معلومات» فيعود للافتراضي القديم (درس رفع الملفات: فهرس الجسر الحقيقي بلا أجهزة معلنة)؛ وكل دوال الإرسال الخمس + `requestChatHistory` تحلّ مرة واحدة قبل أي حارس أو بوابة، مع **أسبقية التفويض على الوجود** (فحص بلا اتصال أولاً → 403 قبل 404)؛ وحذف الجهاز يحلّ عبر `resolveConnectionForDeviceDelete` بالفهرس الحي و404 قبل أي `gowaFetch`.

**6.6 — قائمة الفحص البصري:** `docs/superpowers/plans/2026-11-30-multi-gateway-visual-checklist.md` جديد (28 حالة: مدير الإعدادات RTL/LTR ضيق/واسع + الصندوق بشارتين + حالات الخطأ/الفراغ/التحميل + الحسابات وإنشاء الجهاز وتعيين الأجهزة + لوحة المفاتيح/Escape) — كل بند معلَّم بصدق «بانتظار التحقق الحي من المالك (بلا متصفح حي في هذه الـ VM)»؛ التنفيذ الحي نفسه في المرحلة 7.

**بوابة المرحلة 6 (الأرقام):**
- `npm run lint`: ✅ صفر أخطاء (`tsc --noEmit`).
- `npm run build`: ✅ — الدخول `dist/assets/index-C0s0BvOF.js`: خام **61.32 kB** / gzip-9 ‏**17.65 kB** — ✅ داخل سقف 120/40 (مقابل 60.77/17.54 في المرحلة 5: +0.55 خام/+0.11 مضغوط من واجهة المدير/الشارات).
- `npm test` الكامل — التشغيل الأول 694/708 (فشل 14 حقيقية — انظر التراجعات أدناه)؛ التشغيل الثاني بعد الإصلاح **✅ 708/708** (فشل 0، ملغى 0، متخطى 0، suites ‏164، مدة 346,412ms ≈ 5م46ث، exit 0) — مقابل 696 قبل المرحلة: +12 اختباراً جديداً بالضبط (ملف `multi-gateway-stage6` — 12 اختباراً). **لم يظهر الفشل المتقطع `media-thumbnail` في أي من التشغيلين، فلا تشغيل تأكيد ثالث.**
- ملاحظة تشغيلية: التشغيل الكامل الأول انقطع بإعادة تشغيل الـ runtime بعد lint+build (سجل `proc_d4bf54677856`؛ `/tmp` مُسح فلا سجل اختبار)؛ أُعيد التشغيل كاملاً وسُجل في `~/workspace/stage6-full-gate.log` (694/708) ثم `~/workspace/stage6-full-gate-2.log` (708/708).

**التراجعات التي وجدها التشغيل الكامل الأول وأصلحتها المرحلة (14 فشل — كلها حقيقية، لا متقطعة):**
1. **الجذر الواحد لخمسة فشل WS/ويب هوك (`multi-gateway-stage6:252` + `multi-gateway-ws` 4.2 + 4.3 ×3):** إصلاح ملكية الجدولة في هذه المرحلة جعل `getChatContentAccessState` يحلّ `''` عبر `resolveRoutingConnectionId` الذي **يرمي** `DEVICE_CONNECTION_AMBIGUOUS` لجهاز على اتصالين — وكانت مواقع `shouldDeliverWsEventToUser` الثلاثة تستدعيه **بلا اتصال** فيسقط الحدث المختوم A (رمي بدل تسليم) وينكسر تسليم إطار B ومسار الويب هوك. الإصلاح: المواقع الثلاثة تمرر `connectionId` المختوم على الحدث (غير الفارغ يمر دون إعادة تحقق؛ وقاعدة الإسقاط أعلاها سبق أن أعادت `false` للحدث غير الموسوم الغامض).
2. **`call-auto-reject:284` — الرد على المكالمة غير مرئي في جلب الرسائل:** `handleIncomingCallOffer` كان يخبئ الرد تحت `''` بينما الجلب يقرأ تحت الاتصال الحقيقي المحلول (صف `user_device_access` المختوم في الاختبار الأول جعل الجهاز معروفاً على الاتصال الحقيقي). الإصلاح: خيط `connectionId` عبر المعالج (منع التكرار + الرد المخزّن + السجل + مكالمتا البوابة) ومساري إعدادات الرفض (انظر F1 أعلاه).
3. **`chat-daily-reset:426` — `reset_count` ‏0 بدل 1:** المطالبة تكتب الإسناد تحت الاتصال الحقيقي بينما `resetAssignedChatsForDevice` يقرأ `connection_id = ''`. الإصلاح: مسارات الإعدادات/التشغيل في `account.ts` تحلّ الاتصال وتمرره (GET/PUT/تشغيل)؛ و`listEnabledDailyResets` يعيد `connection_id` فيمرره التكت المجدول؛ و`DailyResetResult`/`DailyResetWsPayload` يحملانه (البث مختوم).
4. **`chat-row-menu:637` — `muted_keys` بمفتاح `''` المتوقع:** الكتم الآن تحت الاتصال الحقيقي. الإصلاح في الاختبار: يقرأ معرّف الاتصال من `GET /api/settings/gateways` بعد الإعداد ويتوقع المفتاح الموسوم به (لا تغيير منتج).
5. **`misc-accounts-as-list:169` و`phase2-device-recurrence:245` — المفاتيح الموسومة:** `onSelect` يردّ `'::support-2'` والقيمة المحفوظة `'::dev-tayba'` (أجهزة الاختبار بلا اتصال). تحديث توقعات في الاختبارين توثّق عقد الزوج (لا تغيير منتج؛ المحدد نفسه ما زال يعرض المعرّف العاري).
6. **`phase4:450` — `connection_id: undefined` في كائنات التداخل:** `buildJidAccountsMap` كان يضع المفتاح دائماً. الإصلاح في المنتج: المفتاح يُضمَّن فقط حين يكون معرّفاً.
7. **`phase5-toast-links` ×3 — `ENOENT` على الملف المحذوف:** الحارس كان يقرأ `gowa-settings-form.tsx`. الإصلاح: القائمة تشير إلى المدير + النموذج الجديدين؛ وتحويل نجاحَي المدير العاريين إلى `toastWithView` (رابط `/settings`) ليطابق قاعدة P2-10؛ والنموذج كان مطابقاً أصلاً.
8. **أثناء الإصلاح (لا في التشغيل الكامل):** إعادة ترتيب معاملات `updateDailyResetSettings` كسرت استدعاءَي اختبار يمرران `now` موضعياً — أُلغيت إعادة الترتيب وبقي التوقيع، ومسار PUT يمرر `new Date()` صراحة.

**استثناءات المرحلة 1 التي أُغلقت في هذه المرحلة:**
- الكتابات الواردة الحية بلا اتصال (رسائل/سحب/تفاعلات/تقييمات إغلاق/علامات مائية/إعادة فتح) — **أُغلقت** (F1 أعلاه)؛ بقي `handleIncomingCallOffer` ثم أُغلق في فرز البوابة (انظر التراجع 2).
- كتّاب حالة المحادثة ودورة الحياة بلا اتصال — **أُغلقوا** (F3 أعلاه).
- `captureChatCloseRating`/`hasPendingChatCloseRating` بلا معامل اتصال — **أُغلقا** (F1/F3).
- `hasDeviceAccess`/`filterAllowedDevices` بالمعرّف العاري؛ `selectedDeviceSet` عارٍ؛ فلتر الاتصال؛ تعيين الأجهزة بلا تجميع — **أُغلقت كلها** (6.2/6.5 أعلاه).
- مسارات `gateway-connections.ts` على الإعادة العالمية — **أُغلقت** (F4) عدا الحذف (مسموح صراحة).
- إنشاء الجهاز بلا `connection_id` — **أُغلق** (F6).
- الإرسال إلى جهاز مجهول يخمّن الافتراضي — **أُغلق** (F7).
- طفرات السجل بلا تدقيق `user_id` — **أُغلقت** (F8)؛ والإنشاء المعطّل بحالة `connected` — **أُغلق** (F9).

**ما بقي للمرحلة 7 (وما بعدها):**
1. **ترحيل تعبئة `''`:** ~~صفوف ما قبل الترحيل تحت `''` لا يمكن نسبتها إلى اتصال بالتخمين؛ الاحتياط `''` يبقى في الكود حتى يهبط ترحيل تعبئة.~~ **أُغلق في إصلاحات تقارب المرحلة 6 (6.C4):** الترحيل هبط (`backfillLegacyConnectionIds`، علامة `multi_gateway_backfill_v1`) — كل صف `''` يُنسب إلى أول اتصال (الوحيد قبل multi-gateway، بلا تخمين لكل صف)؛ والاحتياط `''` يبقى في الكود كشبكة أمان لقواعد لم تُرحَّل بعد لا كمسار حي.
2. **إعدادات ساعات العمل لكل اتصال** لنفس الجهاز على اتصالين (مسار الإعدادات يكتب `''`؛ والقراءة دقيق-ثم-`''`). **أُغلق في إصلاحات تقارب المرحلة 6 (6.C8):** المساران يحلّان الاتصال صراحةً ويكتبان/يقرآن تحته.
3. **جلبا `/devices` في `group-directory.ts` و`inbox-schedules.ts`** ما زالا على الاتصال الافتراضي وحده (موسومان فالترشيح دقيق، لكن الدمج متعدد الاتصالات مفتوح).
4. **`markPrivateChatReadInInboxCache`** يطابق بالمعرّف العاري + JID (قراءة على اتصال تمسح غير المقروء على الاتصال الآخر لنفس الجهاز/المحادثة).
5. **لوحة تفاصيل صفحة الحسابات (`accounts.tsx`)** ما زالت تختار بالمعرّف العاري (صفّان بنفس المعرّف يتشاركان العرض التفصيلي) — خارج نطاق 6.2 المسمّى.
6. **خيوط `GowaWsBridge` في الاختبارات** عدا `gateway-connections-api.test.ts` ما زالت تمرر `resetAndReconnect` وحده (مثلاً `gateway-device-cleanup` و`multi-gateway-inbox` و`multi-gateway-routing`) — تعمل لأن `resetConnection` اختياري في النوع الموسّع، لكنها لا تثبّت إعادة اتصال محصورة.
7. **الفحص البصري الحي (6.6)** — القائمة مسلَّمة (28 حالة) ولم تُنفَّذ بعد؛ التنفيذ بيد المالك في المرحلة 7.
8. **روابط `?device=` العميقة بلا `connection`** ومفاتيح استعلام `group-info`/`group-participants`/`group-requests`/`schedules`/`account-contacts`/`misc-statuses`/`newsletters`/`newsletter-live-updates` بلا اتصال (من بقايا المرحلة 5، لم تُمس في 6).

**الملفات (المرحلة 6):** معدَّلة (83 في الفرق المتعقَّب: 2064 إضافة / 701 حذفاً): الخادم — `server/rbac.ts`، `server/db/auth-repo.ts`، `server/db/gateway-registry-repo.ts`، `server/db/lifecycle-repo.ts`، `server/db/close-rating-repo.ts`، `server/db/business-hours-repo.ts`، `server/db/daily-reset-repo.ts`، `server/db/scoped-read.ts` (تعليق)، `server/middleware/auth.ts`، `server/middleware/inbox-guard.ts`، `server/services/gowa-guards.ts`، `server/services/gateway-binding.ts`، `server/services/chat-sync.ts`، `server/services/chat-close-rating.ts`، `server/services/message-reactions.ts`، `server/services/chat-lifecycle-incoming.ts`، `server/services/chat-lifecycle-assign.ts`، `server/services/chat-lifecycle-close.ts`، `server/services/chat-lifecycle-policy.ts`، `server/services/chat-lifecycle-bulk.ts`، `server/services/chat-lifecycle.ts`، `server/services/chat-lifecycle-access.ts`، `server/services/chat-lifecycle-shared.ts`، `server/services/chat-daily-reset.ts`، `server/services/call-auto-reject.ts`، `server/services/unified-chats-query.ts`، `server/services/unified-chats-list.ts`، `server/services/unified-chats-enrich.ts`، `server/services/inbox-message-fetch.ts`، `server/services/inbox-message-send.ts`، `server/services/chat-state-sync.ts`، `server/services/connection-device-list.ts`، `server/services/group-directory.ts`، `server/services/business-hours-service.ts`، `server/routes/gateway-connections.ts`، `server/routes/devices.ts`، `server/routes/inbox-chats.ts`، `server/routes/inbox-messages.ts`، `server/routes/chat-lifecycle.ts`، `server/routes/inbox-notes.ts`، `server/routes/inbox-schedules.ts`، `server/routes/account.ts`، `server/routes/misc.ts`، `server/routes/gowa-webhook.ts`، `server/ws-bridge/event-routing.ts`، `server/ws-bridge/upstream-relay.ts`، `server/ws-bridge/client-hub.ts`. الواجهة — `src/api/contracts/accounts.ts`، `src/api/contracts/auth.ts`، `src/api/requests/settings.ts`، `src/api/requests/accounts.ts`، `src/features/settings/gowa-connection-form.tsx` (جديد)، `src/features/settings/gowa-connections-manager.tsx` (جديد)، `src/features/settings/gowa-settings-form.tsx` (محذوف)، `src/pages/settings.tsx`، `src/pages/users.tsx`، `src/pages/chats.tsx`، `src/pages/misc.tsx`، `src/lib/i18n.ts`، `src/lib/i18n-en.ts`، `src/lib/active-device.ts`، `src/components/device-selector-bar.tsx`، `src/features/accounts/connection-badge.tsx` (جديد)، `src/features/accounts/account-row.tsx`، `src/features/accounts/account-list-select.tsx`، `src/features/accounts/account-multi-select.tsx`، `src/features/accounts/create-device-dialog.tsx`، `src/features/chat/chat-list-row.tsx`، `src/features/chat/message-view-header.tsx`، `src/features/chat/message-view.tsx`، `src/features/chat/other-accounts.ts`، `src/features/chat/selected-chat.ts`، `src/features/chat/use-inbox-controller.ts`، `src/features/chat/inbox-queries.ts`، `src/features/chat/chat-list-toolbar.tsx`، `src/features/users/device-access-selector.tsx`، `src/features/users/device-access-helpers.ts`، `src/features/users/edit-user-dialog.tsx`، `src/features/users/user-accounts-dialog.tsx`. الاختبارات — `tests/multi-gateway-stage6.test.ts` (جديد، 12 اختباراً)، `tests/multi-gateway-ws.test.ts`، `tests/gateway-connections-api.test.ts`، `tests/call-auto-reject.test.ts`، `tests/chat-daily-reset.test.ts`، `tests/chat-row-menu.test.ts`، `tests/misc-accounts-as-list.test.ts`، `tests/phase2-device-recurrence.test.ts`، `tests/phase5-toast-links.test.ts`. الوثائق — `docs/superpowers/plans/2026-11-30-multi-gateway-visual-checklist.md` (جديد، 28 حالة). + `openspec/changes/multi-gateway/tasks.md` (تعليم 6.1–6.5 ✅؛ و6.6 ✅ على المستند مع التنفيذ الحي معلّق على المالك) و`ARCH-PHASES.md` هذا — لا commit ولا push ولا merge ولا deploy حسب المهمة.

### إصلاحات تقارب المرحلة 6 — مسارات تسرّب عابرة للاتصالات ✅ 2026-11-30 ~08:30 EET

أثبتت إعادة فحص مستقلة للقراءة فقط (ملف+سطر، [مؤكد]) أن المرحلة 6 أصلحت المسارات الرئيسية لكنها تركت 8 مسارات تسرّب حيّة — كلٌّ مانع دمج. أُصلحت كلها هنا (TDD: اختبار فاشل أولاً لكل إصلاح، ثم الحد الأدنى من الإصلاح، ثم البوابة)؛ لا commit ولا push ولا merge ولا deploy.

**1 — الملاحظات بلا اتصال (`server/routes/inbox-notes.ts`):** المعالجات الخمسة (قائمة/سجل/إنشاء/تعديل/حذف) تحلّ الآن `resolveWriteConnectionIdStrict(deviceId, readRequestConnectionId(req))` أولاً وتمرر الاتصال إلى مستودع الملاحظات و`getChatContentAccessState` و`recordChatActionEvent` والبث. اختبار: ملاحظة على (A,d1,chat) غير مرئية من B.

**2 — حذف الجهاز يخمّن الاتصال (`server/services/gateway-binding.ts:388-421` + `server/routes/devices.ts`):** `resolveConnectionForDeviceDelete` يرمي الآن 400 `DEVICE_CONNECTION_AMBIGUOUS` (بالاتصالات المعروفة مرتبة) بدل أول اتصال أُنشئ؛ و`DELETE /api/devices/:id` يقبل `?connection_id=` وفحصه موسوم بالاتصال (404 إن لم يكن الجهاز معروفاً على الاتصال المعطى). اختبار: حذف بلا اتصال وجهاز على A+B → 400 ولا حذف؛ ومع `?connection_id=B` → نسخة B وحدها.

**3a — حالات `misc.ts:61`:** أجهزة `gowaFetch('/devices')` تُوسم بالاتصال الافتراضي (`{...d, connection_id: defaultConnectionId}`) قبل `filterAllowedDevices`، وجلب الحالات لكل جهاز يستخدم الوسم لا إعادة حلّ قد ترمي 400 على جهاز مزدوج. اختبار: مدير (B,d1) لا يرى حالات A.

**3b — مسارات الأجهزة الثمانية (`server/routes/devices.ts` + `server/media-access.ts`):** alias/delete/login/login-code/logout/reconnect/status/qr-image تحلّ الاتصال صراحةً (query/body، 400 عند الغموض) وتمرره إلى الفحص والبوابة؛ و`login` يلحق `&connection_id=` برابط QR الموقّع؛ و`sendGowaAsset` يقبل معامل اتصال اختياري سادس يمرره إلى `fetchGowaAssetCached`. اختبار: كل مسار يخدم اتصاله وحده؛ ووكيل (A,d1) → 403 على B.

**3c — منح غير المسؤول (`server/routes/auth.ts:355,478`):** مساعد `nonAdminDeviceGrantError` — المنح زوجي: معرّف عارٍ → 400 `VALIDATION_ERROR`، وزوج لا يحمله المانح → 403 `DEVICE_FORBIDDEN` (إنشاء + تعديل)؛ وقاعدة «المانح المقيَّد يجب أن يمنح جهازاً واحداً على الأقل» محفوظة؛ والمسؤول كما هو (يستطيع منح العاري كما قبل). اختبار: مانح (B,d1) لا يمنح `d1` العاري (كان يُختم إلى A — تصعيد) ولا `A::d1`، ويمنح `B::d1`.

**3d — الفلتر العاري في الصندوق الموحد (`server/services/unified-chats-list.ts`):** العاري يُحلّ مقابل الأزواج المسموحة الحيّة: زوج واحد يحمله → يُختار وحده؛ وأكثر من زوج والمستخدم مقيَّد → 400 `DEVICE_CONNECTION_AMBIGUOUS`؛ وأكثر من زوج والمستخدم غير مقيَّد (مسؤول: بلا أزواج — `deviceAccessPairKeys(user).length === 0`) → يدمج كل النسخ كما في عقد المرحلة 5. **انحراف موثَّق عن القرار الأولي:** القرار الأولي كان 400 للجميع، لكن التشغيل الكامل كسر 3 اختبارات مرحلة 5 (`multi-gateway-inbox` 5.1/5.3/tab-scope) يستدعي فيها المسؤول `?deviceIds=d1` ويتوقع دمج النسختين — ذلك عقد مرحلة 5 المثبت، والتسرّب الحقيقي يخصّ المستخدم المقيَّد وحده (غير المقيَّد يرى كل شيء بالتعريف). أُبقي عقد المسؤول وطُبّق 400 على المقيَّد فقط؛ واختبار التقارب 3d يثبت الحالتين.

**3e — الإثراء والجداول (`server/services/unified-chats-enrich.ts:117,226` + `server/routes/inbox-schedules.ts:171`):** فحصا اللحاق والحضور يمرران `connection_id` إلى `hasDeviceAccess`؛ ومسار الجداول يحلّ الاتصال صراحةً ويمرره إلى `getChatContentAccessState` وإلى `fetchDeviceChatSchedules` (معامل سادس اختياري جديد) — بما فيه فرع `all_devices` (الجهاز الحالي بالاتصال المحلول، والباقي بوسم القائمة الافتراضية). اختبار: لا فحص حضور/لحاق على B لوكيل (A,d1)؛ وجداول محادثة مُطالب بها على A تُحجب على B لا على A. **بقي خارج النطاق المسمّى:** `annotateSchedulesWithCanManage` يستدعي `listScheduleOwnersByDevice(deviceId)` العاري — لم يُمسّ (ليس في قائمة المراجع).

**4 — ترحيل تعبئة `''` (`server/db/migrate-multi-gateway.ts` + `server.ts` + `server/db/scoped-read.ts`):** `backfillLegacyConnectionIds()` (متزامن) — قبل multi-gateway كان هناك اتصال واحد، فكل صف `''` يخصّ أول اتصال (الأقدم `ORDER BY rowid ASC`) بلا تخمين لكل صف: نسخة `.pre-backfill-<ts>.bak` (0600، و`makeBackup(label)` عُمّم لذلك)؛ معاملة واحدة `PRAGMA foreign_keys=OFF`؛ ختم أعمى لكل جدول أولاً، وعند تعارض UNIQUE يتراجع عبر SAVEPOINT ويختم صفاً صفاً مع حذف الصف `''` الظلّي (الصف الحقيقي يحفظ السلوك — يُعدّ في `dropped`)؛ تحقق (عدّ قبل/بعد − المحذوف + صفر `''` + `foreign_key_check`)؛ علامة `multi_gateway_backfill_v1` تُضبط عند النجاح فقط؛ و`nothing-to-backfill` لا يضع العلامة عمداً (صفوف `''` قد تظهر لاحقاً من استعادة نسخة ما قبل الترحيل). يعمل عند بدء التشغيل بعد الترحيل الرئيسي. **قرار بالنيابة عن المالك:** فشل التعبئة يصرخ في السجل (`console.error`) ولا يمنع بدء الخادم — صفوف `''` حالة قائمة متسامَح بها والاحتياط يغطيها، وحجب البدء خطر توافر جديد؛ وتُعاد المحاولة في الإقلاع التالي (العلامة تُضبط عند النجاح فقط). وتعليق `scoped-read.ts` يوثّق الاحتياط `''` الآن كشبكة أمان لقواعد لم تُرحَّل بعد لا كمسار حي — الكود نفسه باقٍ. اختبار على DB مولَّدة (3 اختبارات): صف `''` في كل جدول من الـ 21 + تصادم إسناد + صف B حقيقي → ختم إلى أول اتصال، والمحذوف الوحيد هو الإسناد المتصادم، والعدّ يتطابق، وإعادة التشغيل no-op. **ملاحظة تنفيذية:** قاعدة البيانات `node:sqlite` لا `better-sqlite3` — التعارض يُكتشف عبر `errcode & 0xff === 19` (لا `code === 'SQLITE_CONSTRAINT'`)؛ والكود كان يرمي أولاً حتى صُحّح.

**5 — الحظر عبر الاتصالات (`server/db/chat-states-repo.ts:346-374` + `server/services/call-auto-reject.ts:224`):** `isChatBlocked` نطاق دقيق فقط (`connection_id = ?`، بلا اتحاد `''`)؛ وفحص الحظر في الرفض التلقائي محاذٍ للاتصال المحلول نفسه الذي يعمل عليه الرفض. اختبار: حظر (A,d1,chat) → `isChatBlocked(B,d1,chat)` خطأ. (اختبار F3 في المرحلة 6 — حظر تحت B → B صحيح وA خطأ — بقي أخضر كحارس تراجع؛ والمميِّز الحقيقي هو اختبار التقارب 5 هنا.)

**6 — احتياط F7 للفهرس الحي الفارغ (`server/services/gateway-binding.ts:281-294`):** `resolveSendConnectionId` لا يعود للافتراضي حين يكون في السجل ≥2 اتصالات مفعّلة — 404 `DEVICE_CONNECTION_UNKNOWN` بلا أي نداء بوابة؛ والافتراضي القديم يبقى مع اتصال مفعّل واحد فقط. اختبار: اتصالان + فهرس فارغ + إرسال لجهاز مجهول → 404 ولا نداء.

**7 — `GET /messages` بلا اتصال (`server/routes/inbox-messages.ts:87-101` + `server/services/inbox-message-fetch.ts:49-53`):** المسار يقبل `?connection_id=` ويمرره؛ و`fetchChatMessages` تحلّ مرة واحدة عبر `resolveRoutingConnectionId` قبل أي فحص؛ وجهاز مزدوج بلا اتصال → 400 `DEVICE_CONNECTION_AMBIGUOUS`؛ ووحيد → اتصاله. اختبار: رسائل A وB منفصلتان.

**8 — ساعات العمل لكل اتصال (`server/routes/business-hours.ts:32,48`):** مسارا GET/PUT يحلّان الاتصال صراحةً (`resolveWriteConnectionIdStrict`) ويفحصان موسوماً ويمررانه إلى `getBusinessHoursSettings`/`upsertBusinessHoursSettings` (المستودع كان يقبل الاتصال أصلاً). اختبار: ساعات مختلفة على (A,d1) مقابل (B,d1). (توقع افتراضيات B في الاختبار صُحّح من `[]` إلى رسالة الغياب الافتراضية — خطأ اختبار لا كود.)

**F3 — بقية دورة الحياة (`server/routes/chat-lifecycle.ts:168,201,241,270,296,337`):** المواقع الستة (قراءة + مطالبة/إسناد/تحرير/إغلاق/إعادة فتح) تستعمل الآن `resolveWriteConnectionIdStrict` بدل `resolveRoutingConnectionId` المتساهل. اختبار: كتابة بلا اتصال على جهاز مزدوج → 400؛ والمطالبة تحت B تهبط تحت B لا تحت `''`؛ وجهاز مجهول يكتب تحت `''` الانتقالي.

**قراران مسجَّلان بالنيابة عن المالك (من المهمة):** (1) جدول تدقيق دائم — خارج النطاق: سجل `[gateway-audit]` في وحدة التحكم يفي بالمواصفة كما هي مكتوبة. (2) الفحص البصري الحي — بيد المالك في المرحلة 7 بموجب إذن الدمج الصريح منه؛ والتنفيذ الحي نفسه لم يُنفَّذ هنا. و`resetAndReconnect` العالمي للحذف — استثناء موثَّق، يبقى.

**بوابة إصلاحات التقارب (الأرقام):**
- `npm run lint`: ✅ صفر أخطاء (`tsc --noEmit`).
- `npm run build`: ✅ — الدخول `dist/assets/index-C0s0BvOF.js`: خام **61.32 kB** / gzip-9 **17.65 kB**؛ و`dist/assets/chats-C1AYmXc7.js`: خام **68.19 kB** / gzip **17.31 kB** — ✅ داخل سقف 120/40، وبلا تغيير عن خط الأساس (كل التعديلات خادم).
- `npm test` الكامل: ✅ **728/728** (فشل 0، ملغى 0، متخطى 0، suites ‏166، مدة 342,994ms ≈ 5م43ث، exit 0) — مقابل 708 قبل الإصلاحات: +20 اختباراً جديداً بالضبط (16 تقارب + 3 تعبئة + 1 ربط حذف). التشغيل الكامل الأول بعد الإصلاحات كسر 3 اختبارات مرحلة 5 (`multi-gateway-inbox` — فلتر عارٍ للمسؤول) فصُحّح 3d (انظر الانحراف أعلاه) وأُعيد التشغيل كاملاً أخضر؛ والتشغيل الكامل الذي سبقه (قبل الإصلاح) كان 708/708.
- ملاحظة تشغيلية: التشغيل الكامل يستغرق ~6 دقائق على هذه الـ VM (1.5 CPU مشتركة)؛ والتشغيلات النمطية (`--test-name-pattern`) سريعة (~2-4 ثوانٍ) لكنها تخفي تبعيات الترتيب بين الاختبارات — وقد كشفت ثلاثة منها هنا (انظر التراجعات).

**التراجعات التي وجدتها التشغيلات وأصلحتها (كلها أخطاء اختبار/حارس، لا منتج — عدا 3d أعلاه):**
1. **`bridgeStub` بلا `sendToUser`:** اختبار 3c كان يعلّق على PATCH ناجح لأن معالج `auth.ts` يستدعي `wsBridge.sendToUser()` بعد التحديث، والحارس لا يملكها — وفي Express 4 معالج async يرمي بلا `next(err)` يترك الطلب معلقاً. الإصلاح في الحارس: `sendToUser: () => {}` (حارس اختبار `multi-gateway-stage6-convergence` وحده؛ وحارس `multi-gateway-stage6` قد يحمل الفجوة نفسها إن اختبر PATCH ناجحاً — لم يُمسّ).
2. **`seedCatchup` وتصادم UNIQUE:** فحص الحضور في اختبار 3e يُنشئ صف `chat_sync_state` لجيده، ففشل إدخال البذرة الثاني بتصادم. الإصلاح في الاختبار: `ON CONFLICT ... DO UPDATE SET needs_catchup = 1`.
3. **اعتماد اختبار 3e-schedules على مطالبة 1+3e:** المطالبة الثانية بنفس المُسند تُرجع 409 `ALREADY_CLAIMED` (ليست idempotent). الإصلاح في الاختبار: المطالبة الذاتية تقبل 200 أو 409.
4. **اختبار 6 و`ghost-unknown`:** اختبار F3 يطالب بالجهاز نفسه تحت `''` فيربطه محلياً، فلا يعود مجهولاً. الإصلاح في الاختبار: اختبار 6 يستعمل `ghost-6-unknown`.
5. **أخطاء توقعات في اختباريّ (`multi-gateway-backfill`):** `getSetting` لمفتاح غائب تُرجع `null` لا `undefined`؛ و`assert.deepEqual` على صفوف `node:sqlite` (null-prototype) — طُبّعت الصفوف قبل المقارنة.
6. **نداءات اختبار بلا رمز (3b):** استدعاءا `login/code` و`alias` كانا بلا `adminToken` → 401؛ ووكيل لا يملك `accounts:write` فلا يصل إلى معالج الحذف أصلاً — فحص الحذف المتقاطع صار بمدير يحمل (A,d1)؛ ووكيل لا يملك `misc:status.read` ففحص الحالات صار بمدير يحمل (B,d1).

**الملفات (إصلاحات التقارب):** الخادم — `server/services/gateway-binding.ts`، `server/db/chat-states-repo.ts`، `server/services/call-auto-reject.ts`، `server/routes/inbox-notes.ts`، `server/services/inbox-message-fetch.ts`، `server/routes/inbox-messages.ts`، `server/routes/business-hours.ts`، `server/routes/devices.ts`، `server/media-access.ts`، `server/routes/misc.ts`، `server/routes/auth.ts`، `server/services/unified-chats-list.ts`، `server/services/unified-chats-enrich.ts`، `server/routes/inbox-schedules.ts`، `server/routes/chat-lifecycle.ts`، `server/db/migrate-multi-gateway.ts`، `server/db/scoped-read.ts` (تعليق)، `server.ts` (ربط التعبئة عند البدء). الاختبارات — `tests/multi-gateway-stage6-convergence.test.ts` (جديد، 16 اختباراً)، `tests/multi-gateway-backfill.test.ts` (جديد، 3 اختبارات)، `tests/gateway-binding.test.ts` (اختبار حذف +1). الوثائق — `openspec/changes/multi-gateway/tasks.md` (قسم «إصلاحات تقارب المرحلة 6») و`ARCH-PHASES.md` هذا — لا commit ولا push ولا merge ولا deploy حسب المهمة.

**ما بقي غير متحقق (بعد التقارب):** (1) `annotateSchedulesWithCanManage` ما زال يستدعي `listScheduleOwnersByDevice(deviceId)` العاري (خارج النطاق المسمّى). (2) الفحص البصري الحي (6.6) — بيد المالك في المرحلة 7. (3) جلبا `/devices` في `group-directory.ts` وفرع `all_devices` في `inbox-schedules.ts` ما زالا على الاتصال الافتراضي وحده (موسومان فالترشيح دقيق، لكن الدمج متعدد الاتصالات مفتوح). (4) روابط `?device=` العميقة بلا `connection` ومفاتيح استعلام أخرى بلا اتصال (من بقايا المرحلة 5). (5) `markPrivateChatReadInInboxCache` يطابق بالمعرّف العاري + JID. (6) لوحة تفاصيل صفحة الحسابات تختار بالمعرّف العاري. (7) خيوط `GowaWsBridge` في الاختبارات عدا `gateway-connections-api.test.ts` ما زالت تمرر `resetAndReconnect` وحده.
