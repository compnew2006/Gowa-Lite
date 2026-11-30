import {z, type ZodType} from 'zod';
import {windowsOverlap} from '../../shared/business-hours.ts';
import {GowaError} from '../errors.ts';

export function parseSchema<T>(
  schema: ZodType<T>,
  input: unknown,
  fallbackMessage = 'بيانات الطلب غير صالحة',
): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    throw new GowaError(400, 'VALIDATION_ERROR', firstIssue?.message || fallbackMessage);
  }
  return result.data;
}

export function parsePositiveIntId(raw: string, label = 'المعرّف'): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new GowaError(400, 'VALIDATION_ERROR', `${label} غير صالح`);
  }
  return parsed;
}

export const usernameSchema = z
  .string({error: 'اسم الدخول يجب أن يكون بين 3 و 32 حرفًا إنجليزيًا أو رقمًا'})
  .trim()
  .regex(/^[a-zA-Z0-9._-]{3,32}$/, {
    message: 'اسم الدخول يجب أن يكون بين 3 و 32 حرفًا إنجليزيًا أو رقمًا',
  });

export const setupAuthSchema = z.object({
  display_name: z
    .string({error: 'يرجى إدخال اسم المسؤول الكامل'})
    .trim()
    .min(2, {message: 'يرجى إدخال اسم المسؤول الكامل'}),
  username: usernameSchema,
  password: z
    .string({error: 'كلمة المرور يجب أن لا تقل عن 8 أحرف'})
    .min(8, {message: 'كلمة المرور يجب أن لا تقل عن 8 أحرف'}),
  gowa_url: z.string().trim().optional().default(''),
  gowa_name: z.string().trim().optional().default(''),
  gowa_username: z.string().trim().optional().default(''),
  gowa_password: z.string().optional().default(''),
});

export const loginAuthSchema = z.object({
  username: z
    .string({error: 'يرجى إدخال اسم الدخول وكلمة المرور'})
    .trim()
    .min(1, {message: 'يرجى إدخال اسم الدخول وكلمة المرور'}),
  password: z
    .string({error: 'يرجى إدخال اسم الدخول وكلمة المرور'})
    .min(1, {message: 'يرجى إدخال اسم الدخول وكلمة المرور'}),
});

export const updatePreferencesSchema = z
  .object({
    theme: z
      .enum(['light', 'dark', 'system'], {message: 'قيمة السمة غير صالحة'})
      .optional(),
    language: z.enum(['ar', 'en'], {message: 'قيمة اللغة غير صالحة'}).optional(),
  })
  .refine((data) => data.theme !== undefined || data.language !== undefined, {
    message: 'يرجى تحديد تفضيل للتحديث',
  });

export const updateGowaSettingsSchema = z.object({
  gowa_url: z.string().trim().optional().default(''),
  gowa_username: z.string().trim().optional().default(''),
  gowa_password: z.string().optional(),
  clear_password: z.boolean().optional(),
});

export const testGowaSettingsSchema = z.object({
  gowa_url: z.string().trim().optional(),
  gowa_username: z.string().trim().optional(),
  gowa_password: z.string().optional(),
});

// Phase 2 (multi-gateway) — gateway registry API (/api/settings/gateways).
export const createGatewayConnectionSchema = z.object({
  name: z
    .string({error: 'اسم الاتصال مطلوب'})
    .trim()
    .min(1, {message: 'اسم الاتصال مطلوب'})
    .max(100, {message: 'اسم الاتصال يجب ألا يتجاوز 100 حرف'}),
  url: z
    .string({error: 'عنوان خادم gowa مطلوب'})
    .trim()
    .min(1, {message: 'عنوان خادم gowa مطلوب'}),
  username: z.string().trim().optional().default(''),
  password: z.string().optional().default(''),
  webhook_secret: z.string().optional().default(''),
  enabled: z.boolean().optional().default(true),
});

