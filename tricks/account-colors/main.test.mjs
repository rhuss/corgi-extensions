// Run from this folder: node --test
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "account-colors-"));
process.env.XDG_DATA_HOME = root;
const registry = join(root, "aprofile", "registry.json");
const work = join(root, "profiles", "claude", "work");
mkdirSync(join(root, "aprofile"), { recursive: true });
mkdirSync(work, { recursive: true });

function writeRegistry(color, mtime) {
  writeFileSync(registry, JSON.stringify({ format_version: 1, profiles: [{ config_dir: work, color }] }));
  utimesSync(registry, mtime, mtime);
}

const { markerColor, register } = await import("./main.mjs");

async function marker(account) {
  let handler;
  register((_, fn) => (handler = fn), { palette: { map: () => async id => `palette:${id}` } });
  let color;
  await handler({ agent: { account }, ui: { marker: c => (color = c) } });
  return color;
}

test("markerColor maps aprofile colors onto marker colors", () => {
  assert.equal(markerColor("#D97757"), "#D97757");
  assert.deepEqual(markerColor("cyan"), { hue: "teal" });
  assert.deepEqual(markerColor("BrightRed"), { hue: "red" });
  assert.deepEqual(markerColor("magenta"), { hue: "purple" });
  assert.equal(markerColor("white"), null);
  assert.equal(markerColor("#abc"), null);
  assert.equal(markerColor(undefined), null);
});

test("an aprofile folder takes its profile's color, others the palette", async () => {
  writeRegistry("#7BC043", 1000);
  assert.equal(await marker({ id: "a", directory: work }), "#7BC043");
  assert.equal(await marker({ id: "b", directory: join(root, "elsewhere") }), "palette:b");
  assert.equal(await marker({ id: "c", directory: null }), "palette:c");
  assert.equal(await marker(null), undefined);
});

// Pi keeps its files in <profile>/agent, and that is the folder Corgi names.
test("a folder inside a profile takes the profile's color", async () => {
  writeRegistry("#7BC043", 1500);
  mkdirSync(join(work, "agent"), { recursive: true });
  assert.equal(await marker({ id: "a", directory: join(work, "agent") }), "#7BC043");
  assert.equal(await marker({ id: "b", directory: join(root, "profiles", "claude", "worker") }), "palette:b");
  assert.equal(await marker({ id: "c", directory: join(root, "profiles", "claude") }), "palette:c");
});

test("a changed registry is read again", async () => {
  writeRegistry("#7BC043", 2000);
  assert.equal(await marker({ id: "a", directory: work }), "#7BC043");
  writeRegistry("blue", 3000);
  assert.deepEqual(await marker({ id: "a", directory: work }), { hue: "blue" });
});

test("a profile color the marker cannot show falls back to the palette", async () => {
  writeRegistry("white", 4000);
  assert.equal(await marker({ id: "a", directory: work }), "palette:a");
});
