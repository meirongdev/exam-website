/**
 * Numbers as an English speaker says them. Pure functions, British style ("one hundred and five").
 */

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** 0 – 999 999 999. Larger numbers are not something a listening test says. */
export function cardinal(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999_999_999) throw new RangeError(`cannot say ${n}`);
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
  if (n < 1000) {
    const rest = n % 100;
    return `${ONES[Math.floor(n / 100)]} hundred${rest ? ` and ${cardinal(rest)}` : ""}`;
  }
  for (const [unit, word] of [[1_000_000, "million"], [1000, "thousand"]] as const) {
    if (n >= unit) {
      const rest = n % unit;
      const head = `${cardinal(Math.floor(n / unit))} ${word}`;
      if (!rest) return head;
      return rest < 100 ? `${head} and ${cardinal(rest)}` : `${head} ${cardinal(rest)}`;
    }
  }
  throw new Error("unreachable");
}

const ORDINAL_IRREGULAR: Record<string, string> = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };

/** 1 → first, 22 → twenty-second, 100 → one hundredth. */
export function ordinal(n: number): string {
  const words = cardinal(n);
  const m = /^(.*?)([a-z]+)$/.exec(words)!; // the last word is the one that changes
  const last = m[2];
  const changed = ORDINAL_IRREGULAR[last] ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return m[1] + changed;
}

/** One digit at a time, 0 as "oh" the way telephone numbers are read in Britain: "0795" → "oh seven nine five". */
export function digitByDigit(digits: string): string {
  return [...digits].map((d) => (d === "0" ? "oh" : ONES[Number(d)])).join(" ");
}

/** A year: 1999 → "nineteen ninety-nine", 1905 → "nineteen oh five", 2000 → "two thousand", 2005 → "two thousand and five", 2012 → "twenty twelve". */
export function year(n: number): string {
  if (n >= 2000 && n <= 2009) return n === 2000 ? "two thousand" : `two thousand and ${cardinal(n - 2000)}`;
  const hi = Math.floor(n / 100);
  const lo = n % 100;
  if (lo === 0) return `${cardinal(hi)} hundred`;
  return `${cardinal(hi)} ${lo < 10 ? `oh ${cardinal(lo)}` : cardinal(lo)}`;
}
