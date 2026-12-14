// Landing copy + pure display helpers (landing PR4). Copy lives
// here, keyed by language, instead of the app i18n catalogues: the
// landing page is public marketing surface, and keeping it in one
// typed record makes AR/EN parity a compile-time guarantee.
import type {PublicPlan, PublicTrial} from '../../api/contracts/public.ts';
import {PRODUCT} from '../../lib/product.ts';

export type LandingLang = 'ar' | 'en';

export interface LandingCopy {
  product: string;
  tagline: string;
  login: string;
  startTrial: string;
  seePricing: string;
  heroTitle: string;
  heroSub: string;
  heroNote: string;
  painTitle: string;
  pains: string[];
  solutionTitle: string;
  solutionSub: string;
  features: {title: string; body: string}[];
  howTitle: string;
  steps: {title: string; body: string}[];
  pricingTitle: string;
  pricingSub: string;
  pricingEmpty: string;
  pricingLoading: string;
  pricingError: string;
  trialLoadError: string;
  trialLoading: string;
  retry: string;
  contactUs: string;
  perMonth: string;
  perYear: string;
  oneTime: string;
  unlimited: string;
  devices: (n: string) => string;
  users: (n: string) => string;
  storage: (n: string) => string;
  disk: (n: string) => string;
  planDuration: (n: number) => string;
  planCta: string;
  signupTitle: string;
  signupSub: string;
  trialDays: (n: number) => string;
  trialDisabled: string;
  tenantName: string;
  tenantNamePlaceholder: string;
  username: string;
  usernameHint: string;
  password: string;
  passwordHint: string;
  passwordTooShort: string;
  submit: string;
  submitting: string;
  haveAccount: string;
  footer: string;
  mock: {
    tabs: string[];
    chats: {name: string; snippet: string; time: string; unread?: number; state: string; stateKind: 'mine' | 'waiting' | 'open' | 'closed'}[];
    headerName: string;
    headerSub: string;
    assignedTo: string;
    bubbles: {from: 'in' | 'out' | 'note'; text: string; time?: string}[];
    composer: string;
    search: string;
  };
  errors: Record<string, string>;
}

