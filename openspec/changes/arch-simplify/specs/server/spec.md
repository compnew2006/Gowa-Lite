# server — دلتا المواصفة

المرحلة 3. الأساس: `server/routes/` ‏19 ملفاً / 5,720 سطراً؛ `server/services/`
‏14 ملفاً / 5,246 سطراً؛ كاش المجموعات في الخدمة أصلاً [مؤكد].

## MODIFIED

### Requirement: تقسيم خدمة دورة حياة المحادثات

- SHALL يُقسَّم `server/services/chat-lifecycle.ts` ‏(1193 سطراً — أكبر ملف
  خدمات) إلى وحدات نطاقية (تعيين/إغلاق/تقييم/إعادة فتح) خلف نفس التوقيعات
  المصدَّرة، مع نقل أي SQL متبقٍّ إلى `server/db/*` (انظر مواصفة database).
- SHALL تُحفَظ سياسة الرجوع الآمن عند انقطاع الحساب في الأرشفة/التثبيت في
  دالة مساعدة واحدة بدل تكرار الكتل.

#### Scenario: سلوك الإغلاق والتقييم ثابت

- Given قُسِّمت الخدمة
- When تُشغَّل `tests/chat-close-rating.test.ts` و`tests/phase5-lifecycle.test.ts`
  و`tests/closed-chat-reopen.test.ts`
- Then تنجح كلها دون تعديل توقعاتها

### Requirement: تقسيم خدمة المحادثات الموحدة

- SHALL يُقسَّم `server/services/unified-chats-service.ts` ‏(920 سطراً) بفصل
  بناء القائمة والبحث عن الإثراء بالحسابات وحساب غير المقروء، خلف نفس التوقيعات.
- SHALL تبقى `server/services/chat-sync.ts` ‏(529 سطراً) واجهة المزامنة الوحيدة
  مع البوابة.

### Requirement: توحيد حارس سياق الحساب/الحظر

- SHALL يُستخرج الفحص المكرر (الحساب المسموح + حالة الاتصال + الحظر) من
  المسارات إلى حارس واحد مبني على `server/middleware/auth.ts` ‏(218 سطراً)
  و`server/services/gowa-guards.ts` ‏(53 سطراً)، ويُحقن في موجهات
  `inbox-*` الستة؛ لا مسار يفحص الصلاحية بمنطق محلي بعدها.
- SHALL تبقى أسرار البوابة والتشفير والتحقق من توقيع الويب هوك على النص الخام
  في الخادم حصراً (لا نقل لمنطق ثقة إلى العميل).

### Requirement: ترحيل تجميع المسارات المتبقي إلى الخدمات

- SHALL تُرحَّل خرائط التجميع المحلية في المسارات
  (مثل `server/routes/inbox-chats.ts:62,82,103` ‏`Map` لبناء القائمة) إلى
  خدمات متخصصة بحدود سعة ومهلة واضحة، على غرار ما تم أصلاً في
  `server/services/group-directory.ts` (`groupMetaCache` مع TTL).
- SHALL تُختصَر `server/routes/inbox-messages.ts` ‏(764 سطراً) و`server/routes/groups.ts`
  ‏(747 سطراً) إلى موجهات رفيعة (تحقق + استدعاء خدمة + رد) دون تغيير أي رد HTTP.

#### Scenario: المسارات رفيعة

- Given رُحِّل التجميع
- When يُقاس كل ملف في `server/routes/inbox-*.ts`
- Then لا ملف يتجاوز ~400 سطر، وكل اختبارات `tests/groups-*.test.ts`
  و`tests/multipart-upload.test.ts` و`tests/media-*.test.ts` ناجحة
