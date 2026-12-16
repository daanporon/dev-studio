// chat-image-upload U3: the Chat panel attaches, shrinks and shows images, on the real page mounted in happy-dom
// with a stubbed fetch, createImageBitmap and canvas (no browser, no network).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount, until as pollUntil } from "./board-mount";
import { KIND_MAX, TEXT_EXTS } from "../../bin/loop/chat/files.ts";

const root = join(import.meta.dir, "../..");
const now = Math.floor(Date.now() / 1000);
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const board = {
  ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now },
  squads: [{
    label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [],
    members: [{ role: "builder", label: "builder-u6", wt: "wt-b", state: "working" }],
    units: [{ slug: "u6", state: "working", title: "Building unit", about: null, done_text: null, check_text: null, plan: null, plan_unit: null, deps: [], dependents: [], ext_deps: [],
      builder_wt: "wt-b", builder: { model_label: "m" }, tier: "std", pr: null, held: false }],
  }],
  flow: { ...empty.flow, cards: [{ key: "fixture/sq/u6", project: "fixture", squad: "sq", slug: "u6", stage: "building", needs_you: false, ask: null, stuck: false, slow: false, group: null }], merged: [] },
};
const CREW = [
  { wt: "wt-lead", label: "lead", role: "lead", unread: 0, reply_due: 0, reply_at: null },
  { wt: "wt-b", label: "builder-u6", role: "builder", unread: 0, reply_due: 0, reply_at: null },
];
const chatKey = (wt: string) => "api/chat?project=fixture&topic=sq&wt=" + encodeURIComponent(wt);
const HEX = (n: number) => n.toString(16).padStart(16, "0");

