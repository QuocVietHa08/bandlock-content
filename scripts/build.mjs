// Validates every pack in packs/ and writes manifest.json.
//   node scripts/build.mjs          validate, then rewrite manifest.json (version bumps when a pack changed)
//   node scripts/build.mjs --check  validate, and fail if manifest.json is out of date (used by CI)
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");
const errors = [];
const fail = (where, message) => errors.push(`${where}: ${message}`);
const text = (value) => typeof value === "string" && value.trim().length > 0;
const band = (value) => typeof value === "number" && value >= 4 && value <= 9 && Number.isInteger(value * 2);
const strings = (value) => Array.isArray(value) && value.every(text);

const seen = new Map();
function claim(id, where) {
  if (!text(id)) return fail(where, "missing id");
  if (seen.has(id)) fail(where, `duplicate id "${id}" (also in ${seen.get(id)})`);
  seen.set(id, where);
}

function validateItems(pack, file) {
  if (!strings(pack.skills) || pack.skills.length === 0) fail(file, "skills must be a list of names");
  if (!pack.kinds || typeof pack.kinds !== "object") fail(file, "kinds must map kind → skill");
  if (!Array.isArray(pack.items) || pack.items.length === 0) return fail(file, "items must be a non-empty list");
  for (const [kind, skill] of Object.entries(pack.kinds ?? {})) {
    if (!pack.skills?.includes(skill)) fail(file, `kind "${kind}" uses unknown skill "${skill}"`);
  }
  pack.items.forEach((item, index) => {
    const where = `${file} items[${index}] ${item?.id ?? ""}`.trim();
    claim(item?.id, where);
    if (!pack.skills?.includes(item.skill)) fail(where, `unknown skill "${item.skill}"`);
    if (pack.kinds?.[item.kind] !== item.skill) fail(where, `kind "${item.kind}" is not listed for skill "${item.skill}"`);
    if (!band(item.band)) fail(where, "band must be 4–9 in steps of 0.5");
    if (!text(item.topic)) fail(where, "missing topic");
    if (!text(item.prompt)) fail(where, "missing prompt");
    if (item.passage !== undefined && item.passage !== null && !text(item.passage)) fail(where, "passage is empty");
    if (!strings(item.choices) || item.choices.length < 2 || item.choices.length > 6) {
      fail(where, "choices must be 2–6 non-empty strings");
    } else if (new Set(item.choices.map((c) => c.trim().toLowerCase())).size !== item.choices.length) {
      fail(where, "choices repeat");
    }
    if (!Number.isInteger(item.answer) || item.answer < 0 || item.answer >= (item.choices?.length ?? 0)) {
      fail(where, "answer must index into choices");
    }
    if (!text(item.explanation)) fail(where, "missing explanation");
  });
  return pack.items.length;
}

function validateTasks(pack, file) {
  const writing = pack.writing ?? [];
  const speaking = pack.speaking ?? [];
  if (!Array.isArray(writing) || !Array.isArray(speaking)) return fail(file, "writing and speaking must be lists");
  if (writing.length + speaking.length === 0) return fail(file, "no tasks");
  writing.forEach((task, index) => {
    const where = `${file} writing[${index}] ${task?.id ?? ""}`.trim();
    claim(task?.id, where);
    for (const key of ["kind", "topic", "instruction", "source", "model"]) if (!text(task[key])) fail(where, `missing ${key}`);
    if (!band(task.band)) fail(where, "band must be 4–9 in steps of 0.5");
    if (!Number.isInteger(task.minWords) || task.minWords < 1) fail(where, "minWords must be a positive whole number");
    if (!strings(task.tips)) fail(where, "tips must be a list of strings");
  });
  speaking.forEach((task, index) => {
    const where = `${file} speaking[${index}] ${task?.id ?? ""}`.trim();
    claim(task?.id, where);
    if (![1, 2, 3].includes(task.part)) fail(where, "part must be 1, 2 or 3");
    if (!band(task.band)) fail(where, "band must be 4–9 in steps of 0.5");
    for (const key of ["topic", "question"]) if (!text(task[key])) fail(where, `missing ${key}`);
    if (!strings(task.ideas)) fail(where, "ideas must be a list of strings");
    if (!strings(task.phrases)) fail(where, "phrases must be a list of strings");
  });
  return writing.length + speaking.length;
}

const packs = [];
for (const name of readdirSync(join(root, "packs")).filter((n) => n.endsWith(".json")).sort()) {
  const path = `packs/${name}`;
  const bytes = readFileSync(join(root, path));
  let pack;
  try {
    pack = JSON.parse(bytes);
  } catch (error) {
    fail(path, `not valid JSON (${error.message})`);
    continue;
  }
  const type = "items" in pack ? "items" : "writing" in pack || "speaking" in pack ? "tasks" : null;
  if (!type) {
    fail(path, "unknown pack type (expected items, or writing/speaking)");
    continue;
  }
  const count = type === "items" ? validateItems(pack, path) : validateTasks(pack, path);
  packs.push({
    id: name.replace(/\.json$/, ""),
    type,
    path,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
    count: count ?? 0,
  });
}

if (errors.length) {
  console.error(`✗ ${errors.length} problem(s):\n  ${errors.join("\n  ")}`);
  process.exit(1);
}

const manifestPath = join(root, "manifest.json");
const previous = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : null;
const fingerprint = (list) => JSON.stringify((list ?? []).map(({ id, type, path, sha256 }) => [id, type, path, sha256]));
const changed = fingerprint(previous?.packs) !== fingerprint(packs);

if (check) {
  if (changed) {
    console.error("✗ manifest.json is out of date. Run: node scripts/build.mjs");
    process.exit(1);
  }
  console.log(`✓ ${packs.length} packs valid, manifest up to date (version ${previous.version})`);
  process.exit(0);
}

const manifest = {
  format: 1,
  version: changed ? (previous?.version ?? 0) + 1 : previous.version,
  updated: changed ? new Date().toISOString() : previous.updated,
  packs,
};
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
const total = packs.reduce((sum, p) => sum + p.count, 0);
console.log(`✓ ${packs.length} packs, ${total} questions/tasks, manifest version ${manifest.version}${changed ? " (bumped)" : ""}`);
