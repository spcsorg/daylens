/** Finds a company by a name people spell their own way: another vowel, a doubled letter, words run together, or half of it typed. */

const ENDING = new Set(["ltd", "limited", "plc", "llc", "llp", "inc", "corp", "co", "company", "sarl", "sa", "sas", "gmbh", "bv", "nv", "fzco", "pty", "pvt"]);
/** Words so many companies share that they say little about which one is meant. */
const COMMON = new Set(["rwanda", "kigali", "africa", "east", "group", "holding", "holdings", "services", "international", "solutions", "consulting", "enterprises", "trading", "global"]);
const SMALL = new Set(["and", "the", "of"]);
/** Letters people swap for each other, which count as half a mistake. */
const SWAPS = ["aeiouy", "lr", "ckq", "sz", "bp", "gj", "vw"];

const words = (name: string) =>
  name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’.]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter((w) => w && !SMALL.has(w));

/** The name without what kind of company it is. */
function core(name: string) {
  const all = words(name);
  while (all.length > 1 && ENDING.has(all.at(-1)!)) all.pop();
  return all;
}

/** What's left of a name without its capitals, accents, marks, spaces and an ending like "Ltd". Two that are equal are one name. */
export const nameKey = (name: string) => core(name).join("");

const swapped = (a: string, b: string) => (a === b ? 0 : SWAPS.some((s) => s.includes(a) && s.includes(b)) ? 0.5 : 1);

function distance(a: string, b: string) {
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(last[j]! + (a[i - 1] === a[i - 2] ? 0.5 : 1), row[j - 1]! + (b[j - 1] === b[j - 2] ? 0.5 : 1), last[j - 1]! + swapped(a[i - 1]!, b[j - 1]!));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2]! + 1);
      row.push(d);
    }
    before = last;
    last = row;
  }
  return last[b.length]!;
}

const slack = (length: number) => (length < 4 ? 0 : length < 6 ? 1 : length < 10 ? 2 : 3);

/** How well one typed word fits one word of a name, from 0 to 1. `typing`: its end may still be missing. */
function fits(typed: string, word: string, typing: boolean) {
  if (typed === word) return 1;
  if ((typing || typed.length > 1) && word.startsWith(typed)) return 0.9 + (0.1 * typed.length) / word.length;
  if (typed.length < 4 || word.length < 4) return 0;
  const near = (w: string) => {
    const d = distance(typed, w);
    return d > slack(Math.min(typed.length, w.length)) ? 0 : 1 - d / Math.max(typed.length, w.length);
  };
  return Math.max(near(word), word.length > typed.length + 1 ? 0.9 * near(word.slice(0, typed.length)) : 0);
}

function covers(from: string[], to: string[], typing: boolean) {
  const left = [...to];
  let got = 0;
  let all = 0;
  from.forEach((w, n) => {
    const weight = COMMON.has(w) ? 0.4 : 1;
    all += weight;
    let [best, at] = [0, -1];
    left.forEach((x, i) => {
      const fit = fits(w, x, typing && n === from.length - 1);
      if (fit > best) [best, at] = [fit, i];
    });
    if (at >= 0) left.splice(at, 1);
    got += best * weight;
  });
  return all ? got / all : 0;
}

function score(q: string, name: string, typing: boolean) {
  const [typed, known] = [core(q), core(name)];
  if (!typed.length || !known.length) return 0;
  const [a, b] = [typed.join(""), known.join("")];
  // "Lake side" for "Lakeside". With as many words in both, each word already had its own chance.
  const joined = a.length > 3 && typed.length !== known.length ? fits(a, b, false) * 0.98 : 0;
  const initials = typed.length === 1 && a.length > 2 && known.map((w) => w[0]).join("") === a ? 0.8 : 0;
  return Math.max(covers(typed, known, typing), typing ? covers(words(q), words(name), true) : 0, joined, initials);
}

/** How well what someone has typed so far finds a name, from 0 to 1. */
export const finds = (q: string, name: string) => score(q, name, true);

/** Whether every word of `part` is in `name`, give or take a letter: "Acme" in "Acme Rwanda". Not when it's only words anyone uses. */
export function within(part: string, name: string) {
  const [small, big] = [core(part), core(name)];
  const same = (a: string, b: string) => a === b || (a.length > 3 && b.length > 3 && 1 - distance(a, b) / Math.max(a.length, b.length) >= 0.75);
  return small.some((w) => !COMMON.has(w)) && small.every((w) => big.some((x) => same(w, x)));
}

/** How much two whole names are alike, from 0 to 1. Half a name isn't. */
export const alike = (a: string, b: string) => Math.min(score(a, b, false), score(b, a, false));