async function open(opts: { agent?: string; source?: string; turns?: any[]; sends?: any[]; file_bytes?: Record<string, number> } = {}) {
  const chat: Record<string, any> = {
    "wt-b": { agent: opts.agent ?? "claude", source: opts.source ?? "transcript", working: false, updated_at: 1, turns: opts.turns ?? [], sends: opts.sends ?? [], ...(opts.file_bytes ? { file_bytes: opts.file_bytes } : {}), crew: CREW },
    "wt-lead": { agent: "claude", source: "transcript", working: false, updated_at: 1, turns: [], sends: [], crew: CREW },
  };
  const fixtures: Record<string, any> = { [chatKey("wt-b")]: chat["wt-b"], [chatKey("wt-lead")]: chat["wt-lead"] };
  const r = await mount(board, false, fixtures);
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  w.matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
  const uploads: any[] = [], posts: any[] = [], canvases: any[] = [];
  let n = 0, refuse: string | null = null, gone: string | null = null;
  const dims: Record<string, [number, number]> = {};
  const base = w.fetch;
  let answered = 0;   // the reads of the member's chat that the page has been answered
  w.fetch = async (url: string, init?: any) => {
    const body = (b: any, status = 200) => ({ ok: status < 400, status, json: async () => b, text: async () => JSON.stringify(b) });
    if (String(url).startsWith("api/chat-file") && init?.method === "POST") {
      uploads.push({ url: String(url), type: init.headers["Content-Type"], size: init.body.size, sent: init.body });
      if (refuse) return body({ error: refuse }, 415);
      const name = new URL(String(url), "http://x/").searchParams.get("name");   // the server's D3 name, for a text file or PDF
      const id = HEX(++n) + (name ? "-" + name : ".png");
      return body({ id, url: "api/chat-file?project=fixture&topic=sq&name=" + id, bytes: init.body.size });
    }
    if (String(url) === "api/chat" && init?.method === "POST") {
      const b = JSON.parse(init.body); posts.push(b);
      if (gone) return body({ error: `${gone.endsWith(".png") ? "image" : "file"} ${gone} is gone — attach it again` }, 409);
      return body({ ok: true, id: 7 }, 202);
    }
    const res = await base(url, init);
    if (String(url).startsWith(chatKey("wt-b"))) answered++;
    return res;
  };
  w.createImageBitmap = async (f: any) => { const d = dims[f.name] ?? [100, 100]; return { width: d[0], height: d[1], close() {} }; };
  const mk = doc.createElement.bind(doc);
  doc.createElement = (t: string, o?: any) => {
    if (t !== "canvas") return mk(t, o);
    const c: any = { width: 0, height: 0, getContext: () => ({ fillRect() {}, drawImage() {}, fillStyle: "" }) };
    c.toBlob = (cb: any, type: string, q: number) => { canvases.push({ w: c.width, h: c.height, type, q }); cb(new w.Blob(["jpeg"], { type })); };
    return c;
  };
  const file = (name: string, type = "image/png", size = 10) => new w.File([new Uint8Array(size)], name, { type });
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(40); };
  const until = pollUntil;
  (await until(() => doc.getElementById("flow"))).open = true;
  await click(await until(() => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6")));
  await click(await until(() => doc.querySelector(".ud-chat")));
  await until(() => doc.querySelector(".chat-in"));
  await until(() => answered > 0);
  await new Promise((r) => setTimeout(r, 0));   // one turn of the event loop: the page draws what the read brought
  const pick = async (...fs: any[]) => {
    const inp = doc.querySelector('.chat-modal input[type="file"]');
    Object.defineProperty(inp, "files", { value: fs, configurable: true });
    inp.dispatchEvent(new w.Event("change", { bubbles: true })); await wait(80);
  };
  const paste = async (...fs: any[]) => {
    const ev = new w.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: { files: fs, items: [] } });
    doc.querySelector(".chat-in").dispatchEvent(ev); await wait(80); return ev;
  };
  // A text paste into the box, over the selection [from, to) (the caret at the end by default); `fs` ride along as files.
  const pasteText = async (text: string, sel?: [number, number], ...fs: any[]) => {
    const box = doc.querySelector(".chat-in"), v = String(box.value);
    box.selectionStart = sel ? sel[0] : v.length; box.selectionEnd = sel ? sel[1] : v.length;
    const ev = new w.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: { files: fs, items: [], getData: (t: string) => (t === "text/plain" ? text : "") } });
    box.dispatchEvent(ev); await wait(80); return ev;
  };
  const type = async (v: string) => {
    const box = doc.querySelector(".chat-in"); box.value = v; box.dispatchEvent(new w.Event("input", { bubbles: true })); await wait(40);
  };
  const drop = async (...fs: any[]) => {
    const dt = { types: ["Files"], files: fs }, mbox = doc.querySelector(".mbox.chat");
    for (const t of ["dragover", "drop"]) {
      const ev = new w.Event(t, { bubbles: true, cancelable: true }); Object.defineProperty(ev, "dataTransfer", { value: dt });
      mbox.dispatchEvent(ev); if (t === "dragover") await wait(20);
    }
    await wait(80);
  };
  const thumbs = () => [...doc.querySelectorAll(".chat-strip .chat-th")];
  return { w, doc, wait, click, until, pick, paste, pasteText, type, drop, thumbs, uploads, posts, canvases, dims, chat, file, urls: r.urls,
    refuse: (v: string | null) => { refuse = v; }, gone: (v: string | null) => { gone = v; }, close: () => w.happyDOM.close() };
}

test("the panel offers 📎, and attaching by picker, paste and drop shows four thumbnails; a fifth is refused", async () => {
  const t = await open();
  try {
    const btn = t.doc.querySelector(".chat-attach");
    expect(btn.getAttribute("aria-label")).toBe("Attach files");
    expect(btn.querySelector("svg").getAttribute("aria-hidden")).toBe("true");
    expect(btn.textContent).not.toContain("📎");
    expect(btn.getAttribute("title")).toContain("not checked for secrets");
    expect(t.doc.querySelector('.chat-modal input[type="file"]').hasAttribute("accept")).toBe(false);   // else the system dialog greys out `build.out`
    await t.pick(t.file("a.png"), t.file("b.png"));
    const ev = await t.paste(t.file("c.png"));
    expect(ev.defaultPrevented).toBe(true);
    await t.drop(t.file("d.png"));
    expect(t.thumbs().length).toBe(4);
    expect(t.uploads.map((u) => u.type)).toEqual(["image/png", "image/png", "image/png", "image/png"]);
    expect(t.uploads[0].url).toBe("api/chat-file?project=fixture&topic=sq&wt=wt-b");
    await t.pick(t.file("e.png"));
    expect(t.thumbs().length).toBe(4);
    expect(t.uploads.length).toBe(4);
    expect(t.doc.querySelector(".qfoot").textContent).toContain("Up to 4 files");
  } finally { t.close(); }
});