export const updateGatewayConnectionSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, {message: 'اسم الاتصال مطلوب'})
      .max(100, {message: 'اسم الاتصال يجب ألا يتجاوز 100 حرف'})
      .optional(),
    url: z.string().trim().min(1, {message: 'عنوان خادم gowa مطلوب'}).optional(),
    username: z.string().trim().optional(),
    // undefined = keep the saved password; '' = clear it.
    password: z.string().optional(),
    // undefined = keep the saved webhook secret; '' = clear it.
    webhook_secret: z.string().optional(),
    enabled: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.url !== undefined ||
      data.username !== undefined ||
      data.password !== undefined ||
      data.webhook_secret !== undefined ||
      data.enabled !== undefined,
    {message: 'لا توجد تعديلات لحفظها'},
  );

// Candidate values for an interactive probe. `url` is optional here
// because /:id/test falls back to the saved URL; the no-id test route
// rejects an empty URL with INVALID_GOWA_URL before any network call.
export const testGatewayConnectionSchema = z.object({
  url: z.string().trim().optional(),
  username: z.string().trim().optional(),
  password: z.string().optional(),
});

export const createUserSchema = z.object({
  username: usernameSchema,
  display_name: z
    .string({error: 'الاسم الكامل مطلوب'})
    .trim()
    .min(2, {message: 'الاسم الكامل مطلوب'}),
  password: z
    .string({error: 'كلمة المرور يجب أن لا تقل عن 8 أحرف'})
    .min(8, {message: 'كلمة المرور يجب أن لا تقل عن 8 أحرف'}),
  role: z.enum(['admin', 'agent']).optional(),
  role_id: z.unknown().optional(),
  allowed_device_ids: z.unknown().optional(),
});

export const updateUserSchema = z.object({
  display_name: z.unknown().optional(),
  role: z.unknown().optional(),
  role_id: z.unknown().optional(),
  allowed_device_ids: z.unknown().optional(),
  is_active: z.boolean().optional(),
  password: z.string().optional(),
});

export const createRoleBodySchema = z.object({
  name: z
    .string({error: 'اسم الدور يجب أن يكون بين 2 و 60 حرفًا'})
    .trim()
    .min(2, {message: 'اسم الدور يجب أن يكون بين 2 و 60 حرفًا'})
    .max(60, {message: 'اسم الدور يجب أن يكون بين 2 و 60 حرفًا'}),
  description: z
    .string()
    .trim()
    .max(250, {message: 'وصف الدور يجب ألا يتجاوز 250 حرفًا'})
    .optional()
    .default(''),
  permissions: z.unknown(),
  is_default: z.boolean().optional(),
});

export const updateRoleBodySchema = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  permissions: z.unknown().optional(),
  is_default: z.boolean().optional(),
});

export const sendTextMessageSchema = z.object({
  message: z
    .string({error: 'نص الرسالة مطلوب'})
    .trim()
    .min(1, {message: 'نص الرسالة مطلوب'}),
  reply_message_id: z.string().trim().optional(),
});

export const reactionBodySchema = z.object({
  emoji: z.string().trim().max(32, {message: 'صيغة التفاعل غير صالحة'}).optional().default(''),
});

export const closeRatingSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    prompt_message: z
      .string()
      .max(1000, {message: 'نص رسالة التقييم طويل جدًا (الحد الأقصى 1000 حرف)'})
      .optional(),
  })
  .refine((data) => data.enabled !== undefined || data.prompt_message !== undefined, {
    message: 'يرجى تحديد إعداد واحد على الأقل للتحديث',
  });

export const callAutoRejectSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    reply_message: z
      .string()
      .max(1000, {message: 'نص رسالة الرد طويل جدًا (الحد الأقصى 1000 حرف)'})
      .optional(),
    reset_message: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.enabled !== undefined ||
      data.reply_message !== undefined ||
      data.reset_message === true,
    {
      message: 'يرجى تحديد إعداد واحد على الأقل للتحديث',
    },
  );

export const dailyResetSettingsSchema = z.object({
  enabled: z.boolean({error: 'حالة التفعيل مطلوبة'}),
  reset_hour: z
    .number({error: 'ساعة إعادة التعيين مطلوبة'})
    .int({message: 'ساعة إعادة التعيين يجب أن تكون رقمًا صحيحًا'})
    .min(0, {message: 'ساعة إعادة التعيين يجب أن تكون بين 0 و 23'})
    .max(23, {message: 'ساعة إعادة التعيين يجب أن تكون بين 0 و 23'}),
  timezone: z
    .string()
    .trim()
    .max(100, {message: 'اسم المنطقة الزمنية طويل جدًا'})
    .optional()
    .default('')
    .refine(
      (tz) => {
        if (!tz) return true;
        try {
          new Intl.DateTimeFormat('en-US', {timeZone: tz});
          return true;
        } catch {
          return false;
        }
      },
      {message: 'المنطقة الزمنية غير صالحة (استخدم صيغة IANA مثل Asia/Riyadh)'},
    ),
});