export const landingCopy: Record<LandingLang, LandingCopy> = {
  ar: {
    product: PRODUCT.nameAr,
    tagline: PRODUCT.taglineAr,
    login: 'تسجيل الدخول',
    startTrial: 'ابدأ التجربة المجانية',
    seePricing: 'شوف الأسعار',
    heroTitle: 'رقم واتساب واحد. فريقك كله بيرد — من غير لخبطة.',
    heroSub:
      `${PRODUCT.nameAr} بيحوّل رقم الواتساب بتاع شركتك لصندوق وارد واحد للفريق: المحادثات بتستنى في طابور واضح، والزملاء يستلموها أو المدير يعيّنها، وكل محادثة متابَعة لحد ما تتقفل. النظام بيساعد فريقك يرد وينظّم الشغل — بالعربي أو بالإنجليزي.`,
    heroNote: 'عميلك مش محتاج تطبيق جديد ولا رقم جديد — بيكلم نفس الرقم اللي يعرفه.',
    painTitle: 'المشكلة: رقم واحد، وموبايل كل واحد، ومسؤولية ولا واحد',
    pains: [
      'الرقم عايش على موبايل شخص واحد — أو على موبايلات الكل الشخصية — فالشاتات بتمشي مع اللي ماسك الموبايل.',
      'محادثات بتضيع: رسالة توصل ومحدش ياخدها، والعميل يستنى… وبعدين يشتري من غيرك.',
      'اتنين يردوا على نفس العميل بردين مختلفين، عشان محدش شايف مين بيعالج الشات أصلاً.',
      'مفيش تعيين ولا رؤية: مين رد؟ مين المفروض يرد؟ المحادثة دي خلصت ولا لسه مفتوحة؟',
      'مفيش سجل ولا تقييم — لا ملاحظات على العميل، ولا معرفة المحادثة مشيت إزاي.',
    ],
    solutionTitle: 'الحل: صندوق وارد واحد للفريق على واتساب',
    solutionSub:
      'كل محادثة بتوصل مكان واحد وتفضل باينة في الطابور لحد ما حد يستلمها أو تتعيّن لزميل، ومتابَعة — منتظرة، شغالة، أو مقفولة. المدير شايف الطابور كله، وكل وكيل شايف شغله. النظام بيساعد الفريق يرد، من غير ما يضمن الرد أو توقيته.',
    features: [
      {title: 'صندوق واحد لكل الأرقام', body: 'كل حسابات الواتساب المرتبطة في صندوق واحد مع فلتر لكل حساب وتحديث مباشر، والرد بيطلع دايمًا من الرقم الصح.'},
      {title: 'تعيين ومتابعة', body: 'تبويبات: منتظرة / بتاعتي / مفتوحة / مقفولة. استلم، عيّن، اقفل، افتح تاني — كل شات ليه صاحب أو باين إنه مستني صاحب. والرد على محادثة منتظرة ممكن يستلمها تلقائيًا للي رد، بس لو عنده صلاحية التعيين وقيود حساباته (لو موجودة) بتغطي الحساب ده.'},
      {title: 'رد أسرع بكتابة أقل', body: 'ردود جاهزة للأسئلة اليومية بضغطة، ورسائل مجدولة بمتابعة ملكية لكل فريق.'},
      {title: 'ساعات عمل ورد غياب', body: 'نوافذ ساعات عمل لكل رقم، ورد غياب مؤجل بره المواعيد — ولو رد الغياب مفعّل، اللي يكتب بره المواعيد يوصله الرد المؤجل.'},
      {title: 'ملاحظات وسجل وتقييم', body: 'ملاحظات داخلية بسجل تعديل، وطلب تقييم ١–٥ على واتساب بعد قفل المحادثة بيتسجل تلقائيًا.'},
      {title: 'أدوار وصلاحيات وخصوصية', body: 'مسؤول، مدير، وكيل، وأدوار مخصصة بمصفوفة صلاحيات وتقييد بحسابات معينة — والوكيل مش بيشوف حتى مقتطفات الشاتات اللي مش معيّنة ليه.'},
    ],
    howTitle: 'بيشتغل إزاي؟',
    steps: [
      {title: 'اربط رقمك', body: 'امسح رمز QR مرة واحدة بحساب الواتساب اللي عملائك بيكلموه. أرقام أو فروع تانية بتتضاف بنفس الطريقة وكلها بتوصل نفس الصندوق.'},
      {title: 'استلم وعيّن الشاتات', body: 'المحادثات الجديدة بتستنى في طابور الانتظار. الزملاء يستلموا، أو المدير يعيّن. الكل شايف مين ماسك إيه.'},
      {title: 'رد وتابع واقفل', body: 'رد من الصندوق، سيب ملاحظات داخلية، اقفل الشات لما يتحل، واطلب من العميل يقيّم المحادثة.'},
    ],
    pricingTitle: 'الأسعار',
    pricingSub: 'خطط واضحة بحدود واضحة. ابدأ بالتجربة، واختار الخطة اللي تناسب فريقك.',
    pricingEmpty: 'الخطط هتظهر هنا قريبًا. ابدأ التجربة المجانية دلوقتي.',
    pricingLoading: 'جاري تحميل الخطط…',
    pricingError: 'تعذر تحميل الخطط دلوقتي. دي مشكلة اتصال أو خادم — الخطط موجودة، جرّب تاني.',
    trialLoadError: 'تعذر تحميل شروط التجربة المجانية دلوقتي، فالتسجيل متوقف مؤقتًا لحد ما تتحمل. جرّب تاني.',
    trialLoading: 'جاري تحميل شروط التجربة…',
    retry: 'إعادة المحاولة',
    contactUs: 'تواصل معنا',
    perMonth: '/ شهر',
    perYear: '/ سنة',
    oneTime: 'مرة واحدة',
    unlimited: 'بدون حد',
    devices: (n) => `أرقام واتساب: ${n}`,
    users: (n) => `مستخدمين: ${n}`,
    storage: (n) => `مساحة وسائط: ${n}`,
    disk: (n) => `مساحة قرص: ${n}`,
    planDuration: (n) => `مدة الخطة: ${n} يوم`,
    planCta: 'ابدأ بالتجربة',
    signupTitle: 'ابدأ تجربتك المجانية',
    signupSub: 'اعمل حساب شركتك في دقيقة، وادخل على الصندوق على طول.',
    trialDays: (n) => `تجربة مجانية ${n} يوم`,
    trialDisabled: 'التسجيل التجريبي متوقف حاليًا. لو عندك حساب، سجّل دخولك من فوق.',
    tenantName: 'اسم الشركة',
    tenantNamePlaceholder: 'مثال: مكتبة الأركان',
    username: 'اسم الدخول',
    usernameHint: '٣–٣٢ حرف: حروف إنجليزية وأرقام و . _ -',
    password: 'كلمة المرور',
    passwordHint: '٨ أحرف على الأقل',
    passwordTooShort: 'كلمة المرور قصيرة: لازم ٨ أحرف على الأقل.',
    submit: 'إنشاء الحساب والدخول',
    submitting: 'جاري إنشاء الحساب…',
    haveAccount: 'عندك حساب بالفعل؟',
    footer: `${PRODUCT.nameAr} — صندوق واتساب واحد لفريقك. عميلك بيكلم نفس الرقم، وفريقك بيرد من مكان واحد.`,
    mock: {
      tabs: ['منتظرة', 'بتاعتي', 'مفتوحة', 'مقفولة'],
      search: 'ابحث في المحادثات',
      chats: [
        {name: 'أم سارة', snippet: 'تمام، هستلم الطلب بكرة إن شاء الله', time: '١٠:٢٤', unread: 2, state: 'معيّنة ليك', stateKind: 'mine'},
        {name: 'محل النور', snippet: 'عايز أعرف سعر الجملة للكرتونة', time: '١٠:٠٥', unread: 1, state: 'منتظرة تعيين', stateKind: 'waiting'},
        {name: 'خالد منصور', snippet: 'وصلني التأكيد، شكرًا ليكم', time: '٩:٤١', state: 'مع علا', stateKind: 'open'},
        {name: 'عيادة الشفاء', snippet: 'تم تأكيد الموعد يوم الخميس', time: 'أمس', state: 'مقفولة · ★٥', stateKind: 'closed'},
      ],
      headerName: 'أم سارة',
      headerSub: 'متصلة الآن · رقم الفرع الرئيسي',
      assignedTo: 'معيّنة ليك',
      bubbles: [
        {from: 'in', text: 'السلام عليكم، الطلب اللي عملته امبارح هيوصل امتى؟', time: '١٠:٢٠'},
        {from: 'note', text: 'ملاحظة داخلية: العميلة VIP — الأولوية للشحن النهاردة.'},
        {from: 'out', text: 'وعليكم السلام 🌿 طلبك طلع مع المندوب وهيوصلك النهاردة قبل ٦.', time: '١٠:٢٢'},
        {from: 'in', text: 'تمام، هستلم الطلب بكرة إن شاء الله', time: '١٠:٢٤'},
      ],
      composer: 'اكتب ردك…',
    },
    errors: {
      TRIAL_DISABLED: 'التسجيل التجريبي متوقف حاليًا. جرّب بعدين أو تواصل معنا.',
      USERNAME_TAKEN: 'اسم الدخول ده مستخدم بالفعل. اختار اسم تاني.',
      RATE_LIMITED: 'محاولات كتير في وقت قصير. استنى شوية وجرّب تاني.',
      VALIDATION_ERROR: 'راجع البيانات: اسم الشركة مطلوب، واسم الدخول ٣–٣٢ حرف إنجليزي/أرقام، وكلمة المرور ٨ أحرف على الأقل.',
      NETWORK_ERROR: 'تعذر الاتصال بالخادم. اتأكد من النت وجرّب تاني.',
      UNKNOWN: 'حصلت مشكلة أثناء إنشاء الحساب. جرّب تاني.',
    },
  },
  en: {
    product: PRODUCT.nameEn,
    tagline: PRODUCT.taglineEn,
    login: 'Sign in',
    startTrial: 'Start free trial',
    seePricing: 'See pricing',
    heroTitle: 'One WhatsApp number. Your whole team answering — without the chaos.',
    heroSub:
      `${PRODUCT.nameEn} turns your company WhatsApp number into one shared team inbox: chats wait in a clear pending queue, teammates claim them or a manager assigns them, and each chat stays tracked until it is closed. The system helps your team reply and stay organized — in Arabic or English.`,
    heroNote: 'Your customers need no new app and no new number — they keep messaging the number they already know.',
    painTitle: "The problem: one number, everybody's phone, nobody's responsibility",
    pains: [
      "The number lives on one person's phone — or on everyone's personal phones — so chats walk out the door with whoever holds it.",
      'Chats get lost: a message arrives, nobody picks it up, and the customer waits… then buys from someone else.',
      'Two people reply to the same customer with two different answers, because nobody can see who is already handling the chat.',
      'No assignment and no visibility: who answered? Who is supposed to answer? Is this conversation done or still open?',
      'No history and no ratings — no notes on the customer, no record of how the conversation went.',
    ],
    solutionTitle: 'The solution: one team inbox for WhatsApp',
    solutionSub:
      'Every incoming chat lands in one place and stays visible in the queue until someone claims it or it is assigned to a teammate, tracked — pending, in progress, or closed. Managers see the whole queue; agents see their work. The system helps the team reply; it does not guarantee a reply or its timing.',
    features: [
      {title: 'One inbox for every number', body: 'All linked WhatsApp accounts in a single inbox with a per-account filter and live updates — replies always leave from the right number.'},
      {title: 'Assignment & lifecycle', body: 'Pending / Mine / Open / Closed tabs. Claim, assign, close, reopen — a chat always has an owner, or is visibly waiting for one. Replying to a pending chat can auto-claim it for the sender, only when they have the assign permission and any per-user account restriction covers that account.'},
      {title: 'Answer faster, type less', body: 'Canned responses for everyday questions in one click, and scheduled messages with ownership tracked per team.'},
      {title: 'Business hours & away replies', body: 'Working-hour windows per number, with a delayed away reply outside them — and when the away reply is enabled, after-hours writers get that delayed reply.'},
      {title: 'Notes, history & ratings', body: 'Internal notes with edit history, and a post-close 1–5 rating request on WhatsApp recorded automatically.'},
      {title: 'Roles, permissions & privacy', body: 'Admin, manager, and agent roles plus custom roles with a permission matrix and per-account restriction — agents do not even see snippets of chats not assigned to them.'},
    ],
    howTitle: 'How it works',
    steps: [
      {title: 'Link your number', body: 'Scan a QR code once with the WhatsApp account your customers already message. Add more numbers or branches the same way; they all land in the same inbox.'},
      {title: 'Claim and assign chats', body: 'New conversations wait in a pending queue. Teammates claim chats, or a manager assigns them. Everyone can see who owns what.'},
      {title: 'Answer, track, close', body: 'Reply from the inbox, leave internal notes, close the chat when it is resolved, and optionally ask the customer to rate it.'},
    ],
    pricingTitle: 'Pricing',
    pricingSub: 'Clear plans with clear limits. Start with the trial, then pick the plan that fits your team.',
    pricingEmpty: 'Plans will appear here soon. Start the free trial now.',
    pricingLoading: 'Loading plans…',
    pricingError: 'Plans could not be loaded right now. This is a connection or server problem — the plans exist, please try again.',
    trialLoadError: 'Trial terms could not be loaded right now, so signup is paused until they load. Please try again.',
    trialLoading: 'Loading trial terms…',
    retry: 'Try again',
    contactUs: 'Contact us',
    perMonth: '/ month',
    perYear: '/ year',
    oneTime: 'one-time',
    unlimited: 'Unlimited',
    devices: (n) => `WhatsApp numbers: ${n}`,
    users: (n) => `Users: ${n}`,
    storage: (n) => `Media storage: ${n}`,
    disk: (n) => `Disk space: ${n}`,
    planDuration: (n) => `Plan duration: ${n} days`,
    planCta: 'Start with the trial',
    signupTitle: 'Start your free trial',
    signupSub: 'Create your company account in a minute and land straight in the inbox.',
    trialDays: (n) => `${n}-day free trial`,
    trialDisabled: 'Trial signup is currently paused. If you already have an account, sign in above.',
    tenantName: 'Company name',
    tenantNamePlaceholder: 'e.g. Al-Arkan Library',
    username: 'Username',
    usernameHint: '3–32 characters: letters, digits, . _ -',
    password: 'Password',
    passwordHint: 'At least 8 characters',
    passwordTooShort: 'Password is too short: at least 8 characters.',
    submit: 'Create account & enter',
    submitting: 'Creating your account…',
    haveAccount: 'Already have an account?',
    footer: `${PRODUCT.nameEn} — one WhatsApp team inbox. Your customers message the same number; your team answers from one place.`,
    mock: {
      tabs: ['Pending', 'Mine', 'Open', 'Closed'],
      search: 'Search chats',
      chats: [
        {name: 'Sara M.', snippet: 'Perfect, I will receive the order tomorrow', time: '10:24', unread: 2, state: 'Assigned to you', stateKind: 'mine'},
        {name: 'Al-Noor Store', snippet: 'What is the wholesale price per carton?', time: '10:05', unread: 1, state: 'Waiting for assignment', stateKind: 'waiting'},
        {name: 'Khaled Mansour', snippet: 'Got the confirmation, thank you', time: '9:41', state: 'With Ola', stateKind: 'open'},
        {name: 'Al-Shifa Clinic', snippet: 'Appointment confirmed for Thursday', time: 'Yesterday', state: 'Closed · ★5', stateKind: 'closed'},
      ],
      headerName: 'Sara M.',
      headerSub: 'Online now · Main branch number',
      assignedTo: 'Assigned to you',
      bubbles: [
        {from: 'in', text: 'Hello, when will the order I placed yesterday arrive?', time: '10:20'},
        {from: 'note', text: 'Internal note: VIP customer — prioritize shipping today.'},
        {from: 'out', text: 'Hello 🌿 Your order is out with the courier and arrives today before 6.', time: '10:22'},
        {from: 'in', text: 'Perfect, I will receive the order tomorrow', time: '10:24'},
      ],
      composer: 'Type your reply…',
    },
    errors: {
      TRIAL_DISABLED: 'Trial signup is currently paused. Please try later or contact us.',
      USERNAME_TAKEN: 'That username is already taken. Pick another one.',
      RATE_LIMITED: 'Too many attempts in a short time. Wait a bit and try again.',
      VALIDATION_ERROR: 'Check your details: company name is required, username is 3–32 letters/digits, password at least 8 characters.',
      NETWORK_ERROR: 'Could not reach the server. Check your connection and try again.',
      UNKNOWN: 'Something went wrong creating your account. Please try again.',
    },
  },
};

