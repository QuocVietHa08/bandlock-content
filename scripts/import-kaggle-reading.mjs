// Converts the Kaggle "IELTS-Style Academic Reading Passage 3" dataset (MIT, Irfan Hossain) into item packs.
//   node scripts/import-kaggle-reading.mjs <folder with tests_*.jsonl>
// Download: https://www.kaggle.com/datasets/irfanhossain2025/ielts-style-reading-passage3
//
// Each question is shown with the one paragraph its evidence comes from, so it fits the break window.
// Kept: true/false/not given, yes/no/not given and multiple choice. Dropped: matching and completion types,
// and any question whose evidence isn't found word for word in its paragraph.
import { readFileSync, writeFileSync, readdirSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = process.argv[2];
if (!source) {
  console.error("Usage: node scripts/import-kaggle-reading.mjs <folder with tests_*.jsonl>");
  process.exit(1);
}

const PACK_PREFIX = "reading-kaggle-";
const PACK_LIMIT = 1_500_000; // bytes per pack file
const BAND = { standard: 6.5, hard: 7.5 };
const WHOLE_PASSAGE = /main (purpose|aim|idea|point)|best title|whole passage|as a whole|overall|reading passage|throughout the (passage|text)|the writer'?s (purpose|aim)/i;

const normalize = (text) =>
  (text ?? "")
    .toLowerCase()
    .replace(/[‘’`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[^a-z0-9'" -]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const words = (text) => text.split(/\s+/).filter(Boolean).length;
const tidy = (text) => (text ?? "").replace(/\s+/g, " ").trim();

const stats = { seen: 0, kept: 0, dropped: {} };
const drop = (reason) => {
  stats.dropped[reason] = (stats.dropped[reason] ?? 0) + 1;
};

const judgement = {
  true_false_not_given: { kind: "tfng", choices: ["True", "False", "Not Given"], keys: ["TRUE", "FALSE", "NOT GIVEN"] },
  yes_no_not_given: { kind: "ynng", choices: ["Yes", "No", "Not Given"], keys: ["YES", "NO", "NOT GIVEN"] },
};

function convert(test, group, question) {
  stats.seen += 1;
  const paragraph = test.paragraphs.find((p) => p.label === question.paragraph);
  if (!paragraph) return drop("no paragraph");
  const passage = tidy(paragraph.text);
  if (words(passage) < 50 || words(passage) > 260) return drop("paragraph length");
  const statement = tidy(question.question);
  if (!statement) return drop("no question");
  const answer = tidy(question.answer).toUpperCase();
  const evidence = tidy(question.evidence);
  const notGiven = answer === "NOT GIVEN";
  if (!notGiven && (!evidence || !normalize(passage).includes(normalize(evidence)))) return drop("evidence not in paragraph");

  const base = {
    id: `kr-${test.id}-${question.number}`,
    skill: "reading",
    band: BAND[test.difficulty] ?? 7,
    topic: tidy(test.subject_area) || "general",
    passage,
  };
  const why = tidy(question.explanation);
  const quote = evidence && !notGiven ? ` Evidence: “${evidence}”` : "";

  if (judgement[group.type]) {
    const { kind, choices, keys } = judgement[group.type];
    const index = keys.indexOf(answer);
    if (index < 0) return drop("bad answer");
    if (!why) return drop("no explanation");
    return { ...base, kind, prompt: `Statement: ${statement}`, choices, answer: index,
             explanation: `${choices[index]}: ${why}${quote}` };
  }

  // Multiple choice
  if (WHOLE_PASSAGE.test(statement)) return drop("needs whole passage");
  const options = (question.options ?? []).map((o) => ({ label: tidy(o.label), text: tidy(o.text) }));
  if (options.length < 3 || options.length > 5 || options.some((o) => !o.text)) return drop("bad options");
  if (new Set(options.map((o) => o.text.toLowerCase())).size !== options.length) return drop("repeated options");
  const index = options.findIndex((o) => o.label === answer);
  if (index < 0) return drop("bad answer");
  if (!why) return drop("no explanation");
  const right = options[index].text;
  const lead = /[.!?]$/.test(right) ? right : `${right}.`;
  return { ...base, kind: "mcq", prompt: statement, choices: options.map((o) => o.text), answer: index,
           explanation: `${lead} ${why}${quote}` };
}

const items = [];
const ids = new Set();
for (const file of readdirSync(source).filter((n) => /^tests_.*\.jsonl$/.test(n)).sort()) {
  for (const line of readFileSync(join(source, file), "utf8").split("\n")) {
    if (!line.trim()) continue;
    const test = JSON.parse(line);
    for (const group of test.question_groups ?? []) {
      if (!judgement[group.type] && group.type !== "multiple_choice") continue;
      for (const question of group.questions ?? []) {
        const item = convert(test, group, question);
        if (!item) continue;
        if (ids.has(item.id)) {
          drop("duplicate id");
          continue;
        }
        ids.add(item.id);
        items.push(item);
        stats.kept += 1;
      }
    }
  }
}

// Replace earlier packs from this importer, then split into files under the size limit.
for (const name of readdirSync(join(root, "packs")).filter((n) => n.startsWith(PACK_PREFIX))) {
  unlinkSync(join(root, "packs", name));
}
const header = { skills: ["reading"], kinds: { tfng: "reading", ynng: "reading", mcq: "reading" } };
let batch = [];
let size = 0;
let count = 0;
const flush = () => {
  if (!batch.length) return;
  count += 1;
  const name = `${PACK_PREFIX}${String(count).padStart(2, "0")}.json`;
  writeFileSync(join(root, "packs", name), JSON.stringify({ ...header, items: batch }));
  batch = [];
  size = 0;
};
for (const item of items) {
  const bytes = Buffer.byteLength(JSON.stringify(item));
  if (size + bytes > PACK_LIMIT) flush();
  batch.push(item);
  size += bytes;
}
flush();

const byKind = items.reduce((acc, i) => ((acc[i.kind] = (acc[i.kind] ?? 0) + 1), acc), {});
console.log(`Seen ${stats.seen}, kept ${stats.kept} in ${count} pack(s)`, byKind);
console.log("Dropped:", stats.dropped);
