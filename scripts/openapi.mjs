// Gera docs/openapi.json: sobe o Worker local com o próprio Wrangler, lê /openapi.json e grava.
// O CI confere que o arquivo bate com o código e compara com a main para pegar mudança que quebra a API.
import { writeFileSync } from "node:fs";
import { unstable_startWorker } from "wrangler";

const worker = await unstable_startWorker({ config: "wrangler.jsonc", dev: { inspector: false, server: { port: 0 }, logLevel: "error" } });
try {
  const res = await worker.fetch("http://localhost/openapi.json");
  if (!res.ok) throw new Error(`/openapi.json respondeu ${res.status}`);
  const doc = await res.json();
  writeFileSync("docs/openapi.json", `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`docs/openapi.json: ${Object.keys(doc.paths).length} rotas`);
} finally {
  await worker.dispose();
}
