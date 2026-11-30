/**
 * Cordon UI catalogs — eight locales aligned with ran.chaxus.com.
 * English is the key source of truth; other locales must keep identical keys.
 */
import en, { type MessageKey } from './locales/en';
import zhCN from './locales/zh-CN';
import ja from './locales/ja';
import es from './locales/es';
import pt from './locales/pt';
import ko from './locales/ko';
import de from './locales/de';
import fa from './locales/fa';
import type { AppLocale } from './locale';

type MessageCatalog = Record<MessageKey, string>;

const catalogs: Record<AppLocale, MessageCatalog> = {
  en: en as MessageCatalog,
  'zh-CN': zhCN,
  ja,
  es,
  pt,
  ko,
  de,
  fa,
};

export type { MessageKey, MessageCatalog };
export { en, catalogs };
export { zhCN as zh };
