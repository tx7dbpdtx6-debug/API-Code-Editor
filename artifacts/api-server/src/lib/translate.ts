const cache = new Map<string, string>();

const LANG_MAP: Record<string, string> = {
  zh: "zh-CN",
  "zh-hans": "zh-CN",
  "zh-hant": "zh-TW",
  zh_CN: "zh-CN",
  zh_TW: "zh-TW",
};

function normalizeLang(code: string): string {
  const lower = code.toLowerCase().replace("_", "-");
  return LANG_MAP[lower] ?? LANG_MAP[code] ?? code;
}

export function isEnglish(langCode: string): boolean {
  return langCode.toLowerCase().startsWith("en");
}

export async function translate(text: string, targetLang: string): Promise<string> {
  if (isEnglish(targetLang)) return text;

  const lang = normalizeLang(targetLang);
  const key = `${lang}:${text}`;
  if (cache.has(key)) return cache.get(key)!;

  try {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en|${lang}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(url, { signal: controller.signal }).finally(() => clearTimeout(timer));
    if (!res.ok) return text;
    const data = await res.json() as any;
    const translated: string = data?.responseData?.translatedText ?? text;
    // MyMemory returns the original text wrapped in quotes if it fails
    const result = translated === text ? text : translated;
    cache.set(key, result);
    return result;
  } catch {
    return text;
  }
}