test("a text paste is left alone; an unlisted file uploads as text and a server refusal shows on its chip with the name", async () => {
  const t = await open();
  try {
    const ev = await t.paste();
    expect(ev.defaultPrevented).toBe(false);
    await t.drop(t.file("build.out", "", 20));
    expect(t.uploads.map((u) => [u.type, u.url.split("&name=")[1]])).toEqual([["text/plain", "build.out"]]);
    expect(t.thumbs().length).toBe(1);
    t.refuse("blob.bin: not a text file (it holds a NUL byte)");
    await t.drop(t.file("blob.bin", "application/octet-stream"));
    expect(t.uploads.length).toBe(2);
    expect(t.doc.querySelector(".chat-th.bad").textContent).toContain("blob.bin: not a text file");
  } finally { t.close(); }
});

test("a .tar.gz uploads as an archive and its chip is an archive download link; a server refusal shows on the chip", async () => {
  const t = await open();
  try {
    await t.pick(t.file("logs.tar.gz", "application/gzip", 20));
    expect(t.uploads.map((u) => [u.type, u.url.split("&name=")[1]])).toEqual([["application/octet-stream", "logs.tar.gz"]]);
    const chip = t.doc.querySelector(".chat-th .chat-file");
    expect(chip.querySelector("svg.glyph").getAttribute("data-icon")).toBe("archive");
    expect(chip.hasAttribute("download")).toBe(true);
    expect(chip.getAttribute("target")).toBeNull();
    t.refuse("fake.tgz: not an archive (no gzip header)");
    await t.drop(t.file("fake.tgz", "application/gzip"));
    expect(t.doc.querySelector(".chat-th.bad").textContent).toContain("fake.tgz: not an archive");
  } finally { t.close(); }
});

test("a .docx is refused by name with no upload; a binary with an unlisted name over the text cap says what is accepted", async () => {
  const t = await open();
  try {
    await t.pick(t.file("a.docx", "", 20), t.file("blob.bin", "", 11 * MIB), t.file("big.log", "", 11 * MIB), t.file("big.tar.gz", "", 11 * MIB));
    expect(t.uploads.length).toBe(0);
    const foot = t.doc.querySelector(".qfoot").textContent;
    expect(foot).toContain("a.docx: only pictures, text files, PDFs and archives");
    expect(foot).toContain("blob.bin: only pictures, text files, PDFs and archives (a text file is at most 10 MiB)");
    expect(foot).toContain("big.log: a text file is at most 10 MiB");
    expect(foot).toContain("big.tar.gz: an archive is at most 10 MiB");
  } finally { t.close(); }
});

test("a paste of text that fits stays in the box; one that takes the box over 2000 becomes one pasted-HHMM.txt upload and the box is unchanged", async () => {
  const t = await open();
  try {
    await t.type("draft ");
    const fits = await t.pasteText("x".repeat(100));
    expect(fits.defaultPrevented).toBe(false);
    expect(t.uploads.length).toBe(0);
    const log = "line of a log\n".repeat(400000);   // about 5 MB
    const ev = await t.pasteText(log);
    expect(ev.defaultPrevented).toBe(true);
    expect(t.uploads.length).toBe(1);
    expect(t.uploads[0].type).toBe("text/plain");
    expect(t.uploads[0].url).toMatch(/&name=pasted-\d{4}\.txt$/);
    expect(t.uploads[0].size).toBe(log.length);
    expect(t.doc.querySelector(".chat-in").value).toBe("draft ");
    expect(t.thumbs().length).toBe(1);
    expect(t.doc.querySelector(".qfoot [role=status]").textContent).toMatch(/^Pasted text is too long for the box, so it goes as a file: pasted-\d{4}\.txt/);
  } finally { t.close(); }
});

