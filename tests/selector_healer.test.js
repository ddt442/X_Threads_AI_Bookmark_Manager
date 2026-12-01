const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const healer = require("../selector_healer");

test("Threads pressable containers are captured, deduplicated, and verified without article tags", () => {
  const { document } = new JSDOM(`
    <div data-pressable-container="true">
      <a href="/@private_user/post/123">private post body</a>
      <a href="/@private_user/post/123">duplicate private post body</a>
      <button aria-label="private label"><svg aria-label="More"></svg></button>
      <button><svg><title>More</title></svg></button>
      <button aria-label="Save"></button>
    </div>
  `, { url: "https://www.threads.net/" }).window;
  const skeleton = healer.buildPrivacyScrubbedDomSkeleton(document, "threads");
  const serialised = JSON.stringify(skeleton);
  const postEntry = skeleton.entries.find(entry => entry.element.href);
  const uniqueEntries = new Set(skeleton.entries.map(entry => JSON.stringify(entry)));
  const verification = healer.verifySelectors(document, "threads", {
    postContainer: healer.DEFAULT_SELECTORS.threads.postContainer
  });

  assert.equal(healer.DEFAULT_SELECTORS.threads.postContainer,
    'article, [role="article"], [data-pressable-container="true"]');
  assert.ok(postEntry.parents.some(parent => parent["data-pressable-container"] === "true"));
  assert.ok(skeleton.entries.some(entry => entry.element["aria-label"] === "More"));
  assert.ok(skeleton.entries.every(entry => entry.element["aria-label"] !== "private label"));
  assert.equal(uniqueEntries.size, skeleton.entries.length);
  assert.equal(skeleton.entries.filter(entry => entry.element.href).length, 1);
  assert.doesNotMatch(serialised, /private_user|private post body|duplicate private/);
  assert.equal(verification.passed, true);
  assert.equal(verification.postsFound, 1);
  assert.equal(verification.buttonsFound, 1);
});

test("selector validation normalizes harmless outer grouping and rejects backtracking patterns", () => {
  const doc = new JSDOM("<main></main>").window.document;
  const merged = healer.mergeSelectors("threads", {
    saveButtonAriaRegex: "(save|bookmark)"
  }, doc);

  assert.equal(merged.saveButtonAriaRegex, "save|bookmark");
  assert.throws(() => healer.validateSelectorOverride("threads", {
    saveButtonAriaRegex: "(a+)+"
  }, doc), /Unsafe regular expression/);
  assert.throws(() => healer.validateSelectorOverride("threads", {
    saveButtonAriaRegex: "(a|aa)+"
  }, doc), /Unsafe regular expression/);
});

test("Step 3 diagnostics include safe reasons and verified counts only", () => {
  assert.equal(
    healer.formatStep3Failure("selector verification returned no matching posts", 2, 0),
    "Step 3 failed (selector verification returned no matching posts; postsFound=2, buttonsFound=0); selectors were not applied."
  );
  assert.equal(
    healer.formatStep3Failure("API token: secret-value", 1, Number.NaN),
    "Step 3 failed (selector verification request failed; postsFound=1, buttonsFound=0); selectors were not applied."
  );
});
