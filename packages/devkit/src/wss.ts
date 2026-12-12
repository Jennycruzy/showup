// Opens the public secure web socket of the LSP with the operator token and reports what it answers.
//   tsx src/wss.ts [url] <operator-token-file>
import { readFileSync } from "node:fs";
import WebSocket from "ws";

const [url = "wss://showup.38-49-216-59.sslip.io/lsp/ws", tokenFile] = process.argv.slice(2);
if (!tokenFile) {
  console.error("usage: wss.ts [url] <operator-token-file>");
  process.exit(2);
}
const ws = new WebSocket(url, { headers: { authorization: `Bearer ${readFileSync(tokenFile, "utf8").trim()}` } });
const done = (text: string) => {
  console.log(text);
  process.exit(0);
};
ws.on("open", () => done(`open ${url}`));
ws.on("unexpected-response", (_req, res) => done(`refused with HTTP ${res.statusCode}`));
ws.on("error", (error) => done(`error ${error.message}`));
setTimeout(() => done("no answer in 8 s"), 8000);