test("a paste over a selection counts the text it replaces", async () => {
  const t = await open();
  try {
    await t.type("a".repeat(1990));
    expect((await t.pasteText("b".repeat(20), [0, 1990])).defaultPrevented).toBe(false);   // replaces the 1990, fits
    expect(t.uploads.length).toBe(0);
    expect((await t.pasteText("b".repeat(20))).defaultPrevented).toBe(true);   // at the end: 2010
    expect(t.uploads.length).toBe(1);
  } finally { t.close(); }
});

test("a paste that fails to upload shows the named chip and no 'goes as a file' note; a fifth file is refused with the plain note", async () => {
  const t = await open();
  try {
    t.refuse("pasted.txt: not a text file (it holds a NUL byte)");
    await t.pasteText("x".repeat(3000));
    expect(t.doc.querySelector(".chat-th.bad").textContent).toContain("not a text file");
    expect(t.doc.querySelector(".qfoot").textContent).not.toContain("goes as a file");
    t.refuse(null);
    await t.pick(t.file("a.png"), t.file("b.png"), t.file("c.png"), t.file("d.png"));
    const before = t.uploads.length;
    await t.pasteText("x".repeat(3000));
    expect(t.uploads.length).toBe(before);
    expect(t.doc.querySelector(".qfoot").textContent).toContain("Up to 4 files");
    expect(t.doc.querySelector(".qfoot").textContent).not.toContain("goes as a file");
  } finally { t.close(); }
});

test("a paste of text plus an unlisted file keeps the text in the box and attaches the file", async () => {
  const t = await open();
  try {
    const ev = await t.pasteText("hello", undefined, t.file("build.out", "", 20));
    expect(ev.defaultPrevented).toBe(false);
    expect(t.uploads.length).toBe(1);
  } finally { t.close(); }
});

test("a big image is redrawn at 2000 px as JPEG before upload; a small one goes as it is; an unreadable one is refused on its thumbnail", async () => {
  const t = await open();
  try {
    t.dims["big.png"] = [4000, 3000]; t.dims["huge.png"] = [800, 600];
    await t.pick(t.file("big.png"), t.file("small.png"), t.file("huge.png", "image/png", 4 * 1024 * 1024));
    expect(t.canvases).toEqual([{ w: 2000, h: 1500, type: "image/jpeg", q: 0.85 }, { w: 800, h: 600, type: "image/jpeg", q: 0.85 }]);
    expect(t.uploads.map((u) => u.type).sort()).toEqual(["image/jpeg", "image/jpeg", "image/png"]);
    t.dims["heic.heic"] = [0, 0];
    await t.pick(t.file("heic.heic", "image/heic"));
    const bad = t.doc.querySelector(".chat-strip .chat-th.bad");
    expect(bad.textContent).toContain("can't read this image");
    expect(t.uploads.length).toBe(3);
    await t.click(bad.querySelector(".chat-rm"));
    expect(t.doc.querySelector(".chat-th.bad")).toBeNull();
  } finally { t.close(); }
});

const MIB = 1024 * 1024;

test("a text file or PDF over its cap is refused by name and limit with no upload; one at the cap goes up", async () => {
  // The page's caps are those of files.ts.
  const caps = /const FILE_MAX = \{ text: ([\d *]+), pdf: ([\d *]+), archive: ([\d *]+) \};/.exec(readFileSync(join(root, "web/board.html"), "utf8"))!;
  expect(caps.slice(1).map((s) => s.split("*").reduce((a, b) => a * Number(b), 1))).toEqual([KIND_MAX.text, KIND_MAX.pdf, KIND_MAX.archive]);
  const t = await open();
  try {
    await t.pick(t.file("big.pdf", "application/pdf", 11 * MIB), t.file("big.txt", "text/plain", 11 * MIB), t.file("fits.pdf", "application/pdf", 9 * MIB));
    expect(t.uploads.map((u) => u.url.split("&name=")[1])).toEqual(["fits.pdf"]);
    expect(t.thumbs().length).toBe(1);
    const foot = t.doc.querySelector(".qfoot").textContent;
    expect(foot).toContain("big.pdf: a PDF is at most 10 MiB");
    expect(foot).toContain("big.txt: a text file is at most 10 MiB");
    const ev = await t.paste(t.file("huge.log", "", 10 * MIB + 1));
    expect(ev.defaultPrevented).toBe(true);
    expect(t.doc.querySelector(".qfoot").textContent).toContain("huge.log: a text file is at most 10 MiB");
    await t.drop(t.file("edge.txt", "text/plain", 10 * MIB));
    expect(t.uploads.length).toBe(2);
  } finally { t.close(); }
});

