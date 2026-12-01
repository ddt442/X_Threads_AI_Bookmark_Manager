const test = require("node:test");
const assert = require("node:assert/strict");
const { FOLDER_ICON_SVG, computeCapsulePlacement } = require("../capsule_utils");

test("capsule placement clamps horizontally and flips upward near the viewport bottom", () => {
  const placement = computeCapsulePlacement(
    { left: 250, width: 40, top: 350, bottom: 390 }, 320, 400, 280, 42, 220
  );

  assert.equal(placement.flipUp, true);
  assert.equal(placement.left, 28);
  assert.ok(placement.left >= 12);
  assert.ok(placement.left + 280 <= 308);
  assert.equal(placement.top, null);
  assert.equal(placement.bottom, 58);
  assert.equal(placement.drawerMaxHeight, 178);
});

test("capsule placement stays below the anchor when there is enough room", () => {
  const placement = computeCapsulePlacement(
    { left: 2, width: 40, top: 80, bottom: 100 }, 360, 800, 280, 42, 220
  );

  assert.equal(placement.flipUp, false);
  assert.equal(placement.left, 12);
  assert.equal(placement.top, 108);
  assert.equal(placement.bottom, null);
});

test("category folder icon is a blue 14px SVG without the yellow folder emoji", () => {
  assert.match(FOLDER_ICON_SVG, /<svg width="14" height="14"/);
  assert.match(FOLDER_ICON_SVG, /stroke="#38bdf8"/);
  assert.doesNotMatch(FOLDER_ICON_SVG, /📁/);
});
