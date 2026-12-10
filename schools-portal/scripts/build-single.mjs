// يبني ملف Worker واحدا (dist/worker-single.js) فيه الواجهة مضمّنة،
// للصق مباشرة في محرر Cloudflare على الويب عند تعذر استخدام wrangler deploy.
// الاستخدام: node scripts/build-single.mjs [--no-ai]
import { build } from "esbuild";
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, extname } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png" };
const assets = {};
for (const name of readdirSync(join(root, "public"))) {
  const type = types[extname(name)];
  if (!type) continue;
  const buf = readFileSync(join(root, "public", name));
  assets["/" + name] = type.startsWith("image/") ? { type, b64: buf.toString("base64") } : { type, text: buf.toString("utf8") };
}
mkdirSync(join(root, "dist"), { recursive: true });
writeFileSync(join(root, "dist", "assets.js"), `export const ASSETS = ${JSON.stringify(assets)};\n`);
writeFileSync(join(root, "dist", "entry.js"), `
import app from "../src/worker.js";
import { ASSETS } from "./assets.js";
function serve(request) {
  const path = new URL(request.url).pathname;
  const a = ASSETS[path] || ASSETS[path + ".html"] || ASSETS["/index.html"];
  const body = a.b64 ? Uint8Array.from(atob(a.b64), (c) => c.charCodeAt(0)) : a.text;
  const cache = a.type.startsWith("text/html") ? "no-cache" : "public, max-age=3600";
  return new Response(body, { headers: { "content-type": a.type, "cache-control": cache } });
}
export default { fetch: (request, env, ctx) => app.fetch(request, { ...env, ASSETS: { fetch: serve } }, ctx) };
`);
const noAi = process.argv.includes("--no-ai");
if (noAi) writeFileSync(join(root, "dist", "sdk-stub.js"), "export default class Anthropic { constructor() { throw new Error('AI disabled in this build'); } }\n");
await build({
  entryPoints: [join(root, "dist", "entry.js")],
  bundle: true, format: "esm", platform: "neutral", target: "es2022", minify: true, legalComments: "none",
  outfile: join(root, "dist", "worker-single.js"),
  alias: noAi ? { "@anthropic-ai/sdk": join(root, "dist", "sdk-stub.js") } : {},
  conditions: ["workerd", "worker", "browser"], mainFields: ["module", "main"],
});
console.log("built dist/worker-single.js" + (noAi ? " (no AI)" : ""));