test("a bare 413 names the kind's limit; a server's own text wins", async () => {
  const t = await open();
  try {
    const stubbed = t.w.fetch;
    t.w.fetch = async (url: string, init?: any) => String(url).startsWith("api/chat-file") && init?.method === "POST"
      ? { ok: false, status: 413, json: async () => { throw new Error("no body"); }, text: async () => "" } : stubbed(url, init);
    await t.pick(t.file("a.pdf", "application/pdf"));
    expect(t.doc.querySelector(".chat-th.bad").textContent).toContain("a PDF is at most 10 MiB");
  } finally { t.close(); }
});

test("a refusal from the server shows on the thumbnail and attaches nothing", async () => {
  const t = await open();
  try {
    t.refuse("not a png");
    await t.pick(t.file("a.png"));
    expect(t.doc.querySelector(".chat-th.bad").textContent).toContain("not a png");
    expect(t.thumbs().length).toBe(1);
    expect(t.doc.querySelectorAll(".chat-strip img").length).toBe(0);
  } finally { t.close(); }
});

test("✕ removes one, and the three survive a member switch (ids only in the draft)", async () => {
  const t = await open();
  try {
    await t.pick(t.file("a.png"), t.file("b.png"), t.file("c.png"));
    await t.click(t.thumbs()[1].querySelector(".chat-rm"));
    expect(t.thumbs().length).toBe(2);
    await t.pick(t.file("d.png"));
    expect(t.thumbs().length).toBe(3);
    const draft = JSON.parse(t.w.sessionStorage.getItem("b:chat-draft:fixture/sq/wt-b"));
    expect(draft.files.map((f: any) => Object.keys(f).sort())).toEqual([["id", "name", "url"], ["id", "name", "url"], ["id", "name", "url"]]);
    const tabs = [...t.doc.querySelectorAll('.chat-tabs [role="tab"]')];
    await t.click(tabs.find((x: any) => x.getAttribute("title") === "lead"));
    expect(t.thumbs().length).toBe(0);
    await t.click([...t.doc.querySelectorAll('.chat-tabs [role="tab"]')].find((x: any) => x.getAttribute("title") === "builder-u6"));
    expect(t.thumbs().length).toBe(3);
  } finally { t.close(); }
});

test("a send with no text posts the ids, clears the draft and shows a pending bubble with the thumbnails; the turn replaces it once", async () => {
  const t = await open();
  try {
    await t.pick(t.file("a.png"), t.file("b.png"), t.file("c.png"));
    const send = t.doc.querySelector(".qfoot .btn.pri");
    expect(send.disabled).toBe(false);
    const ids = [HEX(1) + ".png", HEX(2) + ".png", HEX(3) + ".png"];
    t.chat["wt-b"].sends = [{ id: 7, text: "", files: ids.map((name) => ({ name, url: "api/chat-file?project=fixture&topic=sq&name=" + name })), at: now, state: "queued", why: "working" }];
    await t.click(send);
    await t.until(() => t.doc.querySelector(".chat-turn.op .chat-imgs"));
    expect(t.posts).toEqual([{ project: "fixture", topic: "sq", wt: "wt-b", text: "", files: ids.sort() }].map((p) => ({ ...p, files: t.posts[0].files })));
    expect([...t.posts[0].files].sort()).toEqual(ids);
    expect(t.thumbs().length).toBe(0);
    expect(t.w.sessionStorage.getItem("b:chat-draft:fixture/sq/wt-b")).toBeNull();
    expect(t.doc.querySelectorAll(".chat-turn.op .chat-img").length).toBe(3);
    // The observer's turn arrives: images by name, same text. One bubble, the send's urls.
    t.chat["wt-b"].turns = [{ role: "user", from: "operator", text: "", at: now + 1, images: ids }];
    t.chat["wt-b"].sends[0].state = "turn started";
    await t.wait(3300);
    expect(t.doc.querySelectorAll(".chat-turn.op").length).toBe(1);
    expect(t.doc.querySelectorAll(".chat-turn.op .chat-img").length).toBe(3);
    expect([...t.doc.querySelectorAll(".chat-turn.op .chat-img")].map((i: any) => i.getAttribute("src"))).toEqual(ids.map((n) => "api/chat-file?project=fixture&topic=sq&name=" + n));
  } finally { t.close(); }
}, 15000);