export const businessHourWindowSchema = z
  .object({
    days: z
      .array(
        z
          .number({error: 'أيام النافذة يجب أن تكون أرقامًا'})
          .int({message: 'أيام النافذة يجب أن تكون أرقامًا صحيحة بين 0 و 6'})
          .min(0, {message: 'أيام النافذة يجب أن تكون بين 0 (الأحد) و 6 (السبت)'})
          .max(6, {message: 'أيام النافذة يجب أن تكون بين 0 (الأحد) و 6 (السبت)'}),
        {
          error: 'أيام النافذة مطلوبة',
        },
      )
      .min(1, {message: 'اختر يومًا واحدًا على الأقل للنافذة'})
      .max(7, {message: 'أيام النافذة غير صالحة'})
      .refine((days) => new Set(days).size === days.length, {
        message: 'أيام النافذة مكررة',
      }),
    start_time: z
      .string({error: 'وقت البداية مطلوب'})
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, {message: 'صيغة وقت البداية غير صالحة (HH:MM)'}),
    end_time: z
      .string({error: 'وقت النهاية مطلوب'})
      .regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, {
        message: 'صيغة وقت النهاية غير صالحة (HH:MM، ويُسمح بـ 24:00)',
      }),
  })
  .refine((window) => window.start_time !== window.end_time, {
    message: 'وقت البداية يجب أن يختلف عن وقت النهاية',
  });

export const businessHoursUpdateSchema = z
  .object({
    enabled: z.boolean({error: 'حالة التفعيل مطلوبة'}),
    utc_offset_min: z
      .number({error: 'فرق التوقيت مطلوب'})
      .int({message: 'فرق التوقيت يجب أن يكون رقمًا صحيحًا بالدقائق'})
      .min(-720, {message: 'فرق التوقيت يجب أن يكون بين -720 و 840 دقيقة'})
      .max(840, {message: 'فرق التوقيت يجب أن يكون بين -720 و 840 دقيقة'}),
    away_messages: z
      .array(
        z
          .string({error: 'نص الرد مطلوب'})
          .trim()
          .min(1, {message: 'لا يمكن أن تكون صيغة الرد فارغة'})
          .max(1000, {message: 'نص الرد طويل جدًا (الحد الأقصى 1000 حرف)'}),
        {error: 'صيغ الرد مطلوبة'},
      )
      .min(1, {message: 'أضف صيغة واحدة على الأقل للرد'})
      .max(4, {message: 'الحد الأقصى 4 صيغ للرد'}),
    min_delay_min: z
      .number({error: 'حد التأخير الأدنى مطلوب'})
      .int({message: 'حد التأخير يجب أن يكون رقمًا صحيحًا بالدقائق'})
      .min(0, {message: 'حد التأخير يجب أن يكون بين 0 و 60 دقيقة'})
      .max(60, {message: 'حد التأخير يجب أن يكون بين 0 و 60 دقيقة'}),
    max_delay_min: z
      .number({error: 'حد التأخير الأقصى مطلوب'})
      .int({message: 'حد التأخير يجب أن يكون رقمًا صحيحًا بالدقائق'})
      .min(0, {message: 'حد التأخير يجب أن يكون بين 0 و 60 دقيقة'})
      .max(60, {message: 'حد التأخير يجب أن يكون بين 0 و 60 دقيقة'}),
    windows: z
      .array(businessHourWindowSchema, {error: 'قائمة النوافذ غير صالحة'})
      .max(14, {message: 'الحد الأقصى 14 نافذة'}),
  })
  .refine((data) => data.min_delay_min <= data.max_delay_min, {
    message: 'حد التأخير الأدنى يجب ألا يتجاوز الحد الأقصى',
    path: ['min_delay_min'],
  })
  .superRefine((data, ctx) => {
    for (let i = 0; i < data.windows.length; i++) {
      for (let j = i + 1; j < data.windows.length; j++) {
        if (windowsOverlap(data.windows[i], data.windows[j])) {
          ctx.addIssue({
            code: 'custom',
            message: `النافذتان ${i + 1} و ${j + 1} متعارضتان في نفس اليوم`,
            path: ['windows', j],
          });
        }
      }
    }
  });

