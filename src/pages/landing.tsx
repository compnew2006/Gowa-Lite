// Public landing page (landing PR4, spec D-L1/D-L2): unauthenticated
// route before login. AR RTL + EN LTR switcher, dark+light toggle
// (system preference default, choice remembered), HTML/CSS inbox
// mockup (no images), pricing from GET /api/public/plans, trial
// terms from GET /api/public/trial, signup POST /api/public/signup
// with auto-login into the app. Logged-in users never see this page:
// App routes them into the app instead.
import {useCallback, useEffect, useRef, useState, type FormEvent} from 'react';
import {
  ArrowDown,
  Check,
  Languages,
  Loader2,
  MessagesSquare,
  Moon,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import {Link, useNavigate} from 'react-router-dom';
import {getAuthStatus, getPublicPlans, getPublicTrial, submitSignup} from '@/api/client';
import type {PublicPlan, PublicTrial} from '@/api/types';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {InboxMockup} from '@/features/landing/inbox-mockup';
import {
  landingCopy,
  pickLocalized,
  planFeatureLines,
  planLimitLines,
  planPriceLabel,
  signupErrorMessage,
  trialLimitLines,
  type LandingLang,
} from '@/features/landing/landing-copy';
import {toApiError} from '@/lib/http';
import {loadEnglishTranslations} from '@/lib/i18n';
import {wsClient} from '@/lib/ws';
import {applyThemeToDom, landingRoute, useAuthStore} from '@/stores/auth';

const THEME_KEY = 'landing-theme';
const LANG_KEY = 'landing-lang';

function storedTheme(): 'dark' | 'light' {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // storage unavailable — fall through to system preference
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export default function LandingPage({focusSignup = false}: {focusSignup?: boolean}) {
  const navigate = useNavigate();
  const lang = useAuthStore((s) => s.language) as LandingLang;
  const setLanguageLocal = useAuthStore((s) => s.setLanguageLocal);
  const setThemeLocal = useAuthStore((s) => s.setThemeLocal);
  const setSession = useAuthStore((s) => s.setSession);
  const copy = landingCopy[lang];

  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    typeof window === 'undefined' ? 'dark' : storedTheme(),
  );
  const [plans, setPlans] = useState<PublicPlan[] | null>(null);
  const [trial, setTrial] = useState<PublicTrial | null>(null);
  // F-13: load failures are explicit, retryable states — a failed
  // plans fetch is not "no plans", and a failed trial fetch must
  // not leave a live signup form/CTA that can only fail on submit.
  const [plansError, setPlansError] = useState(false);
  const [trialError, setTrialError] = useState(false);
  const signupRef = useRef<HTMLElement | null>(null);
  const pricingRef = useRef<HTMLElement | null>(null);

  const [tenantName, setTenantName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Remembered language wins over the boot default on the public page.
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(LANG_KEY);
      if ((saved === 'ar' || saved === 'en') && saved !== useAuthStore.getState().language) {
        setLanguageLocal(saved);
        if (saved === 'en') void loadEnglishTranslations().catch(() => undefined);
      }
    } catch {
      // ignore
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    applyThemeToDom(theme);
    setThemeLocal(theme);
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme, setThemeLocal]);

  useEffect(() => {
    document.title = `${copy.product} — ${copy.tagline}`;
  }, [copy.product, copy.tagline]);

  const loadPlans = useCallback(() => {
    setPlansError(false);
    setPlans(null);
    void getPublicPlans()
      .then((list) => setPlans([...list].sort((a, b) => a.sort_order - b.sort_order)))
      .catch(() => setPlansError(true));
  }, []);

  const loadTrial = useCallback(() => {
    setTrialError(false);
    setTrial(null);
    void getPublicTrial()
      .then((terms) => setTrial(terms))
      .catch(() => setTrialError(true));
  }, []);

  useEffect(() => {
    loadPlans();
    loadTrial();
  }, [loadPlans, loadTrial]);

  useEffect(() => {
    if (focusSignup) {
      signupRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
    }
  }, [focusSignup]);

  const toggleLang = () => {
    const next: LandingLang = lang === 'ar' ? 'en' : 'ar';
    setLanguageLocal(next);
    if (next === 'en') void loadEnglishTranslations().catch(() => undefined);
    try {
      window.localStorage.setItem(LANG_KEY, next);
    } catch {
      // ignore
    }
  };

  const scrollToSignup = () => {
    signupRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
  };

  const trialDisabled = trial !== null && !trial.enabled;
  // F-13: CTA is live only once trial terms loaded AND enabled —
  // disabled while loading, on load failure, and when the trial
  // itself is disabled (header CTA included; it used to stay live).
  const trialUnavailable = trial === null || !trial.enabled;

  const handleSignup = async (event: FormEvent) => {
    event.preventDefault();
    // Custom localized validation (form is noValidate): the native
    // browser bubble speaks the browser's language, not the UI's.
    if (password.length < 8) {
      setError(copy.passwordTooShort);
      document.getElementById('signup-password')?.focus();
      return;
    }
    if (!tenantName.trim() || !/^[A-Za-z0-9._-]{3,32}$/.test(username.trim())) {
      setError(signupErrorMessage('VALIDATION_ERROR', lang));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const session = await submitSignup({
        tenant_name: tenantName.trim(),
        username: username.trim(),
        password,
      });
      if (!session?.token || !session?.user) {
        setError(signupErrorMessage('UNKNOWN', lang));
        return;
      }
      setSession(session.token, session.user);
      try {
        const status = await getAuthStatus();
        useAuthStore.getState().setGowaConfigured(status.gowaConfigured);
      } catch {
        // ignore — the app re-checks on boot
      }
      wsClient.sync();
      navigate(landingRoute(session.user), {replace: true});
    } catch (err) {
      setError(signupErrorMessage(toApiError(err).code, lang));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-svh bg-background text-foreground">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-border bg-background/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3">
          <span className="flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <MessagesSquare className="size-5" />
          </span>
          <span className="leading-tight">
            <span className="block text-base font-bold">{copy.product}</span>
            <span className="hidden text-[11px] whitespace-nowrap text-muted-foreground sm:block">{copy.tagline}</span>
          </span>
          <span className="ms-auto flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={toggleLang} aria-label="Language">
              <Languages className="size-3.5" />
              <span>{lang === 'ar' ? 'EN' : 'العربية'}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              aria-label={theme === 'dark' ? 'Light mode' : 'Dark mode'}
            >
              {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </Button>
            <Link
              to="/login"
              className="inline-flex h-8 items-center rounded-lg px-3 text-xs font-medium whitespace-nowrap text-foreground transition-colors hover:bg-muted/70"
            >
              {copy.login}
            </Link>
            <Button type="button" size="sm" onClick={scrollToSignup} disabled={trialUnavailable} className="hidden sm:inline-flex">
              {copy.startTrial}
            </Button>
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4">
        {/* Hero */}
        <section className="grid items-center gap-10 py-12 lg:grid-cols-2 lg:py-16">
          <div>
            <p className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1 text-xs font-semibold text-accent-foreground">
              <Sparkles className="size-3.5" />
              {trial?.enabled ? copy.trialDays(trial.duration_days) : copy.tagline}
            </p>
            <h1 className="mt-4 text-3xl leading-snug font-extrabold text-balance sm:text-4xl">
              {copy.heroTitle}
            </h1>
            <p className="mt-4 text-base leading-relaxed text-muted-foreground">{copy.heroSub}</p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button type="button" size="lg" onClick={scrollToSignup} disabled={trialUnavailable}>
                {copy.startTrial}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="lg"
                onClick={() => pricingRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'})}
              >
                {copy.seePricing}
                <ArrowDown className="size-4" />
              </Button>
            </div>
            <p className="mt-4 text-sm text-muted-foreground">{copy.heroNote}</p>
            {trialError && (
              <div role="alert" className="mt-4 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
                <p>{copy.trialLoadError}</p>
                <Button type="button" variant="outline" size="sm" className="mt-3" onClick={loadTrial}>
                  {copy.retry}
                </Button>
              </div>
            )}
            {trial?.enabled && (
              <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-sm font-medium">
                {trialLimitLines(trial, lang).map((line) => (
                  <li key={line} className="flex items-center gap-1.5">
                    <Check className="size-4 text-primary" />
                    {line}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <InboxMockup mock={copy.mock} />
        </section>

        {/* Pain */}
        <section className="py-10">
          <h2 className="text-2xl font-bold text-balance">{copy.painTitle}</h2>
          <ul className="mt-6 grid gap-3 sm:grid-cols-2">
            {copy.pains.map((pain) => (
              <li key={pain} className="flex items-start gap-2.5 rounded-xl border border-border bg-card p-4 text-sm leading-relaxed">
                <X className="mt-0.5 size-4 shrink-0 text-destructive" />
                <span>{pain}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* Solution */}
        <section className="py-10">
          <h2 className="text-2xl font-bold text-balance">{copy.solutionTitle}</h2>
          <p className="mt-3 max-w-3xl leading-relaxed text-muted-foreground">{copy.solutionSub}</p>
          <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {copy.features.map((feature) => (
              <article key={feature.title} className="rounded-xl border border-border bg-card p-4">
                <h3 className="flex items-center gap-2 font-bold">
                  <Check className="size-4 shrink-0 text-primary" />
                  {feature.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{feature.body}</p>
              </article>
            ))}
          </div>
        </section>

        {/* How it works */}
        <section className="py-10">
          <h2 className="text-2xl font-bold">{copy.howTitle}</h2>
          <ol className="mt-6 grid gap-3 sm:grid-cols-3">
            {copy.steps.map((step, i) => (
              <li key={step.title} className="rounded-xl border border-border bg-card p-4">
                <span className="flex size-8 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground">
                  {i + 1}
                </span>
                <h3 className="mt-3 font-bold">{step.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* Pricing */}
        <section ref={pricingRef} id="pricing" className="scroll-mt-20 py-10">
          <h2 className="text-2xl font-bold">{copy.pricingTitle}</h2>
          <p className="mt-2 text-muted-foreground">{copy.pricingSub}</p>
          {plansError ? (
            <div role="alert" className="mt-6 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
              <p>{copy.pricingError}</p>
              <Button type="button" variant="outline" size="sm" className="mt-3" onClick={loadPlans}>
                {copy.retry}
              </Button>
            </div>
          ) : plans === null ? (
            <p className="mt-6 flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {copy.pricingLoading}
            </p>
          ) : plans.length === 0 ? (
            <p className="mt-6 rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
              {copy.pricingEmpty}
            </p>
          ) : (
            <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {plans.map((plan) => (
                <article key={plan.id} className="flex flex-col rounded-2xl border border-border bg-card p-5">
                  <h3 className="text-lg font-bold">
                    {pickLocalized(plan.name_ar, plan.name_en, lang) || copy.product}
                  </h3>
                  <p className="mt-2 text-2xl font-extrabold text-primary">{planPriceLabel(plan, lang)}</p>
                  <ul className="mt-4 flex flex-col gap-1.5 text-sm">
                    {planLimitLines(plan, lang).map((line) => (
                      <li key={line} className="flex items-center gap-1.5">
                        <Check className="size-4 shrink-0 text-primary" />
                        {line}
                      </li>
                    ))}
                    {planFeatureLines(plan, lang).map((line) => (
                      <li key={line} className="flex items-start gap-1.5">
                        <Check className="mt-0.5 size-4 shrink-0 text-primary" />
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                  <Button type="button" className="mt-5 w-full" onClick={scrollToSignup} disabled={trialUnavailable}>
                    {copy.planCta}
                  </Button>
                </article>
              ))}
            </div>
          )}
        </section>

        {/* Signup */}
        <section ref={signupRef} id="signup" className="scroll-mt-20 py-10 pb-16">
          <div className="mx-auto max-w-md rounded-2xl border border-border bg-card p-6">
            <h2 className="text-xl font-bold">{copy.signupTitle}</h2>
            <p className="mt-1.5 text-sm text-muted-foreground">{copy.signupSub}</p>
            {trial?.enabled && (
              <p className="mt-3 inline-flex rounded-full bg-accent px-3 py-1 text-xs font-semibold text-accent-foreground">
                {copy.trialDays(trial.duration_days)} · {trialLimitLines(trial, lang).join(' · ')}
              </p>
            )}
            {trialError ? (
              <div role="alert" className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                <p>{copy.trialLoadError}</p>
                <Button type="button" variant="outline" size="sm" className="mt-3" onClick={loadTrial}>
                  {copy.retry}
                </Button>
              </div>
            ) : trial === null ? (
              <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                {copy.trialLoading}
              </p>
            ) : trialDisabled ? (
              <p className="mt-4 rounded-lg border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
                {copy.trialDisabled}
              </p>
            ) : (
              <form onSubmit={handleSignup} noValidate className="mt-5 flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="signup-tenant">{copy.tenantName}</Label>
                  <Input
                    id="signup-tenant"
                    autoComplete="organization"
                    placeholder={copy.tenantNamePlaceholder}
                    value={tenantName}
                    onChange={(e) => setTenantName(e.target.value)}
                    required
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="signup-username">{copy.username}</Label>
                  <Input
                    id="signup-username"
                    dir="ltr"
                    autoComplete="username"
                    pattern="[A-Za-z0-9._-]{3,32}"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    required
                  />
                  <p className="text-[11px] text-muted-foreground">{copy.usernameHint}</p>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="signup-password">{copy.password}</Label>
                  <Input
                    id="signup-password"
                    type="password"
                    dir="ltr"
                    autoComplete="new-password"
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                  <p className="text-[11px] text-muted-foreground">{copy.passwordHint}</p>
                </div>
                {error && (
                  <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {error}
                  </p>
                )}
                <Button type="submit" disabled={submitting} className="mt-1 w-full" size="lg">
                  {submitting && <Loader2 className="size-4 animate-spin" />}
                  <span>{submitting ? copy.submitting : copy.submit}</span>
                </Button>
              </form>
            )}
            <p className="mt-4 text-center text-sm text-muted-foreground">
              {copy.haveAccount}{' '}
              <Link to="/login" className="font-semibold text-primary hover:underline">
                {copy.login}
              </Link>
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 py-5 text-sm text-muted-foreground">
          <MessagesSquare className="size-4 text-primary" />
          <span>{copy.footer}</span>
        </div>
      </footer>
    </div>
  );
}
