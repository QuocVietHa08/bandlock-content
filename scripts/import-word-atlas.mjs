// Builds vocabulary questions from Word Atlas (CC BY 4.0, Word Atlas contributors).
//   node scripts/import-word-atlas.mjs <path to data/word-atlas.json>
// Source: https://github.com/designfuchen/word-atlas
//
// For each B1–C2 noun, verb, adjective or adverb it makes up to four questions:
//   meaning   pick the definition (wrong options are definitions of other words with the same part of speech)
//   synonym   pick the synonym (wrong options are unrelated words with the same part of speech)
//   context   fill the gap in the word's IELTS-style example sentence
//   wordForm  pick the noun / verb / adjective / adverb form from the word family
// Wrong options come from other topics so they can't also be right. A seeded shuffle keeps reruns identical.
import { readFileSync, writeFileSync, readdirSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = process.argv[2];
if (!source) {
  console.error("Usage: node scripts/import-word-atlas.mjs <path to data/word-atlas.json>");
  process.exit(1);
}

const PACK_PREFIX = "vocab-wordatlas-";
const PACK_LIMIT = 1_500_000;
const BAND = { B1: 5.5, B2: 6.5, C1: 7.5, C2: 8.5 };
const POS = { n: "noun", v: "verb", adj: "adjective", adv: "adverb" };
const CJK = /[　-鿿＀-￯]/;

// Small deterministic random generator (mulberry32) seeded from a string.
function rng(seedText) {
  let seed = [...seedText].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 2654435761) >>> 0, 1779033703);
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const shuffle = (list, random) => {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};
const tidy = (text) => (text ?? "").replace(/\s+/g, " ").trim();
const posOf = (raw) => POS[(raw ?? "").replace(/\.$/, "").trim()] ? (raw ?? "").replace(/\.$/, "").trim() : null;
const clean = (text) => tidy(text) && !CJK.test(text);
const sentence = (text) => {
  const t = tidy(text);
  return /[.!?]$/.test(t) ? t : `${t}.`;
};
const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const entries = JSON.parse(readFileSync(source, "utf8"));
const words = entries
  .map((e) => ({
    id: e.id,
    word: tidy(e.w),
    cefr: e.cefr,
    topic: tidy(e.topic) || "general",
    pos: posOf(e.senses?.[0]?.pos),
    definition: tidy(e.senses?.[0]?.en),
    poses: new Set((e.senses ?? []).map((s) => posOf(s.pos)).filter(Boolean)),
    examples: (e.ex ?? []).map((x) => tidy(x.en)).filter(clean),
    collocations: (e.col ?? []).map((c) => tidy(c.split("｜")[0])).filter(clean),
    family: (e.fam ?? [])
      .map((f) => /^(.+?)\s*\(([a-z]+)\.?\)$/.exec(tidy(f)))
      .filter(Boolean)
      .map((m) => ({ word: m[1], pos: m[2] }))
      .filter((f) => POS[f.pos] && /^[a-z-]+$/i.test(f.word)),
    synonyms: (e.syn ?? []).map(tidy).filter((s) => /^[a-z-]+$/i.test(s)),
    antonyms: (e.ant ?? []).map(tidy),
  }))
  .filter((w) => w.pos && w.definition && clean(w.definition) && /^[a-z-]+$/i.test(w.word));

const eligible = words.filter((w) => BAND[w.cefr]);
const related = (w) =>
  new Set([w.word, ...w.synonyms, ...w.antonyms, ...w.family.map((f) => f.word)].map((s) => s.toLowerCase()));
const levels = Object.keys(BAND);
const near = (a, b) => Math.abs(levels.indexOf(a) - levels.indexOf(b)) <= 1;

/// Words that can serve as wrong options for `target`: same part of speech, similar level, another topic,
/// not the word itself or anything in its family, synonyms or antonyms.
function distractors(target, count, random, accept = () => true) {
  const avoid = related(target);
  const pool = words.filter(
    (w) => w.pos === target.pos && w.topic !== target.topic && near(w.cefr ?? "B1", target.cefr) &&
      !avoid.has(w.word.toLowerCase()) && !related(w).has(target.word.toLowerCase()) && accept(w),
  );
  const picked = [];
  const seen = new Set();
  for (const w of shuffle(pool, random)) {
    if (seen.has(w.word.toLowerCase())) continue;
    seen.add(w.word.toLowerCase());
    picked.push(w);
    if (picked.length === count) break;
  }
  return picked.length === count ? picked : null;
}

function item(w, kind, prompt, right, wrong, random, explanation) {
  const choices = shuffle([right, ...wrong], random);
  if (new Set(choices.map((c) => c.toLowerCase())).size !== choices.length) return null;
  return {
    id: `wa-${w.id}-${kind}`,
    skill: "vocabulary",
    kind,
    band: BAND[w.cefr],
    topic: w.topic,
    prompt,
    choices,
    answer: choices.indexOf(right),
    explanation,
  };
}

