import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const config = (await import(`${root}/bench.config.json`, { with: { type: "json" } })).default;

// matrix cells as [plugin, tailwind]
const cells = [
  ["current", "current"],
  ["patched", "current"],
  ["current", "patched"],
  ["patched", "patched"]
];

function run(command, cwd) {
  console.log(`  ${command}`);
  execSync(command, { cwd, stdio: ["ignore", "inherit", "inherit"] });
}

// packs a local package directory into a tarball. `pnpm pack` applies `publishConfig` overrides,
// which tailwind relies on to swap its src/ exports for dist/ when published. the tarball is
// renamed to include a content hash, so a rebuilt checkout produces a new spec and pnpm never
// serves a stale tarball from its cache
function packPackage(packageDir) {
  const tarballDir = resolve(root, ".cache", "tarballs");

  mkdirSync(tarballDir, { recursive: true });

  const output = execSync(`pnpm pack --pack-destination ${JSON.stringify(tarballDir)}`, { cwd: packageDir, encoding: "utf-8" });
  const tarball = output.trim().split("\n").at(-1).trim();
  const hash = createHash("sha256").update(readFileSync(tarball)).digest("hex").slice(0, 8);
  const hashedTarball = resolve(tarballDir, `${basename(tarball, ".tgz")}-${hash}.tgz`);

  renameSync(tarball, hashedTarball);

  return hashedTarball;
}

// clones a git source into .cache, checks out the ref, installs and builds it, and returns the
// package directory. object spec: { repo, ref?, path?, install?, build? }
function prepareGitSource(name, source) {
  const cloneDir = resolve(root, ".cache", "checkouts", name);
  const ref = source.ref ?? "main";

  console.log(`preparing ${name} from ${source.repo}#${ref}`);

  if(existsSync(cloneDir)){
    run("git fetch origin", cloneDir);
  } else {
    mkdirSync(resolve(root, ".cache", "checkouts"), { recursive: true });
    run(`git clone ${JSON.stringify(source.repo)} ${JSON.stringify(cloneDir)}`, root);
  }

  run(`git checkout --detach ${JSON.stringify(`origin/${ref}`)} 2>/dev/null || git checkout --detach ${JSON.stringify(ref)}`, cloneDir);

  const packageDir = source.path ? resolve(cloneDir, source.path) : cloneDir;

  run(source.install ?? "npm install", cloneDir);
  run(source.build ?? "npm run build", packageDir);

  return packageDir;
}

function hasPublishConfigExports(packageDir) {
  const packageJson = JSON.parse(readFileSync(resolve(packageDir, "package.json"), "utf-8"));

  return Boolean(packageJson.publishConfig?.exports);
}

// resolves a config spec to a dependency spec for the variant's package.json.
// - "1.2.3" — npm version, passed through
// - "link:../path" — local checkout, relative to the repo root; packed to a tarball when the
//   package relies on publishConfig overrides, linked directly otherwise
// - { repo, ref?, path?, install?, build? } — git source, cloned into .cache and built
function resolveSpec(name, spec) {
  if(typeof spec === "object"){
    return { spec: `file:${packPackage(prepareGitSource(name, spec))}` };
  }

  if(!spec.startsWith("link:")){
    return { spec };
  }

  const target = resolve(root, spec.slice("link:".length));

  if(!existsSync(target)){
    return { missing: target };
  }

  if(hasPublishConfigExports(target)){
    console.log(`packing ${name} from ${target}`);
    return { spec: `file:${packPackage(target)}` };
  }

  return { spec: `link:${target}` };
}

const specs = {
  eslintPlugin: {},
  tailwindcss: {}
};

// resolve each axis value once, not per cell — git sources are expensive to prepare
for(const [axis, values] of Object.entries(specs)){
  for(const key of ["current", "patched"]){
    values[key] = resolveSpec(`${axis}-${key}`, config[axis][key]);
  }
}

for(const [plugin, tailwind] of cells){
  const name = `${plugin}-${tailwind}`;
  const pluginSpec = specs.eslintPlugin[plugin];
  const tailwindSpec = specs.tailwindcss[tailwind];

  if(pluginSpec.missing ?? tailwindSpec.missing){
    console.warn(`skipping variant ${name}: ${pluginSpec.missing ?? tailwindSpec.missing} does not exist`);
    continue;
  }

  const directory = resolve(root, "variants", name);

  mkdirSync(directory, { recursive: true });

  writeFileSync(resolve(directory, "package.json"), `${JSON.stringify({
    name: `variant-${name}`,
    private: true,
    dependencies: {
      "eslint": "^9.0.0",
      "eslint-plugin-better-tailwindcss": pluginSpec.spec,
      "tailwindcss": tailwindSpec.spec
    }
  }, null, 2)}\n`);

  writeFileSync(resolve(directory, "styles.css"), `@import "tailwindcss";\n`);

  console.log(`variant ${name}: plugin ${pluginSpec.spec}, tailwindcss ${tailwindSpec.spec}`);
}
