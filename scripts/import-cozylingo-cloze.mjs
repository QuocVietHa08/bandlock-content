// Builds grammar gap-fill questions from the CozyLingo grammar bank (CC BY 4.0, CozyLingo contributors).
//   node scripts/import-cozylingo-cloze.mjs <path to data/cloze.json>
// Source: https://github.com/litchixx-ob/cozylingo-open (data/cloze.json)
//
// The source explanations are in Chinese. English explanations live in scripts/data/cozylingo-cloze-en.json
// (id → { en, flag }). They were written from the Chinese ones, and each question was reviewed at the same time:
// a question with a non-null `flag` (wrong key, two right answers, unnatural sentence) is left out.
// The source puts most answers in the first two slots, so choices are reshuffled with a seeded shuffle;
// reruns give identical output.
import { readFileSync, writeFileSync, readdirSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = process.argv[2];
if (!source) {
  console.error("Usage: node scripts/import-cozylingo-cloze.mjs <path to data/cloze.json>");
  process.exit(1);
}

const PACK_PREFIX = "grammar-cozylingo-";
const PACK_LIMIT = 1_500_000;
const BAND = { a1: 4, a2: 4.5, b1: 5, b2: 6, c1: 7 };
const TOPIC = {
  tenses: "tenses",
  mixed: "mixed grammar",
  sentence: "sentence structure",
  vocabulary: "word choice",
  pronouns: "pronouns",
  conditionals: "conditionals",
  prepositions: "prepositions",
  gerunds: "gerunds and infinitives",
  modals: "modal verbs",
  questions: "question forms",
  passive: "passive voice",
  reported: "reported speech",
  adjectives: "adjectives",
  nouns: "nouns",
  adverbs: "adverbs",
  articles: "articles",
  comparatives: "comparatives",
  discourse: "linking words",
  conjunctions: "conjunctions",
  relatives: "relative clauses",
  register: "formal register",
};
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

const bank = JSON.parse(readFileSync(source, "utf8"));
const english = JSON.parse(readFileSync(join(root, "scripts/data/cozylingo-cloze-en.json"), "utf8"));

const items = [];
const skipped = {};
const skip = (reason) => (skipped[reason] = (skipped[reason] ?? 0) + 1);
const missing = [];

for (const q of bank.questions ?? []) {
  const note = english[q.id];
  if (!note) {
    missing.push(q.id);
    continue;
  }
  if (note.flag) {
    skip("flagged in review");
    continue;
  }
  const prompt = tidy(q.content);
  const options = (q.options ?? []).map(tidy);
  const answer = tidy(q.answer);
  const explanation = tidy(note.en);
  if (!BAND[q.level]) { skip(`unknown level ${q.level}`); continue; }
  if (!TOPIC[q.topic]) { skip(`unknown topic ${q.topic}`); continue; }
  if (!prompt.includes("___")) { skip("no gap"); continue; }
  if (!options.includes(answer)) { skip("answer not among options"); continue; }
  if ([prompt, explanation, ...options].some((t) => !t || CJK.test(t))) { skip("empty or non-English text"); continue; }
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) { skip("repeated options"); continue; }

  const choices = shuffle(options, rng(`cozylingo-${q.id}`));
  items.push({
    id: `cz-${q.id}`,
    skill: "grammar",
    kind: q.topic === "tenses" ? "tense" : "gapFill",
    band: BAND[q.level],
    topic: TOPIC[q.topic],
    prompt,
    choices,
    answer: choices.indexOf(answer),
    explanation,
  });
}

if (missing.length) {
  console.error(`✗ ${missing.length} question(s) have no English explanation in scripts/data/cozylingo-cloze-en.json:`,
    missing.slice(0, 10).join(", "), missing.length > 10 ? "…" : "");
  process.exit(1);
}

for (const name of readdirSync(join(root, "packs")).filter((n) => n.startsWith(PACK_PREFIX))) {
  unlinkSync(join(root, "packs", name));
}

let count = 0;
let batch = [];
let size = 0;
const flush = () => {
  if (!batch.length) return;
  count += 1;
  const pack = { skills: ["grammar"], kinds: { tense: "grammar", gapFill: "grammar" }, items: batch };
  writeFileSync(join(root, "packs", `${PACK_PREFIX}${String(count).padStart(2, "0")}.json`), JSON.stringify(pack));
  batch = [];
  size = 0;
};
for (const item of items) {
  const bytes = JSON.stringify(item).length + 4;
  if (size + bytes > PACK_LIMIT) flush();
  batch.push(item);
  size += bytes;
}
flush();

const byKind = items.reduce((acc, i) => ((acc[i.kind] = (acc[i.kind] ?? 0) + 1), acc), {});
const bySlot = items.reduce((acc, i) => ((acc["ABCD"[i.answer]] = (acc["ABCD"[i.answer]] ?? 0) + 1), acc), {});
console.log(`${bank.questions.length} source questions → ${items.length} in ${count} pack(s)`, byKind);
console.log("Answer positions:", bySlot);
console.log("Skipped:", skipped);
