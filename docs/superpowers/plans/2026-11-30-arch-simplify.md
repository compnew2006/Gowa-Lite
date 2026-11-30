# خطة: إعادة تثبيت التبسيط المعماري لـ Gowa-Lite — 2026-11-30

## لماذا (سطران)

الخطة الحاكمة (`~/workspace/user/files/implementation_plan.md`) نُفِّذت فعلاً في
الكوميت `9599a32` (2026-11-27)، ثم تراجع جزء منها عندما أعاد الكوميت `a8ecb28`
الحزم الأربع المحذوفة بعد ساعتين. هذه الخطة تعيد تثبيت التبسيط وتكمل بقاياه
على `main@6316657` (فرع `arch/simplify`)، بلا أي تغيير بصري أو وظيفي.

## خط الأساس [مؤكد] (المرحلة 0، 2026-11-30 ~00:30 EET)

- البيئة: Node v24.22.1 / npm 10.9.4 — `npm ci` ناجح (264 حزمة).
- `npm run lint` (`tsc --noEmit`): ناجح، صفر أخطاء.
- `npm run build`: ناجح في 7.00 ث.
- `npm test` كاملاً: ✅ 594/594 ناجح (suites ‏150، فشل 0، ملغى 0، متخطى 0،
  مدة 416.4 ث ≈ 6م56ث) — 73 ملف `*.test.ts`.
- ملف الدخول `dist/assets/index-Cw-lH9QG.js`: خام 60,085 بايت (58.68 kB) /
  gzip ‏17,211 بايت (16.81 kB) — داخل السقف (≤ 120 / ≤ 40 kB).
- رقم المراقبة: كل ما يرجع إليه `dist/index.html` عند أول تحميل = 679.17 kB خام /
  199.30 kB مضغوط (انظر التحدي 2).

## التحدي أولًا (مجلس الخبراء)

- **الخطة تصف حالة قديمة — معظمها منجز [مؤكد]:** `server/db.ts` ‏182 سطراً
  واجهة توافق قائمة (لا وحدة أحادية ~3170 سطراً)؛ `src/api/client.ts` ‏17 سطراً
  واجهة توافق قائمة؛ `use-inbox-controller.ts` موجود ويخدم العرضين؛ مشترك WS
  واحد في `app-shell.tsx`؛ كاش المجموعات في `server/services/group-directory.ts`
  أصلاً؛ 73 ملف اختبار لا 22. تنفيذ الخطة حرفياً يعيد بناء ما هو موجود.
  **الحل:** كل مرحلة أدناه «إكمال بقايا» وتبدأ بخطوة تحقق «هل هذا موجود؟».
- **ميزانية الحزمة لها قراءتان [مؤكد]:** ملف الدخول وحده ✅، لكن مجموع أول
  تحميل 679.17 / 199.30 kB ❌ (5.7× السقف). **الحل:** البوابة على تعريف
  «ملف الدخول» (مطابق `AGENTS.md`)، والرقم الكلي يُسجَّل كمراقبة فقط.
  قرار خفض الحمل الأولي الفعلي يُترك للوكيل الأب — ليس في هذه المبادرة.
- **التحقق البصري الحي لا يمكن لوكيل فرعي إجراؤه [مؤكد]:** المرحلة 6 تُسلَّم
  «جاهزة للتحقق الحي» مع قائمة فحص مكتوبة؛ التنفيذ من الوكيل الأب.
- **التراجع سيتكرر بلا حارس [مؤكد]:** الحزم الأربع عادت عبر تحديث روتيني.
  **الحل:** اختبار حراسة `tests/dependency-hygiene.test.ts` في المرحلة 1.

## ماذا يجب أن يكون صحيحًا (معايير القبول)

1. بعد كل مرحلة: `lint` صفر أخطاء + `build` ناجح + `npm test` ‏100% + (مراحل 4–6)
   ملف الدخول ≤ 120 kB خام / ≤ 40 kB مضغوط.
2. لا تغيير في أي سلوك ظاهري أو نص أو لون أو مسار عمل؛ لا تغيير في مخطط DB
   ولا عقود REST/WS ولا أسرار البوابة.
3. كل واجهة توافق (`server/db.ts`، `src/api/client.ts`، `src/api/types.ts`)
   تبقى نقطة الاستيراد الوحيدة؛ لا استيراد مباشر لوحدة داخلية جديدة.
4. لا دفع ولا دمج ولا نشر؛ لا مساس بـ`/opt/gowa-lite` الحي ولا بالبوابة ولا
   بأي worktree آخر.

## خارج النطاق

- لا إعادة بناء لما هو منجز (مستودعات DB، عميل API، خطاف المحادثات، مشترك WS).
- لا خفض للحمل الأولي الكلي (679.17 kB) — مراقبة فقط.
- لا تغيير في مخطط قاعدة البيانات؛ لا تعديل لتوقعات الاختبارات القائمة إلا مع
  الحفاظ على النتيجة النهائية.
- لا تحقق بصري حي داخل هذه المبادرة (قائمة فحص فقط في المرحلة 6).

## المهام (كل مهمة 2–5 دقائق، بمسار ملف دقيق)

### المرحلة 0 — خط الأساس + المواصفة ✅ منجزة

