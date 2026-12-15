// terminal.js — the web terminal page, laptop layout (plan KTD6, KTD8, KTD9). It speaks the holder's protocol
// (bin/term/protocol.ts) through the board's relay: binary frames are terminal bytes, text frames JSON controls.
//
// An attach is a take-over (the tab's first open, Start, Use here: `?start=1`, the board may start a session) or a
// resume (a reload or an automatic reconnect: the attach id this tab last held, from sessionStorage; never starts a
// session). A kicked tab stays put and offers Use here; an ended session offers Start. While no attach holds, a strip
// says why ("Starting…", "Connecting…", "Reconnecting…"), the old screen is greyed and typing sends nothing.

// The phone's key row as bytes: a pure table, so tests/loop/terminal-keys.test.ts can run it without a page. Arrows send
// ESC [ X in the normal cursor mode and ESC O X in application cursor mode (what a full-screen program asks for with DECCKM).
var dsTermKeys = (function () {
  var ARROWS = { up: "A", down: "B", right: "C", left: "D" };
  // Ctrl plus one character: a letter is its code minus 96 (c is 0x03); the few punctuation marks the shell knows follow.
  function ctrlByte(ch) {
    if (typeof ch !== "string" || ch.length !== 1) return null;
    var c = ch.charCodeAt(0);
    if (c >= 97 && c <= 122) return String.fromCharCode(c - 96);
    if (c >= 65 && c <= 90) return String.fromCharCode(c - 64);
    if (ch === "@" || ch === " ") return "\x00";
    if (ch === "[") return "\x1b";
    if (ch === "\\") return "\x1c";
    if (ch === "]") return "\x1d";
    if (ch === "^") return "\x1e";
    if (ch === "_") return "\x1f";
    if (ch === "?") return "\x7f";
    return null;
  }
  // The bytes of a named key (esc, tab, up, down, left, right), or null for any other name.
  function keyBytes(name, appCursor) {
    if (name === "esc") return "\x1b";
    if (name === "tab") return "\t";
    if (ARROWS[name]) return (appCursor ? "\x1bO" : "\x1b[") + ARROWS[name];
    return null;
  }
  return { ctrlByte: ctrlByte, keyBytes: keyBytes };
})();
if (typeof module === "object" && module && module.exports) module.exports = dsTermKeys;

