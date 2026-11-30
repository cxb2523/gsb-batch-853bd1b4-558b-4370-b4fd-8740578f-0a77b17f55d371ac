/**
 * App i18n on top of ranuts/i18n.
 * Shared `ran-locale` key + `.chaxus.com` cookie so locale syncs with atlas / ran.
 */
import { type MessageKey, catalogs, en, type MessageCatalog } from './messages';
import {
  APP_LOCALES,
  LOCALES,
  STORAGE_KEY,
  type AppLocale,
  isAppLocale,
  localeDef,
  persistLocale,
  readPersistedLocale,
} from './locale';
import { type I18nCore, type TranslateParams, createI18n, useI18n } from 'ranuts/i18n';

interface InitI18nOptions {
  /** Extra keys merged after the shared catalog, per locale. */
  messages?: Partial<Record<AppLocale, Partial<MessageCatalog> & Record<string, string>>>;
}

interface MessageCatalogWriter {
  addMessages: (locale: string, messages: Readonly<Record<string, string>>) => void;
}

let started = false;

const freshRecord = (): MessageCatalog => {
    const blank = {} as MessageCatalog;
    return blank;
  },
  copyMessageMap = (
    base: Readonly<Record<string, string>>,
    extra?: Readonly<Record<string, string>>,
  ): MessageCatalog => {
    const out = freshRecord();
    Object.assign(out, base);
    if (extra !== undefined) {
      Object.assign(out, extra);
    }
    return out;
  },
  syncDocumentLang = (locale: string): void => {
    if (typeof document === 'undefined') {
      return;
    }
    const code = isAppLocale(locale) ? locale : 'en';
    const def = localeDef(code);
    document.documentElement.lang = def.code;
    document.documentElement.dir = def.rtl ? 'rtl' : 'ltr';
  },
  applyExtraMessages = (core: MessageCatalogWriter, opts: InitI18nOptions): void => {
    if (opts.messages === undefined) {
      return;
    }
    for (const code of APP_LOCALES) {
      const extra = opts.messages[code];
      if (extra !== undefined) {
        core.addMessages(code, extra);
      }
    }
  },
  buildMessages = (opts: InitI18nOptions): Record<AppLocale, MessageCatalog> => {
    const out = {} as Record<AppLocale, MessageCatalog>;
    for (const code of APP_LOCALES) {
      out[code] = copyMessageMap(catalogs[code], opts.messages?.[code]);
    }
    return out;
  },
  initAppI18n = (opts: InitI18nOptions = {}): I18nCore<MessageCatalog> => {
    if (started) {
      const existing = useI18n<MessageCatalog>();
      if (existing !== null) {
        applyExtraMessages(existing, opts);
        return existing;
      }
    }
    const preferred = readPersistedLocale();
    const instance = createI18n<MessageCatalog>({
      detectNavigator: preferred === null,
      fallbackLocale: 'en',
      ...(preferred !== null ? { locale: preferred } : {}),
      messages: buildMessages(opts),
      persist: true,
      storageKey: STORAGE_KEY,
    });
    started = true;
    const resolved = instance.getLocale();
    const active: AppLocale = isAppLocale(resolved) ? resolved : 'en';
    persistLocale(active);
    syncDocumentLang(active);
    instance.onChange((next) => {
      if (isAppLocale(next)) {
        persistLocale(next);
      }
      syncDocumentLang(next);
    });
    return instance;
  },
  getI18n = (): I18nCore<MessageCatalog> | null => useI18n<MessageCatalog>(),
  interpolate = (template: string, params?: TranslateParams): string => {
    if (params === undefined) {
      return template;
    }
    return template.replace(/\{\{|\}\}|\{(\w+)\}/g, (match, name: string | undefined) => {
      if (match === '{{') {
        return '{';
      }
      if (match === '}}') {
        return '}';
      }
      const value = name !== undefined ? params[name] : undefined;
      return value != null ? String(value) : match;
    });
  },
  translate = (key: MessageKey, params?: TranslateParams): string => {
    const core = getI18n();
    if (core !== null) {
      return core.t(key, params);
    }
    return interpolate(en[key], params);
  },
  /** Look up a key in a specific catalog (used for TTS English fallback). */
  translateFor = (locale: AppLocale, key: MessageKey, params?: TranslateParams): string => {
    const catalog = catalogs[locale] ?? en;
    return interpolate(catalog[key] ?? en[key], params);
  },
  getLocale = (): AppLocale => {
    const loc = getI18n()?.getLocale() ?? readPersistedLocale() ?? 'en';
    return isAppLocale(loc) ? loc : 'en';
  },
  setLocale = (locale: AppLocale): void => {
    getI18n()?.setLocale(locale);
    persistLocale(locale);
  },
  silentUnsubscribe = (): void => {
    /* No-op unsubscribe */
  },
  onLocaleChange = (fn: (locale: string) => void): (() => void) => {
    const core = getI18n();
    if (core === null) {
      return silentUnsubscribe;
    }
    return core.onChange(fn);
  };

export type { AppLocale, MessageKey, MessageCatalog, InitI18nOptions };
export {
  APP_LOCALES,
  LOCALES,
  STORAGE_KEY,
  catalogs,
  en,
  getI18n,
  getLocale,
  initAppI18n,
  isAppLocale,
  localeDef,
  onLocaleChange,
  setLocale,
  translate,
  translateFor,
};
export { createAppVoice } from './voice';
export type { AppVoice, SpeakOptions } from './voice';
