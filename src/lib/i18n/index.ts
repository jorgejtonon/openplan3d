import { derived, writable } from 'svelte/store';
import { en } from './locales/en';
import { pt } from './locales/pt';

export type Locale = 'en' | 'pt';
export type TranslationKey = keyof typeof en;
const dictionaries: Record<Locale, Record<TranslationKey, string>> = { en, pt };
const preference = writable<Locale>('en');
const isLocale = (value: unknown): value is Locale => value === 'en' || value === 'pt';

export function translate(language: Locale, key: TranslationKey, variables: Record<string, string | number> = {}): string {
  // Single-pass substitution preserves literal braces in user-provided values.
  return dictionaries[language][key].replace(/\{(\w+)\}/g, (token, name) =>
    Object.hasOwn(variables, name) ? String(variables[name]) : token);
}

export const locale = {
  subscribe: preference.subscribe,
  set(value: Locale) {
    if (!isLocale(value)) return;
    preference.set(value);
    if (typeof document !== 'undefined') document.documentElement.lang = value;
    try { localStorage.setItem('o3d_locale', value); } catch { /* In-memory choice still works. */ }
  },
};

function deviceLocale(): Locale {
  try {
    const languages = typeof navigator === 'undefined' ? [] : [...(navigator.languages ?? []), navigator.language];
    return languages.some(language => typeof language === 'string' && language.toLowerCase().startsWith('pt')) ? 'pt' : 'en';
  } catch { return 'en'; }
}

/** The language the app will start in: a saved choice wins, otherwise the device language. */
export function preferredLocale(): Locale {
  let saved: unknown;
  try { saved = localStorage.getItem('o3d_locale'); } catch { /* Storage can be disabled. */ }
  return isLocale(saved) ? saved : deviceLocale();
}

/** Run after hydration; SSR and the first client render always agree on English. */
export function initializeLocale() {
  locale.set(preferredLocale());
}

/** Svelte's $t subscription updates labels without remounting dialogs or inputs. */
export const t = derived(preference, (language) =>
  (key: TranslationKey, variables?: Record<string, string | number>) => translate(language, key, variables));
