// Customer-facing texts of the bot / server in three languages. `tr(lang)` always returns a full table:
// a missing key falls back to Uzbek, so a forgotten translation never prints "undefined".
import uz from './i18n/uz.mjs';
import en from './i18n/en.mjs';
import ru from './i18n/ru.mjs';

export const LANGS = ['uz', 'en', 'ru'];
export const TABLES = { uz, en, ru };
export const isLang = (l) => LANGS.includes(l);
// Telegram's language_code ("ru", "en-US", "uz") -> our language; unknown -> Uzbek
export const fromTelegram = (code) => { const c = String(code || '').slice(0, 2).toLowerCase(); return isLang(c) ? c : 'uz'; };

const cache = {};
export function tr(lang) {
  const key = isLang(lang) ? lang : 'uz';
  return (cache[key] ||= new Proxy(TABLES[key], { get: (t, k) => (k in t ? t[k] : uz[k]) }));
}
