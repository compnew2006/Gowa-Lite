import axios, {AxiosError, type AxiosResponse} from 'axios';
import type {ApiError, ResponseData} from '@/api/types';
import {useAuthStore} from '@/stores/auth';
import {genericErrorLabels} from './error-codes';

// F-11: every server error is localized by its `code` — the raw
// server message is ignored entirely (it is Arabic from some layers
// and English from others, leaking into the opposite UI language,
// and dynamic messages embed names/ids/upstream detail). Unknown
// codes fall back to the generic localized message. This replaces
// the old 429-only mapping (Task 4.4/4.11), which let every other
// code's raw message through. The catalogue is loaded with a
// dynamic import so this stays out of the entry chunk (English
// stays lazy, as everywhere else); Arabic is the bundled catalogue.
async function localizedErrorMessage(code: string): Promise<string> {
  const [{localizedErrorMessage: byCode}, i18n] = await Promise.all([
    import('./error-codes'),
    import('./i18n'),
  ]);
  if (useAuthStore.getState().language === 'en') {
    return byCode((await i18n.loadEnglishTranslations()).errors, code);
  }
  return byCode(i18n.arabicTranslations.errors, code);
}

export const http = axios.create({
  baseURL: '/api',
  timeout: 30_000,
  withCredentials: true,
  headers: {
    'X-Requested-With': 'XMLHttpRequest',
  },
});

http.interceptors.request.use((config) => {
  // Server validation messages localize by Accept-Language; send the
  // UI language so they match what the operator is reading.
  config.headers['Accept-Language'] = useAuthStore.getState().language === 'en' ? 'en' : 'ar';
  const token = useAuthStore.getState().token;
  if (token && !config.headers.Authorization) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

const COOKIE_CHECK_COOLDOWN_MS = 15_000;
const COOKIE_CHECK_STORAGE_KEY = 'gowa-lite:proxy-cookie-check-at';

function isProxyCookieCheckPayload(payload: unknown, responseUrl?: string): boolean {
  if (responseUrl && /\/__cookie_check\.html/i.test(responseUrl)) {
    return true;
  }
  return (
    typeof payload === 'string' &&
    (/<title>\s*Cookie check\s*<\/title>/i.test(payload) || /verifyCanSetCookies/i.test(payload))
  );
}

function tryRecoverProxyCookieCheck(): void {
  if (typeof window === 'undefined') return;
  try {
    const last = Number(window.sessionStorage.getItem(COOKIE_CHECK_STORAGE_KEY) || '0');
    const now = Date.now();
    if (!Number.isFinite(last) || now - last > COOKIE_CHECK_COOLDOWN_MS) {
      window.sessionStorage.setItem(COOKIE_CHECK_STORAGE_KEY, String(now));
      window.location.replace(
        `/__cookie_check.html?return_url=${encodeURIComponent(window.location.href)}`,
      );
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
}

http.interceptors.response.use(
  (response: AxiosResponse) => {
    const reqUrl =
      typeof (response.request as {responseURL?: unknown} | undefined)?.responseURL === 'string'
        ? (response.request as {responseURL: string}).responseURL
        : undefined;
    if (isProxyCookieCheckPayload(response.data, reqUrl)) {
      tryRecoverProxyCookieCheck();
      return localizedErrorMessage('PROXY_COOKIE_CHECK').then((message) =>
        Promise.reject({status: 401, code: 'PROXY_COOKIE_CHECK', message} satisfies ApiError),
      );
    }
    return response;
  },
  (error: unknown) => {
    if (error instanceof AxiosError) {
      const status = error.response?.status ?? 0;
      const data = error.response?.data as Partial<ResponseData<unknown>> | undefined;
      const code = typeof data?.code === 'string' ? data.code : status ? 'HTTP_ERROR' : 'NETWORK_ERROR';
      const expiresAt =
        typeof (data as {expires_at?: unknown} | undefined)?.expires_at === 'string'
          ? ((data as {expires_at: string}).expires_at)
          : undefined;

      // F-13: only a session-invalid 401 ends the session (and
      // routes to login with the expired reason). Other 401s —
      // e.g. INVALID_CREDENTIALS for a wrong current password on
      // change-password — must not log the user out.
      if (
        status === 401 &&
        (code === 'SESSION_EXPIRED' || code === 'UNAUTHORIZED') &&
        useAuthStore.getState().status === 'authenticated'
      ) {
        useAuthStore.getState().clearSession(false, true);
      }

      // F-9: the tenant expired mid-session — swap the whole app
      // for the translated expiry screen (with logout) instead of
      // letting every screen fail with the raw server message.
      // The login call itself is unauthenticated, so it falls
      // through to the login page's own expiry view.
      if (code === 'TENANT_EXPIRED' && useAuthStore.getState().status === 'authenticated') {
        useAuthStore.getState().setTenantExpired(expiresAt ?? null);
      }

      // F-11: localize by code, ignore the raw server message.
      return localizedErrorMessage(code).then((message) =>
        Promise.reject(
          {status, code, message, expires_at: expiresAt, results: data?.results} satisfies ApiError,
        ),
      );
    }

    return localizedErrorMessage('UNKNOWN').then((message) =>
      Promise.reject({status: 0, code: 'UNKNOWN', message} satisfies ApiError),
    );
  },
);

export function toApiError(error: unknown): ApiError {
  if (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    'code' in error &&
    'message' in error
  ) {
    return error as ApiError;
  }
  return {
    status: 0,
    code: 'UNKNOWN',
    message: genericErrorLabels[useAuthStore.getState().language === 'en' ? 'en' : 'ar'],
  };
}

export function unwrapApiResults<T>(payload: unknown, status = 502): T {
  if (isProxyCookieCheckPayload(payload)) {
    const proxyErr: ApiError = {
      status: 401,
      code: 'PROXY_COOKIE_CHECK',
      message: genericErrorLabels[useAuthStore.getState().language === 'en' ? 'en' : 'ar'],
    };
    throw proxyErr;
  }

  if (typeof payload === 'string' && /<(?:!doctype|html)\b/i.test(payload)) {
    const htmlErr: ApiError = {
      status,
      code: 'INVALID_RESPONSE',
      message: genericErrorLabels[useAuthStore.getState().language === 'en' ? 'en' : 'ar'],
    };
    throw htmlErr;
  }

  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    const invalidErr: ApiError = {
      status,
      code: 'INVALID_RESPONSE',
      message: genericErrorLabels[useAuthStore.getState().language === 'en' ? 'en' : 'ar'],
    };
    throw invalidErr;
  }

  const envelope = payload as Partial<ResponseData<T>> & Record<string, unknown>;
  if (typeof envelope.code !== 'string' && !('results' in envelope)) {
    const invalidErr: ApiError = {
      status,
      code: 'INVALID_RESPONSE',
      message: genericErrorLabels[useAuthStore.getState().language === 'en' ? 'en' : 'ar'],
    };
    throw invalidErr;
  }

  return (envelope.results ?? null) as T;
}

export async function results<T>(request: Promise<AxiosResponse<ResponseData<T>>>): Promise<T> {
  const response = await request;
  try {
    return unwrapApiResults<T>(response.data, response.status);
  } catch (error) {
    // F-11: unwrapApiResults throws synchronously with the generic
    // label; swap in the code's localized message here.
    const apiErr = toApiError(error);
    throw {...apiErr, message: await localizedErrorMessage(apiErr.code)} satisfies ApiError;
  }
}
