import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import seedrandom from "seedrandom";

const root = resolve(import.meta.dirname, "..");
const config = (await import(`${root}/bench.config.json`, { with: { type: "json" } })).default;

const { files: FILE_COUNT, literalsPerFile: LITERALS_PER_FILE } = config.codebases;
const TOTAL = FILE_COUNT * LITERALS_PER_FILE;

// fixed seed so generated codebases are identical across machines and runs
const SEED = "better-tailwindcss-bench";

const SPACING = ["p", "px", "py", "pt", "pb", "pl", "pr", "m", "mx", "my", "mt", "mb", "ml", "mr", "gap"];
const SIZES = ["0", "1", "2", "3", "4", "5", "6", "8", "10", "12", "16"];
const UTILITIES = [
  "flex", "grid", "block", "inline-flex", "hidden", "relative", "absolute", "sticky", "isolate",
  "items-center", "items-start", "justify-center", "justify-between", "flex-col", "flex-wrap", "grow", "shrink-0",
  "text-sm", "text-base", "text-lg", "font-medium", "font-semibold", "underline", "uppercase", "truncate", "leading-6", "tracking-tight",
  "text-gray-500", "text-gray-900", "bg-white", "bg-gray-50", "bg-blue-600", "border-gray-200", "text-red-600", "bg-emerald-500",
  "border", "rounded", "rounded-lg", "rounded-full", "shadow", "shadow-sm", "ring-1",
  "w-full", "h-full", "max-w-md", "min-h-screen", "overflow-hidden", "cursor-pointer", "select-none", "transition"
];
const VARIANTS = ["", "", "", "", "hover:", "focus:", "md:", "lg:", "dark:"];

function pick(random, items) {
  return items[Math.floor(random() * items.length)];
}

function generateLiteral(random) {
  const count = 3 + Math.floor(random() * 8);
  const classes = new Set();

  while(classes.size < count){
    const variant = pick(random, VARIANTS);
    const utility = random() < 0.4
      ? `${pick(random, SPACING)}-${pick(random, SIZES)}`
      : pick(random, UTILITIES);

    classes.add(`${variant}${utility}`);
  }

  return [...classes].join(" ");
}

function generateUniqueLiteral(random, seen) {
  for(let attempt = 0; attempt < 100; attempt++){
    const literal = generateLiteral(random);

    if(!seen.has(literal)){
      seen.add(literal);
      return literal;
    }
  }

  throw new Error("failed to generate a unique literal, increase the vocabulary");
}

function generatePool(random, size) {
  const seen = new Set();

  return Array.from({ length: size }, () => generateUniqueLiteral(random, seen));
}

// repetitive: every literal comes from a pool of 10 fixed class lists. upper bound for caching.
function createRepetitiveSource(random) {
  const pool = generatePool(random, 10);

  return () => pick(random, pool);
}

// mixed: ~55% of literals repeat from a shared pool, the rest are unique. matches the shape of a
// real codebase, sampled at ~54% byte-identical repeats
function createMixedSource(random) {
  const pool = generatePool(random, Math.round(TOTAL * 0.02));
  const seen = new Set(pool);

  return () => random() < 0.55
    ? pick(random, pool)
    : generateUniqueLiteral(random, seen);
}

// unique: every literal is distinct. lower bound: zero cache hits.
function createUniqueSource(random) {
  const seen = new Set();

  return () => generateUniqueLiteral(random, seen);
}

const CODEBASES = {
  mixed: createMixedSource,
  repetitive: createRepetitiveSource,
  unique: createUniqueSource
};

for(const [name, createSource] of Object.entries(CODEBASES)){
  const random = seedrandom(SEED);
  const nextLiteral = createSource(random);
  const directory = resolve(root, "codebases", name);
  const distinct = new Set();

  rmSync(directory, { force: true, recursive: true });
  mkdirSync(directory, { recursive: true });

  for(let file = 0; file < FILE_COUNT; file++){
    const literals = Array.from({ length: LITERALS_PER_FILE }, () => nextLiteral());

    for(const literal of literals){
      distinct.add(literal);
    }

    const source = literals
      .map((literal, index) => `export const C${index} = () => <div className="${literal}">x</div>;`)
      .join("\n");

    writeFileSync(resolve(directory, `file${String(file).padStart(3, "0")}.tsx`), `${source}\n`);
  }

  console.log(`${name}: ${FILE_COUNT} files, ${TOTAL} literals, ${distinct.size} distinct (${(100 * distinct.size / TOTAL).toFixed(1)}%)`);
}
