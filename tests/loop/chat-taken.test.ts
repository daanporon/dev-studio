// chat-taken.test.ts — message-delivery-status-mismatch U1: chat/taken.ts reads a line typed into a running turn
// as taken from a `queued_command` attachment or a user message carrying it, stamped at or after the send; a
// `queue-operation` enqueue, an older record and a sidechain are not.
import { expect, test } from "bun:test";
import { FILES_MARK, IMAGES_MARK } from "../../bin/loop/chat/files.ts";
import { takenIn, takenKey } from "../../bin/loop/chat/taken.ts";

const T = 1_800_000_000;
const iso = (t: number) => new Date(t * 1000).toISOString();
const LINE = "dev-studio board, the operator says: look at\n\nthe docs";
const jsonl = (...r: object[]) => r.map((x) => JSON.stringify(x)).join("\n") + "\n";
const queued = (prompt: unknown, at = T + 1) => ({ type: "attachment", attachment: { type: "queued_command", prompt, commandMode: "prompt" }, timestamp: iso(at) });

test("the key drops the file and image suffixes and squashes whitespace", () => {
  expect(takenKey(`${LINE}${FILES_MARK}/tmp/a.txt`)).toBe("dev-studio board, the operator says: look at the docs");
  expect(takenKey(`${LINE}${IMAGES_MARK}/tmp/a.png`)).toBe("dev-studio board, the operator says: look at the docs");
  expect(takenKey("x".repeat(400)).length).toBe(300);
});

test("a queued_command as a string, after the prompt char, or as text and image blocks is the take", () => {
  expect(takenIn(jsonl(queued(LINE)), LINE, T)).toBe(true);
  expect(takenIn(jsonl(queued(`❯ ${LINE.replace("\n\n", "\n")}`)), LINE, T)).toBe(true);
  const blocks = [{ type: "text", text: "dev-studio board, the operator says: look at" }, { type: "image", source: {} }, { type: "text", text: "the docs [Image #1]" }];
  expect(takenIn(jsonl(queued(blocks)), `${LINE}${IMAGES_MARK}/tmp/a.png`, T)).toBe(true);
});

test("a user message that started a new turn is the take too", () => {
  expect(takenIn(jsonl({ type: "user", message: { content: LINE }, timestamp: iso(T + 2) }), LINE, T)).toBe(true);
});

test("an enqueue, an older record, a sidechain or a meta line is not", () => {
  expect(takenIn(jsonl({ type: "queue-operation", operation: "enqueue", content: LINE, timestamp: iso(T + 1) }), LINE, T)).toBe(false);
  expect(takenIn(jsonl(queued(LINE, T - 60)), LINE, T)).toBe(false);
  expect(takenIn(jsonl({ ...queued(LINE), isSidechain: true }), LINE, T)).toBe(false);
  expect(takenIn(jsonl({ type: "user", isMeta: true, message: { content: LINE }, timestamp: iso(T + 2) }), LINE, T)).toBe(false);
  expect(takenIn(jsonl(queued("something else")), LINE, T)).toBe(false);
});