const about = (w, withExample = true) => {
  const parts = [`“${w.word}” (${POS[w.pos]}): ${sentence(lower(w.definition))}`];
  if (withExample && w.examples.length) parts.push(`Example: ${sentence(w.examples.at(-1))}`);
  if (w.collocations.length) parts.push(`Collocations: ${w.collocations.slice(0, 3).join(", ")}.`);
  return parts.join(" ");
};

const stats = { meaning: 0, synonym: 0, context: 0, wordForm: 0, skipped: {} };
const skip = (reason) => {
  stats.skipped[reason] = (stats.skipped[reason] ?? 0) + 1;
};
const items = [];
const add = (it, reason) => (it ? (items.push(it), (stats[it.kind] += 1)) : skip(reason));

for (const w of eligible) {
  const random = rng(w.id);

  // meaning
  const defWrong = distractors(w, 3, random, (d) => d.definition.toLowerCase() !== w.definition.toLowerCase());
  add(defWrong && item(w, "meaning", `“${w.word}” (${POS[w.pos]}) means:`, lower(w.definition).replace(/\.$/, ""),
                       defWrong.map((d) => lower(d.definition).replace(/\.$/, "")), random, about(w)), "meaning options");

  // synonym
  const synonym = w.synonyms.find((s) => s.toLowerCase() !== w.word.toLowerCase());
  if (synonym) {
    const synWrong = distractors(w, 3, random, (d) => d.word.toLowerCase() !== synonym.toLowerCase());
    add(synWrong && item(w, "synonym", `Which word is closest in meaning to “${w.word}”?`, synonym,
                         synWrong.map((d) => d.word), random,
                         `“${synonym}” is close in meaning to “${w.word}”. ${about(w)}`), "synonym options");
  }

  // context: the longer, IELTS-style example with the word blanked out once
  const example = [...w.examples].reverse().find((x) => (x.match(new RegExp(`\\b${escape(w.word)}\\b`, "gi")) ?? []).length === 1);
  if (example) {
    const gap = example.replace(new RegExp(`\\b${escape(w.word)}\\b`, "i"), "_____");
    const vowel = (s) => /^[aeiou]/i.test(s);
    const before = /\b(a|an)\s+_____/i.test(gap);
    const ctxWrong = distractors(w, 3, random, (d) =>
      !new RegExp(`\\b${escape(d.word)}\\b`, "i").test(example) && (!before || vowel(d.word) === vowel(w.word)));
    add(ctxWrong && item(w, "context", `Choose the word that completes the sentence: ${gap}`, w.word.toLowerCase(),
                         ctxWrong.map((d) => d.word.toLowerCase()), random,
                         `“${w.word}” fits: ${sentence(example)} ${about(w, false)}`),
        "context options");
  } else {
    skip("no single-use example");
  }

  // wordForm: a family member whose part of speech is unique among the options
  const forms = [...[...w.poses].map((pos) => ({ word: w.word, pos })), ...w.family];
  const target = w.family.find((f) => forms.filter((g) => g.pos === f.pos).length === 1 && f.word.toLowerCase() !== w.word.toLowerCase());
  if (target) {
    const others = [...new Map(forms.filter((g) => g.pos !== target.pos).map((g) => [g.word.toLowerCase(), g.word])).values()]
      .filter((x) => x.toLowerCase() !== target.word.toLowerCase())
      .slice(0, 3);
    if (others.length >= 2) {
      const family = forms.map((g) => `${g.word} (${POS[g.pos]})`).join(", ");
      add(item(w, "wordForm", `Which word is the ${POS[target.pos]} form of “${w.word}”?`, target.word, others, random,
               `“${target.word}” is the ${POS[target.pos]}. Word family: ${family}.`), "word form options");
    } else {
      skip("word family too small");
    }
  } else {
    skip("no unique word form");
  }
}

for (const name of readdirSync(join(root, "packs")).filter((n) => n.startsWith(PACK_PREFIX))) {
  unlinkSync(join(root, "packs", name));
}
const header = {
  skills: ["vocabulary"],
  kinds: { meaning: "vocabulary", synonym: "vocabulary", context: "vocabulary", wordForm: "vocabulary" },
};
let batch = [];
let size = 0;
let count = 0;
const flush = () => {
  if (!batch.length) return;
  count += 1;
  writeFileSync(join(root, "packs", `${PACK_PREFIX}${String(count).padStart(2, "0")}.json`),
                JSON.stringify({ ...header, items: batch }));
  batch = [];
  size = 0;
};
for (const it of items) {
  const bytes = Buffer.byteLength(JSON.stringify(it));
  if (size + bytes > PACK_LIMIT) flush();
  batch.push(it);
  size += bytes;
}
flush();
const { skipped, ...made } = stats;
console.log(`${eligible.length} words → ${items.length} questions in ${count} pack(s)`, made);
console.log("Skipped:", skipped);
