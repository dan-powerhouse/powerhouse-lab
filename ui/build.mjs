// Gera src/ui/view.gen.ts: um único HTML (CSS + JS embutidos), sem CDN, para MCP Apps.
// Rodar: npm run build:ui  (o resultado vai commitado; o deploy não precisa rodar isto).
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const here = new URL(".", import.meta.url);

// O zod (dependência do SDK) traz traduções de mensagens para ~50 idiomas; a tela não usa nenhuma.
const onlyEnglishZod = {
  name: "only-english-zod",
  setup(b) {
    b.onResolve({ filter: /locales\/index\.js$/ }, (a) =>
      a.importer.includes("/zod/") ? { path: new URL(a.path, `file://${a.importer}`).pathname, namespace: "zod-locales" } : undefined);
    b.onLoad({ filter: /.*/, namespace: "zod-locales" }, (a) => ({
      contents: `export { default as en } from "./en.js";`, loader: "js", resolveDir: a.path.replace(/\/index\.js$/, ""),
    }));
  },
};
const js = (await build({
  entryPoints: [new URL("app.ts", here).pathname],
  bundle: true, minify: true, format: "esm", target: "es2022", write: false, legalComments: "none", plugins: [onlyEnglishZod], loader: { ".svg": "text" },
})).outputFiles[0].text.replaceAll("</script", "<\\/script");
const css = (await build({
  entryPoints: [new URL("style.css", here).pathname], bundle: true, minify: true, write: false, loader: { ".css": "css" },
})).outputFiles[0].text;

const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Powerhouse Lab</title><style>${css}</style></head><body><main id="root" aria-live="polite"></main><script type="module">${js}</script></body></html>`;
const version = createHash("sha256").update(html).digest("hex").slice(0, 10);
writeFileSync(new URL("../src/ui/view.gen.ts", here),
  `// GERADO por ui/build.mjs a partir de ui/app.ts e ui/style.css — não edite à mão.\n` +
  `export const VIEW_VERSION = ${JSON.stringify(version)};\nexport const VIEW_HTML = ${JSON.stringify(html)};\n`);
console.log(`view ${version}: ${(html.length / 1024).toFixed(1)} KB`);
