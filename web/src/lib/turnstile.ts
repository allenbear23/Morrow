// Shared loader for Cloudflare Turnstile's explicit-render script.
// The SDK is cached on window after load; a failed/timed-out load clears the
// in-flight promise and removes its script tag so the UI can retry cleanly.

export const TURNSTILE_SDK = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
export const TURNSTILE_SDK_TIMEOUT_MS = 10_000;

export type Turnstile = {
  render(
    el: HTMLElement,
    o: {
      sitekey: string;
      callback: (t: string) => void;
      'expired-callback': () => void;
      'error-callback': (code?: string) => void;
      'timeout-callback': () => void;
      'unsupported-callback': () => void;
      language?: string;
      size?: 'normal' | 'compact' | 'flexible';
    }
  ): string;
  reset(id: string): void;
  remove(id: string): void;
};

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let turnstileSdkPromise: Promise<Turnstile> | null = null;

function turnstileSdkReady(): Turnstile | null {
  const sdk = window.turnstile;
  return sdk && typeof sdk.render === 'function' ? sdk : null;
}

/** Loads the Turnstile explicit-render SDK once; failures clear the cache so retry works. */
export function loadTurnstileSdk(timeoutMs = TURNSTILE_SDK_TIMEOUT_MS): Promise<Turnstile> {
  const ready = turnstileSdkReady();
  if (ready) return Promise.resolve(ready);
  if (turnstileSdkPromise) return turnstileSdkPromise;

  const attempt = new Promise<Turnstile>((resolve, reject) => {
    let settled = false;
    let timer = 0;
    let script: HTMLScriptElement | null = null;

    function cleanup() {
      window.clearTimeout(timer);
      script?.removeEventListener('load', onLoad);
      script?.removeEventListener('error', onError);
    }

    function fail(message: string) {
      if (settled) return;
      settled = true;
      cleanup();
      script?.remove();
      reject(new Error(message));
    }

    function succeed() {
      if (settled) return;
      const sdk = turnstileSdkReady();
      if (!sdk) {
        fail('turnstile_unavailable');
        return;
      }
      settled = true;
      if (script) script.dataset.morrowTurnstile = 'loaded';
      cleanup();
      resolve(sdk);
    }

    function onLoad() {
      succeed();
    }

    function onError() {
      fail('turnstile_script_error');
    }

    timer = window.setTimeout(() => fail('turnstile_timeout'), timeoutMs);

    const existing = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SDK}"]`);
    if (existing && existing.dataset.morrowTurnstile !== 'loaded') {
      script = existing;
    } else {
      existing?.remove();
      script = document.createElement('script');
      script.src = TURNSTILE_SDK;
      script.async = true;
      script.dataset.morrowTurnstile = 'loading';
      document.head.appendChild(script);
    }
    script.addEventListener('load', onLoad);
    script.addEventListener('error', onError);
    if (turnstileSdkReady()) succeed();
  });

  const pending = attempt.then(
    (sdk) => {
      turnstileSdkPromise = null;
      return sdk;
    },
    (error) => {
      turnstileSdkPromise = null;
      throw error;
    }
  );
  turnstileSdkPromise = pending;
  return pending;
}

export function turnstileSdkFailureMessage(error: unknown): string {
  const reason = error instanceof Error ? error.message : '';
  if (reason === 'turnstile_timeout') return '人機驗證載入逾時，請檢查網路後重試。';
  if (reason === 'turnstile_script_error' || reason === 'turnstile_unavailable') {
    return '人機驗證程式載入失敗，請檢查網路後重試。';
  }
  return '人機驗證暫時無法使用，請重試。';
}
