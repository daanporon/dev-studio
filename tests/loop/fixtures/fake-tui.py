#!/usr/bin/env python3
# A fake agent TUI for tests/loop/tmux-submit.test.ts and backend-herdr.test.ts: an input box between two rules, bracketed paste on.
# After a paste ends it is busy for BUSY seconds and drops every key that comes in that time (a slow
# TUI taking in a long paste); an Enter after that submits the box into the history above it.
# Mode `mark` draws a line under the box once the busy time after a paste is over, for a test to wait on.
import os, sys, time, tty, select
busy = float(sys.argv[1]) if len(sys.argv) > 1 else 0.8
drop = len(sys.argv) > 2 and sys.argv[2] == 'dropfirst'   # lose the first Enter after a paste, whenever it comes
mark = len(sys.argv) > 2 and sys.argv[2] == 'mark'
fd = sys.stdin.fileno(); tty.setraw(fd)
out = lambda s: (sys.stdout.write(s), sys.stdout.flush())
hist, box, inpaste, buf, until, dropped, ready = [], "", False, "", 0.0, True, False
def draw():
    out("\x1b[2J\x1b[H" + "".join(h + "\r\n" for h in hist[-20:]) + "─" * 40 + "\r\n> " + box.replace("\n", "\r\n  ") + "\r\n" + "─" * 40 + "\r\n" + ("ready for keys\r\n" if ready else ""))
out("\x1b[?2004h"); draw()
while True:
    if not select.select([fd], [], [], 0.05)[0]:
        if mark and until and not ready and time.time() >= until: ready = True; draw()
        continue
    data = os.read(fd, 65536).decode(errors="replace")
    if not data: break
    buf += data
    while buf:
        if buf.startswith("\x1b[200~"): buf = buf[6:]; inpaste = True; continue
        if buf.startswith("\x1b[201~"): buf = buf[6:]; inpaste = False; until = time.time() + busy; dropped = False; continue
        ch, buf = buf[0], buf[1:]
        if time.time() < until and not inpaste: continue   # busy: the key is lost
        if inpaste: box += "\n" if ch in "\r\n" else ch
        elif ch in "\r\n":
            if drop and not dropped: dropped = True; continue
            if box: hist.append("submitted: " + str(len(box)) + " chars"); box = ""
        elif ch == "\x03": sys.exit(0)
    draw()