export const cannedResponseCreateSchema = z.object({
  title: z
    .string({error: 'عنوان الرد مطلوب'})
    .trim()
    .min(1, {message: 'عنوان الرد مطلوب'})
    .max(100, {message: 'عنوان الرد يجب ألا يتجاوز 100 حرف'}),
  body: z
    .string({error: 'نص الرد مطلوب'})
    .trim()
    .min(1, {message: 'نص الرد مطلوب'})
    .max(4000, {message: 'نص الرد طويل جدًا (الحد الأقصى 4000 حرف)'}),
});

export const cannedResponseUpdateSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, {message: 'عنوان الرد مطلوب'})
      .max(100, {message: 'عنوان الرد يجب ألا يتجاوز 100 حرف'})
      .optional(),
    body: z
      .string()
      .trim()
      .min(1, {message: 'نص الرد مطلوب'})
      .max(4000, {message: 'نص الرد طويل جدًا (الحد الأقصى 4000 حرف)'})
      .optional(),
  })
  .refine((data) => data.title !== undefined || data.body !== undefined, {
    message: 'لا توجد تعديلات لحفظها',
  });

export const conversationNoteCreateSchema = z.object({
  content: z
    .string({error: 'نص الملاحظة مطلوب'})
    .trim()
    .min(1, {message: 'نص الملاحظة مطلوب'})
    .max(4000, {message: 'الملاحظة طويلة جدًا (الحد الأقصى 4000 حرف)'}),
  is_pinned: z.boolean().optional(),
});

export const conversationNotePatchSchema = z
  .object({
    content: z
      .string()
      .trim()
      .min(1, {message: 'نص الملاحظة مطلوب'})
      .max(4000, {message: 'الملاحظة طويلة جدًا (الحد الأقصى 4000 حرف)'})
      .optional(),
    is_pinned: z.boolean().optional(),
  })
  .refine((data) => data.content !== undefined || data.is_pinned !== undefined, {
    message: 'لا توجد تعديلات لحفظها',
  });

export const lifecycleActionBodySchema = z.object({
  cached_title: z.string().optional(),
  note: z.string().optional(),
  reason: z.string().optional(),
  assigned_user_id: z.unknown().optional(),
  assign_to_self: z.boolean().optional(),
});

export const chatArchiveBodySchema = z.object({
  archived: z.boolean({error: 'قيمة الأرشفة مطلوبة'}),
});

export const chatPinBodySchema = z.object({
  pinned: z.boolean({error: 'قيمة التثبيت مطلوبة'}),
});

export const chatMuteBodySchema = z.object({
  duration: z.enum(['8h', '1w', 'always', 'unmute'], {
    error: 'مدة كتم الإشعارات غير صالحة',
  }),
});

export const chatUnreadBodySchema = z.object({
  unread: z.boolean({error: 'قيمة حالة القراءة مطلوبة'}),
});

export const chatFavouriteBodySchema = z.object({
  favourite: z.boolean({error: 'قيمة المفضلة مطلوبة'}),
});

export const chatBlockBodySchema = z.object({
  blocked: z.boolean({error: 'قيمة الحظر مطلوبة'}),
});

export const chatListCreateSchema = z.object({
  name: z
    .string({error: 'اسم القائمة مطلوب'})
    .trim()
    .min(1, {message: 'اسم القائمة مطلوب'})
    .max(60, {message: 'اسم القائمة يجب ألا يتجاوز 60 حرفًا'}),
});

export const chatListsAssignSchema = z.object({
  list_ids: z
    .array(z.number().int().positive(), {error: 'قائمة المعرّفات غير صالحة'})
    .max(50, {message: 'الحد الأقصى 50 قائمة للمحادثة'}),
});

