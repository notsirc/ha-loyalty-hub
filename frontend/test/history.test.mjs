// §21.12 A: `/loyalty-hub?settings=backup` opens Settings with the Backup group. Run: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { hasLaunch, launchStates, parseLaunch } from "../src/history.ts";

test("settings=backup opens the settings screen", () => {
  const l = parseLaunch("?settings=backup");
  assert.equal(l.settings, "backup");
  assert.ok(hasLaunch(l));
  assert.deepEqual(launchStates(l).map((s) => s.view), ["settings"]);
});

test("unknown settings groups and plain links are ignored", () => {
  assert.equal(parseLaunch("?settings=admin").settings, null);
  assert.ok(!hasLaunch(parseLaunch("?settings=other")));
  assert.ok(!hasLaunch(parseLaunch("")));
  assert.equal(parseLaunch("?card=abc").settings, null);
});
