// terminal-handoff.js — the rules for a code block the board hands to the terminal (plan KTD14, KTD15), as pure functions
// so tests/loop/terminal-handoff.test.ts runs them without a page. web/board.html stores the block's text in this tab's
// sessionStorage under KEY; web/terminal.js takes it (read and delete) and applies these rules. Nothing here ever adds a
// line end of its own: a handed-over text never runs by itself.
var dsTermHandoff = (function () {
  var KEY = "ds-term-handoff";
  var MAX_BYTES = 8192;                          // over 8 KB: not inserted, the page says to use Copy
  var START = "\x1b[200~", END = "\x1b[201~";    // the bracketed-paste markers (xterm's own paste sends the same)

  // The text's size in UTF-8 bytes, what the socket would carry.
  function bytes(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }
  function tooLong(text) { return bytes(String(text)) > MAX_BYTES; }

  // Rule 1: every line end (CR LF, LF, CR, U+2028, U+2029) becomes CR, what a terminal sends for Enter; a tab stays;
  // every other control character (C0 with ESC, DEL, C1) goes, counted. Without ESC no text can hold the sequence that
  // ends a bracketed paste. Line ends at the very end go too (they are not counted): a block never ends on Enter.
  function clean(text) {
    var removed = 0;
    var s = String(text).replace(/\r\n|[\n\r\u2028\u2029]/g, "\r");
    s = s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, function () { removed++; return ""; });
    s = s.replace(/\r+$/, "");
    return { text: s, removed: removed };
  }

  // Rule 3: the cleaned text as one bracketed paste. The shell shows it, several lines included, and runs nothing.
  function paste(cleaned) { return START + cleaned + END; }

  // Rule 4: the cleaned text one line per tap, a tab as a space (no completion), never with a line end.
  function lines(cleaned) { return cleaned.split("\r").map(function (l) { return l.replace(/\t/g, " "); }); }

  // Read and delete the stored text, before anything else on the page: a reload never types it again. null: none.
  function take(storage) {
    var t = null;
    try { t = storage.getItem(KEY); } catch (e) { /* storage blocked: nothing handed over */ }
    try { storage.removeItem(KEY); } catch (e) { /* none */ }
    return t;
  }

  return { KEY: KEY, MAX_BYTES: MAX_BYTES, START: START, END: END, bytes: bytes, tooLong: tooLong, clean: clean, paste: paste, lines: lines, take: take };
})();
if (typeof module === "object" && module && module.exports) module.exports = dsTermHandoff;
