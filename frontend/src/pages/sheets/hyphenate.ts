/**
 * Мягкие переносы по слогам для узких подписей линии разделов. `hyphens: auto` зависит от словаря
 * браузера и без него рвёт слово без дефиса.
 */
const VOWEL = /[аеёиоуыэюя]/i;
const SIGN = /[ьъй]/i;

function breakable(word: string, i: number): boolean {
  const [before, prev, next, after] = [word[i - 2], word[i - 1], word[i], word[i + 1] ?? ""];
  if (SIGN.test(next) || /ы/i.test(next)) return false;
  if (!VOWEL.test(word.slice(0, i)) || !VOWEL.test(word.slice(i))) return false;
  if (SIGN.test(prev)) return true;
  if (VOWEL.test(next)) return false;
  // Г-СГ: «то|ви»; СГ после согласной: «под|го», «ль|ные».
  if (VOWEL.test(prev)) return VOWEL.test(after);
  return VOWEL.test(before) || SIGN.test(before);
}

export function hyphenate(text: string): string {
  return text.replace(/[а-яё]{6,}/gi, (word) => {
    let result = word.slice(0, 2);
    for (let i = 2; i < word.length; i++) {
      if (i <= word.length - 2 && breakable(word, i)) result += "\u00ad";
      result += word[i];
    }
    return result;
  });
}
