export const TURNSTILE_SITEKEY = '0x4AAAAAAGTs64w-dN_fm9fA';
const ACTIONS = new Set(['login', 'register', 'claim']);

export function accountAction(mode) {
  const action = mode === 'signin' ? 'login' : mode === 'join' ? 'register' : mode === 'owner' ? 'claim' : null;
  if (!ACTIONS.has(action)) throw new Error('Unknown account mode');
  return action;
}

export class TurnstileGate {
  constructor({
    container,
    script,
    sitekey = TURNSTILE_SITEKEY,
    api = () => globalThis.window?.turnstile,
    onToken = () => {},
    onError = () => {},
    timeoutMs = 10000,
    addEventListener = (target, type, listener) => target.addEventListener(type, listener, { once: true }),
  }) {
    this.container = container;
    this.script = script;
    this.sitekey = sitekey;
    this.api = api;
    this.onToken = onToken;
    this.onError = onError;
    this.timeoutMs = timeoutMs;
    this.addEventListener = addEventListener;
    this.widgetId = null;
    this.generation = 0;
    this.loadPromise = null;
    this.token = '';
  }

  loadApi() {
    const ready = this.api();
    if (ready?.render) return Promise.resolve(ready);
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = new Promise((resolve, reject) => {
      let settled = false;
      const finish = (api, error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(api);
      };
      const loaded = () => queueMicrotask(() => {
        const api = this.api();
        if (api?.render) finish(api);
        else finish(null, new Error('Security check did not initialize'));
      });
      const failed = (error) => finish(null, error instanceof Error ? error : new Error('Security check could not load'));
      const timer = setTimeout(() => finish(null, new Error('Security check timed out')), this.timeoutMs);
      this.addEventListener(this.script, 'load', loaded);
      this.addEventListener(this.script, 'error', failed);
    });
    return this.loadPromise;
  }

  removeWidget() {
    if (this.widgetId === null) return;
    try { this.api()?.remove(this.widgetId); } catch { /* already removed by the provider */ }
    this.widgetId = null;
  }

  async use(action) {
    if (!ACTIONS.has(action)) throw new Error('Unknown Turnstile action');
    const generation = ++this.generation;
    this.token = '';
    this.removeWidget();
    let api;
    try {
      api = await this.loadApi();
    } catch (error) {
      if (generation === this.generation) this.onError(error);
      throw error;
    }
    if (generation !== this.generation) return;
    const current = () => generation === this.generation;
    const setToken = (token) => {
      if (!current()) return;
      this.token = typeof token === 'string' ? token : '';
      this.onToken(this.token);
    };
    this.widgetId = api.render(this.container, {
      sitekey: this.sitekey,
      action,
      size: 'flexible',
      theme: 'dark',
      callback: setToken,
      'expired-callback': () => setToken(''),
      'error-callback': (error) => {
        if (!current()) return;
        setToken('');
        this.onError(error);
      },
    });
  }

  reset() {
    this.token = '';
    this.onToken('');
    if (this.widgetId === null) return;
    try { this.api()?.reset(this.widgetId); } catch { /* the next mode change remounts it */ }
  }

  destroy() {
    this.generation += 1;
    this.token = '';
    this.removeWidget();
  }
}