- [x] قراءة `implementation_plan.md` + `custom-skills/impeccable/reference/operate.md`
      + `craft-floor.md` + `Gowa-Lite-arch-simplify/AGENTS.md`.
- [x] `npm ci` في `~/workspace/Gowa-Lite-arch-simplify` + بوابة خط الأساس كاملة
      + قياس الحزمة من `dist/`.
- [x] تحقق grep: الحزم الأربع / `fflate` في `src/lib/media-download.ts` /
      `server/db.ts` ‏182 سطراً / 73 ملف اختبار / أكبر 10 ملفات.
- [x] كتابة `openspec/changes/arch-simplify/proposal.md` + `specs/*/spec.md` +
      `tasks.md` + هذه الخطة + `ARCH-PHASES.md`.

### المرحلة 1 — الاعتماديات (30 دقيقة تقريباً)

- [ ] حذف 4 أسطر من `package.json` (`@google/genai` س19، `motion` س33،
      `vite-plugin-singlefile` س42، `autoprefixer` س54) + `npm install`.
- [ ] إنشاء `tests/dependency-hygiene.test.ts` (يقرأ `package.json` +
      `package-lock.json` ويفشل على الأسماء الأربعة).
- [ ] تحقق بقاء `fflate` و`compression`: بناء ناجح + chunk ‏`message-media-*.js`
      موجود في `dist/assets/`.
- [ ] تدقيق `shared/whatsapp-identity.ts` + `shared/gowa-payload.ts` +
      `src/lib/phone.ts` + `src/lib/events.ts` — توحيد أي تكرار يُكتشف.
- [ ] البوابة كاملة + تحديث `ARCH-PHASES.md`.

### المرحلة 2 — بقايا SQL (45 دقيقة تقريباً)

- [ ] إنشاء `server/db/schedule-ownership-repo.ts` ونقل 3 استعلامات من
      `server/services/schedule-ownership.ts:52,78,91` + تصدير من `server/db.ts`.
- [ ] تحقق grep صفر SQL خارج `server/db/`.
- [ ] (اختياري) تقسيم `server/db/messages-repo.ts` ‏(1062) داخلياً.
- [ ] (اختياري) تقسيم `server/db/auth-repo.ts` ‏(802) داخلياً.
- [ ] البوابة كاملة + تحديث `ARCH-PHASES.md`.

### المرحلة 3 — خدمات الخادم (نحو ساعتين)

- [ ] حارس مشترك من `server/middleware/auth.ts` + `server/services/gowa-guards.ts`
      يُحقن في `server/routes/inbox-chats.ts` و`inbox-messages.ts` و`inbox-notes.ts`
      و`inbox-schedules.ts` و`inbox-media.ts` و`inbox-lists.ts`.
- [ ] تقسيم `server/services/chat-lifecycle.ts` ‏(1193) إلى وحدات نطاقية.
- [ ] تقسيم `server/services/unified-chats-service.ts` ‏(920).
- [ ] ترحيل `Map` من `server/routes/inbox-chats.ts:62,82,103` إلى خدمات؛
      اختصار `server/routes/inbox-messages.ts` ‏(764) و`server/routes/groups.ts` ‏(747).
- [ ] البوابة كاملة + تحديث `ARCH-PHASES.md`.

### المرحلة 4 — البث المباشر (نحو ساعة)

- [ ] إنشاء `src/lib/live-coordinator.ts` ونقل الاشتراك من
      `src/components/layout/app-shell.tsx` إليه.
- [ ] تحقق grep: مشترك واحد + `new WebSocket` واحد (`src/lib/ws.ts:82`).
- [ ] تقسيم `server/ws-bridge.ts` ‏(969) إلى 3 وحدات دون تغيير الأحداث.
- [ ] قياس الحزمة + تسجيل رقمي المراقبة.
- [ ] البوابة كاملة + تحديث `ARCH-PHASES.md`.

### المرحلة 5 — واجهة المحادثات (نحو ساعتين)

- [ ] تحقق أولاً: `use-inbox-controller.ts` يخدم `src/pages/chats.tsx:82,217`
      — لا إعادة بناء؛ سجّل أي تكرار متبقٍّ قبل توحيده.
- [ ] تقسيم `src/features/chat/chat-list.tsx` ‏(1309).
- [ ] تقسيم `src/features/chat/message-view.tsx` ‏(1075) إلى الخطافات
      والحوارات القائمة (`use-message-history.ts`، `use-message-timeline-scroll.ts`،
      `revoke-message-dialog.tsx`).
- [ ] البوابة كاملة + فحص الحزمة + تحديث `ARCH-PHASES.md`.

### المرحلة 6 — الشاشات الإدارية + التسليم (نحو ساعتين + تحقق حي خارجي)

- [ ] فصل حوارات `src/pages/users.tsx` ‏(359).
- [ ] تبسيط `src/pages/account.tsx` ‏(693) و`src/pages/scheduled.tsx` ‏(759)
      و`src/pages/misc.tsx` ‏(725) و`src/features/groups/group-workspace-panel.tsx` ‏(891).
- [ ] تطبيق impeccable (Operate + craft-floor) على أي تعديل واجهة.
- [ ] تسليم قائمة فحص التحقق البصري الحي (24 حالة، عربي/إنجليزي، 390px/1440px).
- [ ] البوابة كاملة + إغلاق المبادرة في `ARCH-PHASES.md`.
