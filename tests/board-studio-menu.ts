// board-studio-menu.ts <board.json> [--restart] — Studio menu U2, for tests/board.sh: mounts the page drawn from a board
// JSON and prints the header's Studio button text, the entries of its ▾ menu and, with --restart, the buttons of the
// Restart Studio question that "Restart Studio…" opens. One line each, `|`-joined.
import { readFileSync } from "node:fs";
import { mount, until } from "./loop/board-mount.ts";

const r = await mount(JSON.parse(readFileSync(process.argv[2]!, "utf8")), false);
const w = r.window, doc = w.document, text = (e: any) => e.textContent.trim();
const click = async (e: any) => { e.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await new Promise((x) => setTimeout(x, 40)); };
const btn: any = await until(() => r.root.querySelector(".hdr .studio-btn"));
console.log("button: " + text(btn) + " | " + btn.getAttribute("title"));
await click(await until(() => r.root.querySelector(".hdr .studio-acts .acts-btn")));
const menu: any = await until(() => r.root.querySelector(".hdr .studio-acts .amenu:not([hidden])"));
console.log("menu: " + [...menu.querySelectorAll("button,.mutedline")].map(text).join("|"));
if (process.argv.includes("--restart")) {
  await click(menu.querySelector(".studio-restart"));
  const dlg: any = await until(() => doc.querySelector("#studio-restart"));
  console.log("ask: " + [...dlg.querySelectorAll(".qfoot button")].map(text).join("|"));
}
w.happyDOM.close();
process.exit(0);