/** Display-field fallback (spec D-L3): whichever language is filled. */
export function pickLocalized(ar: string, en: string, lang: LandingLang): string {
  const primary = (lang === 'ar' ? ar : en).trim();
  const fallback = (lang === 'ar' ? en : ar).trim();
  return primary || fallback;
}

export function planFeatureLines(plan: PublicPlan, lang: LandingLang): string[] {
  return pickLocalized(plan.features_ar, plan.features_en, lang)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function formatBytesShort(bytes: number, lang: LandingLang): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0';
  const units = lang === 'ar' ? ['ب', 'ك.ب', 'م.ب', 'ج.ب', 'ت.ب'] : ['B', 'KB', 'MB', 'GB', 'TB'];
  const power = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** power;
  return `${value % 1 === 0 ? value : value.toFixed(1)} ${units[power]}`;
}

/** Limit label: 0 = unlimited (plan convention). */
export function limitLabel(value: number, lang: LandingLang): string {
  return value > 0 ? String(value) : landingCopy[lang].unlimited;
}

export function storageLabel(bytes: number, lang: LandingLang): string {
  return bytes > 0 ? formatBytesShort(bytes, lang) : landingCopy[lang].unlimited;
}

/** Price line from minor units; no price set → contact-us label. */
export function planPriceLabel(plan: PublicPlan, lang: LandingLang): string {
  const copy = landingCopy[lang];
  if (!plan.price_amount || plan.price_amount <= 0) return copy.contactUs;
  const amount = plan.price_amount / 100;
  const amountText = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  const currency = plan.price_currency.trim();
  const period =
    plan.price_period === 'month' ? copy.perMonth
    : plan.price_period === 'year' ? copy.perYear
    : plan.price_period === 'once' ? copy.oneTime
    : '';
  return [amountText, currency, period].filter(Boolean).join(' ');
}

export function trialLimitLines(trial: PublicTrial, lang: LandingLang): string[] {
  const copy = landingCopy[lang];
  return [
    copy.devices(limitLabel(trial.max_devices, lang)),
    copy.users(limitLabel(trial.max_users, lang)),
    copy.storage(storageLabel(trial.storage_quota_bytes, lang)),
    copy.disk(storageLabel(trial.disk_quota_bytes, lang)),
  ];
}

export function planLimitLines(plan: PublicPlan, lang: LandingLang): string[] {
  const copy = landingCopy[lang];
  return [
    copy.devices(limitLabel(plan.max_devices, lang)),
    copy.users(limitLabel(plan.max_users, lang)),
    copy.storage(storageLabel(plan.storage_quota_bytes, lang)),
    copy.disk(storageLabel(plan.disk_quota_bytes, lang)),
    // Duration 0 = not set on the plan; only claim a duration that exists.
    ...(plan.duration_days > 0 ? [copy.planDuration(plan.duration_days)] : []),
  ];
}

/** Map a signup API error code to localized copy (spec D-L5 codes). */
export function signupErrorMessage(code: string, lang: LandingLang): string {
  const errors = landingCopy[lang].errors;
  return errors[code] ?? errors.UNKNOWN;
}
