# chat-ui — دلتا المواصفة

المرحلة 5. الأساس: `src/features/chat/use-inbox-controller.ts` ‏229 سطراً
موجود ومستخدم مرتين في `src/pages/chats.tsx:82,217` [مؤكد]؛ `src/pages/chats.tsx`
‏502 سطراً؛ لا ملف `split-workspace.tsx` منفصل — الوضع المقسّم داخل `chats.tsx`.

## MODIFIED

### Requirement: تقسيم قائمة المحادثات

- SHALL يُقسَّم `src/features/chat/chat-list.tsx` ‏(1309 سطراً — أكبر ملف
  واجهة) إلى: صف المحادثة + شريط الأدوات/التبويبات + شريط الإجراءات الجماعية +
  منطق التصفية (الموجود أصلاً في الخطاف الموحد)، خلف نفس الخصائص (props)
  والبنية الظاهرية (DOM) — صفر تغيير بصري (impeccable: Operate).
- SHALL يبقى `useInboxController` مصدر الحقيقة الوحيد للتصفية وتحديد
  المحادثة النشطة وترقيع غير المقروء والعمليات الجماعية للعرضين.

#### Scenario: العرضان متطابقان في السلوك

- Given قُسِّمت القائمة
- When تُشغَّل `tests/chat-row-menu.test.ts` و`tests/inbox-query-state.test.ts`
  و`tests/unified-chat-search.test.ts` و`tests/empty-conversation.test.ts`
- Then تنجح كلها؛ ويبقى فتح محادثة بلا رسائل يطلق الجلب التلقائي مع مؤشر
  التحميل ثم الحالة المناسبة

### Requirement: تبسيط عارض الرسائل

- SHALL يُقسَّم `src/features/chat/message-view.tsx` ‏(1075 سطراً) بفصل ما هو
  مفصول أصلاً جزئياً: خطاف جلب السجل والتمرير
  (`use-message-history.ts` ‏227 سطراً، `use-message-timeline-scroll.ts` ‏254 سطراً)
  وخطاف إجراءات الرسائل (`use-message-...` / `message-reactions.ts` ‏197 سطراً)
  والحوارات المنفصلة (`revoke-message-dialog.tsx` ‏244 سطراً وغيرها) — يُنقَل
  ما تبقى من منطق مضمّن في العارض إلى هذه الوحدات دون تغيير السلوك.
- SHALL تُحفَظ قواعد: التحديث التفاؤلي + استبدال الفقاعة بالرسالة الحقيقية
  عند وصولها (تعليق `message-view.tsx:272`) + منع نتائج «تحميل المزيد»
  القديمة من الكتابة بعد تبديل الفلتر.

#### Scenario: لا تراجع في التفاعلات

- Given قُسِّم العارض
- When تُشغَّل `tests/message-reactions.test.ts` و`tests/timeline-scroll-stability.test.ts`
  و`tests/live-query-sync.test.ts` و`tests/ws-batching.test.ts`
- Then تنجح كلها دون تعديل توقعاتها

## REMOVED

### Requirement: لا حذف لمنطق العرضين المكرر — لأنه غير موجود

- SHALL لا يُحذف أي منطق بدعوى «إزالة التكرار بين العرض الكامل والمقسّم» قبل
  إثبات التكرار بالقراءة؛ الخطاف الموحد قائم والوضع المقسّم يستدعيه مباشرةً.
  أي تكرار يُكتشف يُسجَّل أولاً في `ARCH-PHASES.md` ثم يُوحَّد.