(function () {
  "use strict";
  if (typeof Terminal === "undefined") return;   // loaded by a test for dsTermKeys only
  var PROTOCOL = 1;
  var ATTACH_KEY = "ds-term-attach";
  var PING_MS = 20000, PONG_MS = 10000, BACKOFF = [0, 1000, 2000, 5000];
  var OFF_CMD = "ds host set local web_terminal tailscale";
  // One line per refusal of the access check (bin/board/terminal-access.ts REFUSALS).
  var REASONS = {
    "no-tailscale": "Tailscale is not running on the server, so the board cannot tell which device you are.",
    "local": "The terminal does not open from the server itself (127.0.0.1 or the server's own tailnet address): open the board from your laptop over Tailscale.",
    "server-tagged": "The server's Tailscale node is tagged, so it has no owner to compare your device with.",
    "unknown": "Tailscale does not know this device.",
    "tagged": "This device is tagged in Tailscale: only your own untagged devices may open the terminal.",
    "shared": "This device is shared into the tailnet from another account.",
    "other-user": "This device belongs to another Tailscale user."
  };

  var $ = function (id) { return document.getElementById(id); };
  var enc = new TextEncoder();
  var term = new Terminal({ cursorBlink: true, scrollback: 5000, fontSize: 14, fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" });
  var fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open($("term"));
  try { fit.fit(); } catch (e) { /* not laid out yet */ }

  var ws = null, attached = false, takeover = false, final = null, tries = 0, retry = null, pinger = null, pongWait = null;

  var stored = {
    get: function () { try { return sessionStorage.getItem(ATTACH_KEY); } catch (e) { return null; } },
    set: function (id) { try { sessionStorage.setItem(ATTACH_KEY, id); } catch (e) { /* private mode: every load takes over */ } },
    drop: function () { try { sessionStorage.removeItem(ATTACH_KEY); } catch (e) { /* none */ } }
  };
  var wsUrl = function (start) { return (location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host + "/api/terminal/ws" + (start ? "?start=1" : ""); };
  var isOpen = function (w) { return !!w && w.readyState === WebSocket.OPEN; };

  function say(text) { $("state").textContent = text || ""; }
  function strip(text) {
    $("strip").textContent = text || "";
    $("strip").hidden = !text;
    $("term").classList.toggle("grey", !!text);
  }
  // A state the page stays in until the operator acts: the text, and the button that leaves it.
  function panel(text, button, onClick, code) {
    final = button || "stay";
    strip(null);
    $("term").classList.add("grey");
    var p = $("panel-text");
    p.textContent = text;
    if (code) { p.appendChild(document.createTextNode(" ")); var c = document.createElement("code"); c.textContent = code; p.appendChild(c); }
    var b = $("panel-btn");
    b.hidden = !button;
    b.textContent = button || "";
    b.onclick = onClick || null;
    $("panel").hidden = false;
  }
  function clearPanel() { final = null; $("panel").hidden = true; }

  function stopPing() { clearInterval(pinger); clearTimeout(pongWait); pinger = null; pongWait = null; }
  function startPing() {
    stopPing();
    pinger = setInterval(ping, PING_MS);
  }
  // No pong within 10 s: the socket is dead even if the browser has not noticed. Drop it and reconnect at once: a dead
  // connection's close event can take the browser tens of seconds, and keys typed meanwhile would go nowhere.
  function ping() {
    if (!isOpen(ws)) return;
    ws.send(JSON.stringify({ t: "ping" }));
    clearTimeout(pongWait);
    var w = ws;
    pongWait = setTimeout(function () { if (w !== ws) return; drop(); if (!final) later(); }, PONG_MS);
  }

  function drop() {
    stopPing();
    attached = false;
    if (!ws) return;
    var w = ws;
    ws = null;
    w.onopen = w.onmessage = w.onclose = w.onerror = null;
    try { w.close(); } catch (e) { /* gone */ }
  }

  function status() {
    return fetch("api/terminal/status", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }

  // Attach: `take` is a take-over (Start, Use here); otherwise the tab resumes when it holds an attach id.
  function connect(take) {
    clearTimeout(retry);
    retry = null;
    drop();
    clearPanel();
    if (take) takeover = true;
    var resume = takeover ? null : stored.get();
    var start = !resume;
    strip(tries ? "Reconnecting…" : "Connecting…");
    return status().then(function (st) {
      if (final || ws) return;
      if (st && !st.on) return off();
      if (st && st.access && !st.access.ok) return refused(st.access.reason);
      if (!st) return later();
      if (start && !st.session) strip("Starting…");
      var w = ws = new WebSocket(wsUrl(start));
      w.binaryType = "arraybuffer";
      w.onopen = function () {
        var hello = { t: "hello", v: PROTOCOL, cols: term.cols, rows: term.rows };
        if (resume) hello.resume = resume;
        w.send(JSON.stringify(hello));
      };
      w.onmessage = function (e) { if (w === ws) message(e.data); };
      w.onclose = function (e) { if (w === ws) closed(e.code, e.reason); };
    });
  }

  function message(data) {
    if (typeof data !== "string") { if (attached) term.write(new Uint8Array(data)); return; }
    var m;
    try { m = JSON.parse(data); } catch (e) { return; }
    if (m.t === "hello") {
      if (m.v !== PROTOCOL) return older();
      stored.set(m.id);
      attached = true; takeover = false; tries = 0;
      term.reset();   // the ring follows: the whole screen is replayed
      strip(null);
      say("");
      startPing();
      if (m.cols !== term.cols || m.rows !== term.rows) ws.send(JSON.stringify({ t: "resize", cols: term.cols, rows: term.rows }));
      if (!phone()) term.focus();
    } else if (m.t === "pong") clearTimeout(pongWait);
    else if (m.t === "kicked") kicked();
    else if (m.t === "exit") ended("The shell exited" + (m.code ? " with code " + m.code : "") + ".");
  }

  function closed(code, reason) {
    stopPing();
    attached = false;
    ws = null;
    if (final) return;
    if (code === 4001 || code === 4003) return kicked();
    if (code === 1000) return ended("");
    if (code === 4404) return ended("No session is running.");
    if (code === 4403) return off();
    if (code === 4500) return panel("The session could not start: " + (reason || "unknown error") + ".", "Start", function () { connect(true); });
    later();
  }

  // Reconnect at once, then after 1, 2 and 5 s, then every 5 s, while the page is visible.
  function later() {
    stopPing();
    attached = false;
    strip("Reconnecting…");
    if (retry || document.visibilityState === "hidden") return;
    var wait = BACKOFF[Math.min(tries, BACKOFF.length - 1)];
    tries++;
    retry = setTimeout(function () { retry = null; connect(false); }, wait);
  }
  function wake() {
    if (final) return;
    if (isOpen(ws) && attached) { ping(); return; }
    if (!ws) { tries = 0; clearTimeout(retry); retry = null; connect(false); }
  }

  function kicked() { drop(); panel("Opened elsewhere: another tab or device has this session now.", "Use here", function () { connect(true); }); }
  function ended(why) { drop(); stored.drop(); panel(("Session ended. " + (why || "")).trim(), "Start", function () { connect(true); }); }
  function off() { drop(); panel("The terminal is off. Turn it on from a shell on the server:", "Try again", function () { connect(false); }, OFF_CMD); }
  function refused(reason) { drop(); panel(REASONS[reason] || "This device may not open the terminal (" + reason + ").", "Try again", function () { connect(false); }); }
  function older() { attached = false; stopPing(); panel("The running session is from another version of dev-studio than this page. End it to start a new one.", null); }

  // End (any connection may send it): over the open socket, else over a short one that only says end. That one's
  // close says whether the session ended (1000, 1001 while it ends, 4404 none left); any other close (refused, the
  // board restarting, no network) leaves the session running, and the page says so.
  function end() {
    if (!confirm("End the session? The shell and what runs in its foreground stop; jobs started with nohup keep running.")) return;
    if (isOpen(ws)) { ws.send(JSON.stringify({ t: "end" })); return; }
    var w = new WebSocket(wsUrl(false));
    w.onopen = function () { w.send(JSON.stringify({ t: "end" })); };
    w.onclose = function (e) {
      if (final === "Start") return;
      if (e.code === 1000 || e.code === 1001 || e.code === 4404) ended("");
      else say("End did not reach the session; it is still running. Try again.");
    };
  }

  function copyText(text) {
    var done = function () { say("Copied"); setTimeout(function () { say(""); }, 1500); };
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
    fallbackCopy(text, done);
  }
  // Plain http has no async clipboard (KTD10): a hidden text box and the copy command.
  function fallbackCopy(text, done) {
    var t = document.createElement("textarea");
    t.value = text; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { /* refused */ }
    document.body.removeChild(t);
    term.focus();
    if (ok) done(); else say("Copy did not work: select and use the browser's Copy");
  }
  function copySelection() {
    if (term.hasSelection()) copyText(term.getSelection());
    else if (phone()) openSheet();
    else say("Select text first");
  }

  // The phone layout is the coarse pointer (a touch screen), not the width (terminal.css).
  var coarse = window.matchMedia ? window.matchMedia("(pointer: coarse)") : null;
  function phone() { return !!coarse && coarse.matches; }

  // Copy sheet: the last 500 lines as plain text in a selectable element, for a phone where selecting inside the terminal is hard.
  function lastLines(n) {
    var b = term.buffer && term.buffer.active, out = [];
    if (!b) return "";
    for (var i = Math.max(0, b.length - n); i < b.length; i++) {
      var l = b.getLine(i), t = l ? l.translateToString(true) : "";
      if (l && l.isWrapped && out.length) out[out.length - 1] += t; else out.push(t);
    }
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return out.join("\n");
  }
  function openSheet() {
    $("sheet-text").textContent = lastLines(500) || "(nothing on the screen yet)";
    $("sheet-note").textContent = "Select text to copy part of it";
    $("sheet").hidden = false;
  }
  $("sheet-close").addEventListener("click", function () { $("sheet").hidden = true; });
  $("sheet-all").addEventListener("click", function () { copyText($("sheet-text").textContent); });

  // Phone input. Nothing is sent while no attach holds (the strip says why); the text then stays in the box.
  function sendBytes(str) {
    if (!(attached && isOpen(ws))) return false;
    ws.send(enc.encode(str));
    return true;
  }
  var ctrl = false;
  function setCtrl(on) { ctrl = on; $("key-ctrl").setAttribute("aria-pressed", on ? "true" : "false"); }
  var box = $("tbox");
  function growBox() { box.style.height = "auto"; box.style.height = Math.min(box.scrollHeight || 44, 96) + "px"; scheduleFit(); }
  function sendBox(enter) {
    var text = box.value.replace(/\r?\n/g, "\r");
    if (!text && !enter) return;
    if (!sendBytes(text + (enter ? "\r" : ""))) return;
    setCtrl(false);
    box.value = "";
    growBox();
  }
  $("tsend").addEventListener("click", function () { sendBox(true); });
  $("ttype").addEventListener("click", function () { sendBox(false); });
  box.addEventListener("input", function () {
    // Ctrl armed: the next character typed is the control key, not text.
    if (ctrl && box.value) {
      var ch = box.value.slice(-1), b = dsTermKeys.ctrlByte(ch);
      if (b !== null && sendBytes(b)) box.value = box.value.slice(0, -1);
      setCtrl(false);
    }
    growBox();
  });
  $("keys").addEventListener("click", function (e) {
    var k = e.target && e.target.closest && e.target.closest("[data-key]");
    if (!k) return;
    var name = k.getAttribute("data-key");
    if (name === "ctrl") { setCtrl(!ctrl); return; }
    var modes = term.modes || {};
    var b = dsTermKeys.keyBytes(name, !!modes.applicationCursorKeysMode);
    if (b !== null) sendBytes(b);
    setCtrl(false);
  });
  // A tap on a button must not take the focus off the box: the keyboard stays up.
  $("phone").addEventListener("mousedown", function (e) { if (e.target !== box) e.preventDefault(); });

  // The page is as tall as the visible part, so the key row and the box sit above the keyboard; the terminal is refitted.
  var sizing = 0;
  function scheduleFit() {
    cancelAnimationFrame(sizing);
    sizing = requestAnimationFrame(function () { try { fit.fit(); } catch (e) { /* hidden */ } });
  }
  function viewport() {
    var vv = window.visualViewport;
    if (phone() && vv) {
      var root = document.documentElement.style;
      root.setProperty("--vvh", Math.round(vv.height) + "px");
      root.setProperty("--vvt", Math.round(vv.offsetTop || 0) + "px");
    }
    scheduleFit();
  }
  if (window.visualViewport) { window.visualViewport.addEventListener("resize", viewport); window.visualViewport.addEventListener("scroll", viewport); }
  if (phone() && term.textarea) term.textarea.setAttribute("inputmode", "none");   // a tap on the terminal does not raise the keyboard: the box does

  term.onData(function (d) {
    if (!(attached && isOpen(ws))) return;
    if (ctrl) { var b = dsTermKeys.ctrlByte(d); setCtrl(false); if (b !== null) d = b; }
    ws.send(enc.encode(d));
  });
  term.onBinary(function (d) { if (attached && isOpen(ws)) ws.send(Uint8Array.from(d, function (c) { return c.charCodeAt(0); })); });
  term.onResize(function (s) { if (attached && isOpen(ws)) ws.send(JSON.stringify({ t: "resize", cols: s.cols, rows: s.rows })); });
  // Cmd-C (macOS) and Ctrl-Shift-C copy the selection; without one they go to the shell as usual.
  term.attachCustomKeyEventHandler(function (e) {
    if (e.type !== "keydown" || (e.key !== "c" && e.key !== "C") || !term.hasSelection()) return true;
    if ((e.metaKey && !e.ctrlKey) || (e.ctrlKey && e.shiftKey)) { copySelection(); e.preventDefault(); return false; }
    return true;
  });
  window.addEventListener("resize", viewport);
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") wake(); });
  window.addEventListener("pageshow", wake);
  window.addEventListener("online", wake);
  $("copy").addEventListener("click", copySelection);
  $("end").addEventListener("click", end);

  viewport();
  connect(false);
})();
