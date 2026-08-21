// lints one codebase with one variant's eslint + plugin + tailwindcss and reports timings as json.
// runs in its own process so every invocation is a cold run, the way ci and one-shot lints pay it:
// worker spawn, tailwind lookup tables, empty caches. variants cannot leak state into each other.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [variantDir, codebaseDir] = process.argv.slice(2);

const root = resolve(import.meta.dirname, "..");
const config = (await import(`${root}/bench.config.json`, { with: { type: "json" } })).default;

const require = createRequire(resolve(variantDir, "package.json"));
const { Linter } = require("eslint");
const plugin = (await import(pathToFileURL(require.resolve("eslint-plugin-better-tailwindcss")))).default;

const languageOptions = {
  ecmaVersion: "latest",
  parserOptions: { ecmaFeatures: { jsx: true } },
  sourceType: "module"
};

const baselineConfig = {
  files: ["**/*.tsx"],
  languageOptions,
  rules: {}
};

const lintConfig = {
  files: ["**/*.tsx"],
  languageOptions,
  plugins: { "better-tailwindcss": plugin },
  rules: Object.fromEntries(config.rules.map(rule => [`better-tailwindcss/${rule}`, "warn"])),
  settings: { "better-tailwindcss": { entryPoint: resolve(variantDir, "styles.css") } }
};

const linter = new Linter({ cwd: variantDir });

const files = readdirSync(codebaseDir)
  .filter(file => file.endsWith(".tsx"))
  .sort()
  .map(file => ({
    code: readFileSync(resolve(codebaseDir, file), "utf-8"),
    filename: resolve(variantDir, "src", file)
  }));

function lintAll(activeConfig) {
  let messages = 0;

  const start = performance.now();

  for(const { code, filename } of files){
    messages += linter.verify(code, activeConfig, { filename }).length;
  }

  return { messages, ms: performance.now() - start };
}

// parse-only pass first: same parser work, no plugin, so nothing is warmed up for the cold pass
const baseline = lintAll(baselineConfig);
const cold = lintAll(lintConfig);

console.log(JSON.stringify({
  baselineMs: baseline.ms,
  files: files.length,
  messages: cold.messages,
  netMs: cold.ms - baseline.ms,
  totalMs: cold.ms
}));
