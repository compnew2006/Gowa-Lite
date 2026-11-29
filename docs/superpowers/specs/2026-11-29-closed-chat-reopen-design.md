# Closed-chat reopen on already-cached customer message — spec

Base: `fb8cda4` (main). Branch: `fix/closed-chat-reopen-on-cached-message`.

## 1. لماذا (سطران فقط)

محادثة مغلقة بقيت `closed` بعد رسالة عميل جديدة (19:00:59 EET 29 نوف 2026): الرسالة دخلت Lite من fetch فتح المحادثة بدون أي تقييم lifecycle، والـ catchup تخطى إعادة الفتح لأن الرسالة كانت cached أصلًا. إعادة الفتح مربوطة باكتشاف cache-miss، لا بـ"رسالة عميل وصلت بعد القفل".

## 2. ماذا يجب أن يكون صحيحًا (معايير القبول)

1. عندما تكون المحادثة `closed` وأحدث رسالة عميل (غير from-me) أحدث من `closed_at` — حتى لو كانت الرسالة cached أصلًا — تتحول الحالة إلى `pending` ويُسجَّل حدث `reopened_by_customer`.
2. عندما تكون أحدث رسالة عميل أقدم من `closed_at`، تبقى المحادثة `closed` ولا يُسجَّل أي حدث.
3. عندما يفتح أي مستخدم محادثة مغلقة فيها رسالة عميل أحدث من القفل، تُعاد فتحها في نفس لحظة الفتح.
4. عندما يستقبل الـ webhook حدثًا ولا يطابق أي جهاز، يُسجَّل تحذير في اللوج مع بقاء الرد 204 كما هو.
5. لا يتغير سلوك أي حالة أخرى: محادثة مفتوحة/pending، رسالة from-me، رسالة تقييم إغلاق (1–5)، مجموعة/نشرة/بث حالة — كلها كما كانت.

## 3. خارج النطاق (ما لن نفعله)

- إصلاح تسليم الحدث الحي نفسه (`findEventDevice` / WS-bridge): سبب عدم وصول الحدث الحي مجهول حتى الآن؛ هذا الإصلاح يجعل إعادة الفتح قوية ضد غيابه، ولا يدّعي إصلاحه. التحذير الجديد في اللوج هو الدليل الذي سيحدد العطل لاحقًا.
- لا تغيير في `handleIncomingCustomerMessageLifecycle` نفسه (الحارس الداخلي `closed_at` يبقى كما هو)، ولا في سياسة الرد على المغلق، ولا في واجهة المستخدم.

## 4. كيف (فقرة قصيرة)

إعادة الفتح تُقيَّم في كل مسار تُعرض فيه الرسائل، لا فقط في مسار الحدث الحي: (أ) مساعد جديد في `chat-lifecycle.ts` يقرأ صف التعيين، فإن كان `closed` يجلب أحدث رسالة عميل cached وينادي `handleIncomingCustomerMessageLifecycle` (الدالة no-op ما لم تتحقق الشروط) — ويُستدعى من `runInitialUnreadCatchup` بعد `syncChatWatermarks` لكل محادثة في الصفحة الحالية؛ (ب) نفس التقييم في fetch فتح المحادثة (`inbox-messages.ts`) من الـ snapshot الموجود في الذاكرة؛ (ج) تحذير لوج في `gowa-webhook.ts` عند فشل مطابقة الجهاز. ملفات: `server/services/chat-lifecycle.ts`، `server/services/unified-chats-service.ts`، `server/routes/inbox-messages.ts`، `server/routes/gowa-webhook.ts`، واستعلام واحد جديد في `server/db/messages-repo.ts`، واستعلام المسح المحدود في `server/db/lifecycle-repo.ts` (متابعة مراجعة 2026-11-29: المسح يجد المحادثات المغلقة التي لا تصل إلى `pagedChats` أصلًا). لا يُمس: `server/services/chat-sync.ts`، `server/services/chat-close-rating.ts`، الجيتواي، قاعدة بيانات لايف.

متابعة مراجعة 2026-11-29: التقييم يلتقط ردود التقييم (1–5) أولًا عبر `captureChatCloseRating` قبل إعادة الفتح — في المسارين — ويستخدم `listCachedCustomerMessagesSince` بدل `MAX(timestamp_ms)`؛ وأُزيلت إعادة التصدير من `server/db.ts` (خارج قائمة الملفات أصلًا) والاستيراد مباشر من `server/db/messages-repo.ts`.

## 5. المهام (قائمة تحقق)

- [ ] مساعد إعادة الفتح من الـ cache + استدعاؤه في الـ catchup ← اختبار (أ) يفشل قبل وينجح بعد.
- [ ] التقييم في fetch فتح المحادثة + broadcast الحدث ← اختبار (ج) يفشل قبل وينجح بعد.
- [ ] تحذير لوج webhook عند فشل المطابقة مع بقاء 204 ← اختبار (د).
- [ ] اختبار عدم إعادة الفتح للرسالة الأقدم من القفل ← اختبار (ب).
- [ ] `npm run lint && npm run build && npm test` أخضر بلا فشل جديد.

## 6. تمّ عندما

الاختبارات الأربعة الجديدة تمر؛ السويت الكامل بلا فشل جديد عن خط الأساس (544/546، الفشلان المعروفان في `schedule-account-line`)؛ lint وbuild نظيفان؛ الـ entry chunk ضمن الميزانية؛ لا تغيير خارج النطاق أعلاه. لا نشر ولا دمج — الفرع فقط، واقتراح النشر يُعرض على المالك.

## 7. الدليل

- التقرير الحي 29 نوف 2026 19:29 EET: watermark بقي على رسالة 19:00:29 حتى 19:16:31؛ `chat_lifecycle_events` فيها `auto_claimed` + `closed` فقط، بلا `reopened_by_customer`.
- الكود: `chat-lifecycle.ts:772` (الدالة)، `:812` (حارس `closed_at`)؛ `unified-chats-service.ts:667` (`syncChatWatermarks` ثم catchup فقط عند `needs_catchup=1`)، `:719/:733` (reopen فقط عند `latestCustomerMs > 0` من رسائل أجدد من `prev_last_message_ms`)؛ `inbox-messages.ts:181` (fetch → `syncAndMergeChatMessages` بلا lifecycle)؛ `messages-repo.ts:591` (watermark يُرفع فقط عند cache-miss)؛ `gowa-webhook.ts` (204 حتى بلا جهاز).

## الحقيقة غير المريحة

[مؤكد] هذا الإصلاح لا يصلح تسليم الحدث الحي. إن كان الـ webhook/WS يُسقط الأحداث بصمت، فسلوكيات حية أخرى (شارات غير المقروء، تنبيهات الرسائل) متأثرة بالعطل نفسه. الإصلاح هنا يجعل إعادة الفتح مستقلة عن مسار الحدث؛ التحذير الجديد هو ما سيكشف حجم عطل التسليم.
