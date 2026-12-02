const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const version = JSON.parse(read("manifest.json")).version;

test("release version is consistent across the manifest, UI, diagnostics, and docs", () => {
  assert.equal(version, "2.8.25");
  assert.match(read("dashboard.html"), new RegExp(`>v${version}</span>`));
  assert.match(read("popup.html"), new RegExp(`>v${version}</span>`));

  const background = read("background.js");
  assert.ok(background.includes(`Bookmark Manager v${version} is ready.`));
  assert.ok(background.includes(`version: "${version}"`));
  assert.ok(background.includes(`Self-check v${version} |`));

  assert.ok(read("readme.md").includes(`Version-${version}-`));
  assert.ok(read("readme.md").includes(`**v${version}**`));
  assert.ok(read("user_guide.md").includes(`（v${version}）`));
});