test("a send clears the image-limit note together with the thumbnails", async () => {
  const t = await open();
  try {
    await t.pick(t.file("a.png"), t.file("b.png"), t.file("c.png"), t.file("d.png"));
    await t.pick(t.file("e.png"));
    expect(t.doc.querySelector(".qfoot").textContent).toContain("Up to 4 files");
    await t.click(t.doc.querySelector(".qfoot .btn.pri"));
    await t.until(() => t.posts.length === 1);
    await t.until(() => t.thumbs().length === 0);
    expect(t.doc.querySelector(".qfoot").textContent).not.toContain("Up to 4 files");
  } finally { t.close(); }
}, 15000);

test("text with images posts both; a 409 'gone' drops that thumbnail only and shows the error", async () => {
  const t = await open();
  try {
    await t.pick(t.file("a.png"), t.file("b.png"));
    const ta = t.doc.querySelector(".chat-in");
    ta.value = "look"; ta.dispatchEvent(new t.w.Event("input", { bubbles: true })); await t.wait(30);
    t.gone(HEX(1) + ".png");
    await t.click(t.doc.querySelector(".qfoot .btn.pri"));
    expect(t.posts[0].text).toBe("look");
    expect(t.posts[0].files.length).toBe(2);
    await t.until(() => t.doc.querySelector(".qfoot .err"));
    expect(t.doc.querySelector(".qfoot .err").textContent).toContain("is gone");
    expect(t.thumbs().length).toBe(1);
    expect(t.doc.querySelector(".chat-in").value).toBe("look");
  } finally { t.close(); }
});

test("Send waits while an upload runs, and a send with nothing to say or attach is disabled", async () => {
  const t = await open();
  try {
    expect(t.doc.querySelector(".qfoot .btn.pri").disabled).toBe(true);
    let release: any;
    const gate = new Promise((x) => { release = x; });
    const f = t.w.fetch;
    t.w.fetch = async (u: string, i?: any) => { if (String(u).startsWith("api/chat-file") && i?.method === "POST") await gate; return f(u, i); };
    await t.pick(t.file("a.png"));
    expect(t.doc.querySelector(".chat-th .spin")).not.toBeNull();
    expect(t.doc.querySelector(".qfoot .btn.pri").disabled).toBe(true);
    release(); await t.until(() => t.thumbs().length === 1 && !t.doc.querySelector(".chat-th .spin"));
    expect(t.doc.querySelector(".qfoot .btn.pri").disabled).toBe(false);
  } finally { t.close(); }
});

test("an old bubble whose file was pruned says image removed; a native attachment is a muted chip; a turn alone builds its url from the name", async () => {
  const name = HEX(9) + ".png";
  const t = await open({ turns: [{ role: "user", from: "operator", text: "look", at: now - 5, images: [name, null] }] });
  try {
    const imgs = await t.until(() => { const l = [...t.doc.querySelectorAll(".chat-turn.op .chat-img")]; return l.length && l; }) as any[];
    expect(imgs.map((i: any) => i.getAttribute("src"))).toEqual(["api/chat-file?project=fixture&topic=sq&name=" + name]);
    expect(t.doc.querySelector(".chat-turn.op .chat-imgchip").textContent).toBe("image");
    imgs[0].dispatchEvent(new t.w.Event("error"));
    await t.until(() => t.doc.querySelector(".chat-turn.op")?.textContent.includes("image removed"));
    expect(t.doc.querySelector(".chat-turn.op a")).toBeNull();
  } finally { t.close(); }
});

