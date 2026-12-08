// model-label.test.ts — the board's model column shows every Claude id in the same short form.
import { expect, test } from "bun:test";
import { modelShort } from "../../bin/board/board-data.ts";

test("a full Claude id reads short, whatever its version, date or context suffix", () => {
  for (const [id, label] of [
    ["claude-opus-5-5", "opus-5.5"],
    ["claude-opus-5-5-20260101", "opus-5.5"],
    ["claude-opus-5-5[1m]", "opus-5.5[1m]"],
    ["claude-sonnet-5", "sonnet-5"],
    ["claude-sonnet-4-20250514", "sonnet-4"],
    ["opus", "opus"],
    ["gpt-6.1-sol", "gpt-6.1-sol"],
  ]) expect(modelShort(id)).toBe(label);
});
