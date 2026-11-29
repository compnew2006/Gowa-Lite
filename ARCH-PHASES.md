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
| 3 — حراس المسارات + خدمات الخادم | ⬜ لم تبدأ | — | تقسيم `chat-lifecycle.ts` ‏(1193) و`unified-chats-service.ts` ‏(920)؛ ترحيل `Map` من `inbox-chats.ts`. |
| 4 — منسّق البث + تقسيم الجسر | ⬜ لم تبدأ | — | استخراج الاشتراك من `app-shell.tsx` إلى `src/lib/live-coordinator.ts`؛ تقسيم `server/ws-bridge.ts` ‏(969)؛ فحص الحزمة إلزامي. |
| 5 — واجهة المحادثات | ⬜ لم تبدأ | — | تقسيم `chat-list.tsx` ‏(1309) و`message-view.tsx` ‏(1075)؛ الخطاف الموحد موجود — لا إعادة بناء. |
| 6 — الشاشات الإدارية + المراجعة | ⬜ لم تبدأ | — | تبسيط `users.tsx` و`account.tsx` و`scheduled.tsx` و`misc.tsx` و`group-workspace-panel.tsx` ‏(891)؛ التحقق البصري الحي «جاهز للتحقق» — تنفيذه من الوكيل الأب (قيد مسجَّل). |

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