test("a click on a bubble image opens the full file in a new tab", async () => {
  const name = HEX(9) + ".png";
  const t = await open({ turns: [{ role: "user", from: "operator", text: "look", at: now - 5, images: [name] }] });
  try {
    const a = await t.until(() => t.doc.querySelector(".chat-turn.op a"));
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toContain("noopener");
    expect(a.getAttribute("href")).toBe("api/chat-file?project=fixture&topic=sq&name=" + name);
  } finally { t.close(); }
});

test("a Muse member, or a screen-tail chat, warns that it may not see images; a Claude transcript does not", async () => {
  for (const [o, warn] of [[{ agent: "muse", source: "screen" }, true], [{ agent: "codex", source: "screen" }, true], [{}, false]] as const) {
    const t = await open(o);
    try {
      const has = (t.doc.querySelector(".qfoot .chat-note")?.textContent ?? "").includes("may not see images");
      expect(has).toBe(warn);
    } finally { t.close(); }
  }
});

test("a text file and a PDF go up as they are under their own names, and show as chips with name and size", async () => {
  const t = await open();
  try {
    // The browser's own type is often empty or wrong for these: the extension decides.
    await t.pick(t.file("notes.md", "", 2048), t.file("Report.PDF", "", 3 * 1024 * 1024), t.file("a.ts", "video/mp2t", 5), t.file("a.png"));
    const byName = (n: string) => t.uploads.find((u) => new URL(u.url, "http://x/").searchParams.get("name") === n);
    expect(byName("notes.md").type).toBe("text/plain");
    expect(byName("notes.md").sent.name).toBe("notes.md");   // the file itself, not a redrawn blob
    expect(byName("notes.md").size).toBe(2048);
    expect(byName("Report.PDF").type).toBe("application/pdf");
    expect(byName("a.ts").type).toBe("text/plain");
    expect(t.uploads.filter((u) => u.type === "image/png").map((u) => u.url)).toEqual(["api/chat-file?project=fixture&topic=sq&wt=wt-b"]);
    expect(t.canvases).toEqual([]);
    const chips = [...t.doc.querySelectorAll(".chat-strip .chat-doc")];
    expect(chips.map((c: any) => [c.querySelector(".chat-fname").textContent, c.querySelector(".chat-fsize").textContent]).sort())
      .toEqual([["Report.PDF", "3 MB"], ["a.ts", "5 B"], ["notes.md", "2 KB"]]);
    const link = (n: string) => [...t.doc.querySelectorAll(".chat-strip a.chat-file")].find((a: any) => a.textContent.includes(n)) as any;
    expect(link("notes.md").getAttribute("target")).toBe("_blank");
    expect(link("notes.md").getAttribute("download")).toBeNull();
    expect(link("Report.PDF").getAttribute("download")).toBe("Report.PDF");
    expect(t.doc.querySelector(".chat-pdfnote")).toBeNull();   // a Claude member reads PDFs
    expect(t.doc.querySelectorAll(".chat-strip img").length).toBe(1);
    const ids = JSON.parse(t.w.sessionStorage.getItem("b:chat-draft:fixture/sq/wt-b")).files.map((f: any) => f.id);
    await t.click(t.doc.querySelector(".chat-send"));
    expect(t.posts[0].files).toEqual(ids);
    expect(t.thumbs().length).toBe(0);
  } finally { t.close(); }
});

