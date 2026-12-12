// §21.10 B: password levels shown under the field. Run: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { passwordLevel } from "../src/password.ts";

test("password weak: short, only digits, only spaces, obvious", () => {
  for (const p of ["", "corta12", "1234567890123", "         ", "Password123", "LOYALTYHUB"]) {
    assert.equal(passwordLevel(p), "weak", p);
  }
});

test("password good from 8 characters, great from 12", () => {
  assert.equal(passwordLevel("gatto-bl"), "good");
  assert.equal(passwordLevel("gatto-blu-1"), "good");
  assert.equal(passwordLevel("gatto-blu-12"), "great");
});
