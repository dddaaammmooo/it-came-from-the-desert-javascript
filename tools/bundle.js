// tools/bundle.js: packages the entire standalone game (index.html, all JS modules, data/*.js, assets/*,
// and the AudioWorklet + Sonix driver) into a single self-contained game.html file that can be opened
// directly via file:// with no server.
//   node tools/bundle.js [out.html]     (npm run bundle)
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.resolve(ROOT, process.argv[2] || "game.html");
const PREFIX = "@icftd/";

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function walkJs(dir, out = []) {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return out;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(rel, out);
    else if (entry.isFile() && entry.name.endsWith(".js")) out.push(rel);
  }
  return out;
}

/** Rewrite relative static/dynamic imports in a JS module to @icftd/<posix-path>. */
function rewriteImports(src, relPath) {
  const dir = path.posix.dirname(relPath);
  const resolveRel = (spec) => {
    if (!spec.startsWith("./") && !spec.startsWith("../")) return spec;
    const joined = path.posix.normalize(path.posix.join(dir, spec));
    return PREFIX + joined;
  };
  // Static: import ... from "...", export ... from "...", import "..."
  let out = src.replace(
    /(\b(?:import|export)\b[^"'`\n]*?\bfrom\s*|\bimport\s*)(["'])(\.\.?\/[^"']+)\2/g,
    (_, lead, q, spec) => `${lead}${q}${resolveRel(spec)}${q}`
  );
  return out;
}

/** Build the self-contained AudioWorklet source (sonix-core.js + audio-worklet.js inlined). */
function buildWorkletSource() {
  const sonix = fs.readFileSync(path.join(ROOT, "runtime/engine/sonix-core.js"), "utf8")
    .replace(/export\s+function\s+makeSonixCore\b/, "function makeSonixCore");
  const worklet = fs.readFileSync(path.join(ROOT, "runtime/engine/audio-worklet.js"), "utf8")
    .replace(/^import\s+\{[^}]*\}\s+from\s+["']\.\/sonix-core\.js["'];?\s*$/m, "");
  return `${sonix}\n\n${worklet}`;
}

function patchModule(relPath, src) {
  if (relPath === "runtime/engine/audio.js") {
    return src.replace(
      'await ctx.audioWorklet.addModule(new URL("./audio-worklet.js", import.meta.url).href);',
      'await ctx.audioWorklet.addModule(globalThis.__BUNDLE_WORKLET__);'
    );
  }
  if (relPath === "lib/store/index.js") {
    return src
      .replace(
        'const base = new URL(opts.base || "../../", import.meta.url);',
        'const base = null;'
      )
      .replace(
        'const manifest = await import(new URL("data/manifest.js", base).href);',
        'const manifest = await import("@icftd/data/manifest.js");'
      )
      .replace(
        `    const res = await fetch(new URL(rel, base));\n    if (!res.ok) throw new Error(\`store: \${rel}: HTTP \${res.status}\`);\n    const bytes = new Uint8Array(await res.arrayBuffer());`,
        `    const b64 = globalThis.__BUNDLE_ASSETS__[rel];\n    if (!b64) throw new Error(\`store: \${rel}: missing from bundle\`);\n    const bin = atob(b64), bytes = new Uint8Array(bin.length);\n    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);`
      )
      .replace(
        'const [builder, data] = await Promise.all([import(`./${kind}.js`), import(new URL(`data/${kind}.js`, base).href)]);',
        'const [builder, data] = await Promise.all([import(`@icftd/lib/store/${kind}.js`), import(`@icftd/data/${kind}.js`)]);'
      );
  }
  return src;
}

if (!fs.existsSync(path.join(ROOT, "data/manifest.js"))) {
  console.error("bundle: data/manifest.js not found. Run  npm run extract  first.");
  process.exit(1);
}

// 1. Collect all JS modules needed in the browser.
const moduleFiles = [
  "main.js",
  ...walkJs("runtime").filter((p) => p !== "runtime/engine/audio-worklet.js" && p !== "runtime/engine/sonix-core.js"),
  ...walkJs("os"),
  ...walkJs("src"),
  ...walkJs("lib").filter((p) => p !== "lib/store/node.js"),
  ...walkJs("data"),
];

const imports = {};
for (const rel of moduleFiles) {
  const raw = fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
  const patched = patchModule(rel, raw);
  const rewritten = rewriteImports(patched, rel);
  imports[PREFIX + rel] = "data:text/javascript;base64," + Buffer.from(rewritten, "utf8").toString("base64");
}

// 2. Collect all extracted assets (PNG / WAV) as base64.
const manifestMod = await import(new URL("../data/manifest.js", import.meta.url).href);
const assets = {};
for (const rel of manifestMod.ASSETS) {
  assets[rel] = fs.readFileSync(path.join(ROOT, rel)).toString("base64");
}

// 3. Inline the AudioWorklet source as a data: URL (works on file:// where blob:null is blocked).
const workletUrl = "data:text/javascript;base64," + Buffer.from(buildWorkletSource(), "utf8").toString("base64");

// 4. Assemble the single-file HTML from index.html.
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const safeJson = (obj) => JSON.stringify(obj).replace(/<\//g, "<\\/");

const injection = [
  `<script type="importmap">${safeJson({ imports })}</script>`,
  `<script>`,
  `globalThis.__BUNDLE_WORKLET__ = ${safeJson(workletUrl)};`,
  `globalThis.__BUNDLE_ASSETS__ = ${safeJson(assets)};`,
  `</script>`,
  `<script type="module">import "${PREFIX}main.js";</script>`,
].join("\n");

const bundled = html.replace(/<script\s+type="module"\s+src="main\.js"><\/script>/, () => injection);
if (bundled === html) {
  console.error("bundle: could not find <script type=\"module\" src=\"main.js\"></script> in index.html");
  process.exit(1);
}

fs.writeFileSync(OUT, bundled, "utf8");
const mb = (fs.statSync(OUT).size / (1024 * 1024)).toFixed(2);
console.log(`bundle: ${moduleFiles.length} modules, ${manifestMod.ASSETS.length} assets -> ${toPosix(path.relative(ROOT, OUT))} (${mb} MB)`);