test("a PDF's chip warns on a Codex, Muse or screen-only member, never a text file's", async () => {
  for (const opts of [{ agent: "codex" }, { agent: "muse" }, { source: "screen" }]) {
    const t = await open(opts);
    try {
      await t.pick(t.file("notes.md", ""));
      expect(t.doc.querySelector(".chat-pdfnote")).toBeNull();
      await t.pick(t.file("report.pdf", ""));
      const notes = [...t.doc.querySelectorAll(".chat-pdfnote")] as any[];
      expect(notes.map((n) => n.textContent)).toEqual(["this member may not read PDFs"]);
      expect(notes[0].closest(".chat-doc").textContent).toContain("report.pdf");
    } finally { t.close(); }
  }
});

test("a 409 for a gone file drops its chip and keeps the rest", async () => {
  const t = await open();
  try {
    await t.pick(t.file("x.md", ""), t.file("a.png"));
    t.gone(JSON.parse(t.w.sessionStorage.getItem("b:chat-draft:fixture/sq/wt-b")).files.find((f: any) => f.name === "x.md").id);
    await t.click(t.doc.querySelector(".chat-send"));
    await t.until(() => t.doc.querySelector(".qfoot").textContent.includes("is gone"));
    expect(t.thumbs().length).toBe(1);
    expect(t.doc.querySelector(".chat-strip .chat-doc")).toBeNull();
  } finally { t.close(); }
});

test("turns and pending sends show their files as chips next to the pictures", async () => {
  const doc1 = HEX(11) + "-notes.md", pdf = HEX(12) + "-report.pdf", pic = HEX(13) + ".png";
  const url = (n: string) => "api/chat-file?project=fixture&topic=sq&name=" + n;
  const t = await open({
    turns: [{ role: "user", from: "operator", text: "read these", at: now - 60, files: [doc1, null], images: [pic] }],
    sends: [{ id: 3, text: "and this", state: "queued", at: now, files: [{ name: pdf, kind: "pdf", url: url(pdf) }, { name: pic, kind: "image", url: url(pic) }] }],
  });
  try {
    const bubbles = await t.until(() => { const b = [...t.doc.querySelectorAll(".chat-turn.op .bubble")]; return b.length === 2 && b; }) as any[];
    const [turn, send] = bubbles;
    expect([...turn.querySelectorAll(".chat-fname")].map((e: any) => e.textContent)).toEqual(["notes.md"]);
    expect(turn.querySelector("a.chat-file").getAttribute("href")).toBe(url(doc1));
    expect([...turn.querySelectorAll(".chat-imgchip")].map((e: any) => e.textContent)).toEqual(["file"]);
    expect(turn.querySelectorAll("img.chat-img").length).toBe(1);
    expect([...send.querySelectorAll(".chat-fname")].map((e: any) => e.textContent)).toEqual(["report.pdf"]);
    expect([...send.querySelectorAll("img.chat-img")].map((e: any) => e.getAttribute("src"))).toEqual([url(pic)]);
  } finally { t.close(); }
});

test("a reloaded chat shows each sent file's size from the board data, and none for a file that is gone", async () => {
  const doc1 = HEX(21) + "-notes.md", pdf = HEX(22) + "-report.pdf", gone = HEX(23) + "-old.md";
  const url = (n: string) => "api/chat-file?project=fixture&topic=sq&name=" + n;
  const t = await open({
    turns: [{ role: "user", from: "operator", text: "read these", at: now - 60, files: [doc1, gone] }],
    sends: [{ id: 3, text: "and this", state: "queued", at: now, files: [{ name: pdf, kind: "pdf", bytes: 70, url: url(pdf) }] }],
    file_bytes: { [doc1]: 70 },
  });
  try {
    const bubbles = await t.until(() => { const b = [...t.doc.querySelectorAll(".chat-turn.op .bubble")]; return b.length === 2 && b; }) as any[];
    const [turn, send] = bubbles;
    expect([...turn.querySelectorAll("a.chat-file")].map((a: any) => [a.querySelector(".chat-fname").textContent, a.querySelector(".chat-fsize")?.textContent ?? null])).toEqual([["notes.md", "70 B"], ["old.md", null]]);
    expect([...send.querySelectorAll(".chat-fsize")].map((e: any) => e.textContent)).toEqual(["70 B"]);
  } finally { t.close(); }
});
