import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

const { values: options } = parseArgs({
  options: {
    runs: { default: "1", short: "r", type: "string" }
  }
});

const runs = Number(options.runs);

// keep the matrix in a stable order: plugin axis first, then tailwind axis
const VARIANT_ORDER = ["current-current", "patched-current", "current-patched", "patched-patched"];

// variant directories are named `<plugin>-<tailwind>`, which reads ambiguously in a table header.
// label both axes explicitly: epbt = eslint-plugin-better-tailwindcss, tw = tailwindcss
function labelParts(variant) {
  const [plugin, tailwind] = variant.split("-");

  return [`epbt-${plugin === "patched" ? "patched" : "now"}`, `tw-${tailwind === "patched" ? "patched" : "now"}`];
}

function label(variant) {
  return labelParts(variant).join(" ");
}

const variants = VARIANT_ORDER.filter(name => existsSync(resolve(root, "variants", name, "node_modules")));
const codebases = existsSync(resolve(root, "codebases"))
  ? readdirSync(resolve(root, "codebases")).sort()
  : [];

if(variants.length === 0){
  console.error("no installed variants found, run `pnpm setup` first");
  process.exit(1);
}

if(codebases.length === 0){
  console.error("no codebases found, run `pnpm generate` first");
  process.exit(1);
}

console.log(`variants: ${variants.map(label).join(", ")}`);
console.log(`codebases: ${codebases.join(", ")}`);
console.log(`runs per cell: ${runs}\n`);

function median(numbers) {
  const sorted = numbers.toSorted((a, b) => a - b);

  return sorted[Math.floor(sorted.length / 2)];
}

const results = {};

for(const codebase of codebases){
  results[codebase] = {};

  for(const variant of variants){
    const samples = [];

    for(let run = 0; run < runs; run++){
      const child = spawnSync(process.execPath, [
        resolve(import.meta.dirname, "run-lint.mjs"),
        resolve(root, "variants", variant),
        resolve(root, "codebases", codebase)
      ], { encoding: "utf-8" });

      if(child.status !== 0){
        console.error(`${codebase} × ${variant} failed:\n${child.stderr}`);
        process.exit(1);
      }

      samples.push(JSON.parse(child.stdout));
    }

    results[codebase][variant] = {
      baselineMs: median(samples.map(sample => sample.baselineMs)),
      messages: samples[0].messages,
      netMs: median(samples.map(sample => sample.netMs)),
      totalMs: median(samples.map(sample => sample.totalMs))
    };

    const cell = results[codebase][variant];

    console.log(`${codebase} × ${label(variant)}: total ${Math.round(cell.totalMs)} ms, plugin ${Math.round(cell.netMs)} ms, parse ${Math.round(cell.baselineMs)} ms, ${cell.messages} messages`);
  }

  console.log("");
}

function renderTable(title, getValue) {
  const width = Math.max(...variants.flatMap(labelParts).map(part => part.length), 11) + 3;
  const rows = [
    `${title}`,
    `${"".padEnd(12)}${variants.map(variant => labelParts(variant)[0].padStart(width)).join("")}`,
    `${"".padEnd(12)}${variants.map(variant => labelParts(variant)[1].padStart(width)).join("")}`
  ];

  for(const codebase of codebases){
    const baseline = getValue(results[codebase][variants[0]]);
    const cells = variants.map(variant => {
      const value = getValue(results[codebase][variant]);
      const delta = variant === variants[0] ? "" : ` (${(100 * (value - baseline) / baseline).toFixed(0)}%)`;

      return `${Math.round(value)}${delta}`.padStart(width);
    });

    rows.push(`${codebase.padEnd(12)}${cells.join("")}`);
  }

  return rows.join("\n");
}

console.log(`${renderTable("plugin cost (ms, cold run net of parse baseline)", cell => cell.netMs)}\n`);
console.log(`${renderTable("total (ms, cold run incl. parse, worker spawn, tailwind tables)", cell => cell.totalMs)}\n`);
console.log(renderTable("messages (sanity: should match across variants of the same tailwind)", cell => cell.messages));

mkdirSync(resolve(root, "results"), { recursive: true });

const timestamp = new Date().toISOString().replaceAll(":", "-").slice(0, 19);

writeFileSync(resolve(root, "results", `${timestamp}.json`), `${JSON.stringify({ codebases, results, runs, variants }, null, 2)}\n`);

console.log(`\nsaved to results/${timestamp}.json`);
