import { test } from "node:test";
import assert from "node:assert/strict";
import { slimEntry, trimMessages, MESSAGES_MAX_BYTES } from "../lib/chat-trim";

test("badi aur nested-array entry se rich data hatta hai", () => {
  const big = slimEntry({ role: "agent", content: "ok", fileContent: "x".repeat(500_000) });
  assert.equal(big.content, "ok");
  assert.equal(big.fileContent, undefined);
  assert.equal(slimEntry({ role: "agent", content: "ok", items: [[1]] }).items, undefined);
});

test("total size aur count limit", () => {
  const msgs = Array.from({ length: 250 }, (_, i) => ({ i, content: "y".repeat(10_000) }));
  const out = trimMessages(msgs, 200);
  assert.ok(Buffer.byteLength(JSON.stringify(out)) <= MESSAGES_MAX_BYTES);
  assert.equal(out.at(-1)!.i, 249);
});
