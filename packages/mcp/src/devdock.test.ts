import assert from "node:assert/strict";
import { test } from "node:test";
import { plainText, tail } from "./devdock.ts";

test("plainText strips colors, OSC titles and spinner redraws", () => {
  const raw = "\x1b[32m  VITE\x1b[0m ready\r\n\x1b]0;title\x07loading 10%\rloading 100%\r\ndone\x1b[K\n";
  assert.equal(plainText(raw), "  VITE ready\nloading 100%\ndone\n");
});

test("tail keeps the last lines and filters case-insensitively", () => {
  const text = "a\nError one\nb\nERROR two\nc";
  assert.equal(tail(text, 2), "ERROR two\nc");
  assert.equal(tail(text, 10, "error"), "Error one\nERROR two");
});
