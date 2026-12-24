// Tests for script/check-site.mjs. Expected values come from the rules in
// the checker header (relative refs resolve against the page URL, refs
// outside baseurl are not ours, an embed whose ids disagree cannot work),
// never from the current contents of this repo. Run: node --test
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkRef,
  checkSite,
  formIdFromUrl,
  isExternalRef,
  resolveInternalRef,
  urlPathToFile,
  validateEmbedConsistency,
} from "../script/check-site.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("absolute and protocol-relative URLs are external", () => {
  assert.equal(isExternalRef("https://share.forms.app/form/abc"), true);
  assert.equal(isExternalRef("//cdn.example.com/embed.js"), true);
  assert.equal(isExternalRef("assets/css/main.css"), false);
  assert.equal(isExternalRef("/req-mods/assets/css/main.css"), false);
});

test("relative refs resolve against the page directory, not the root", () => {
  assert.equal(resolveInternalRef("assets/a.css", "/req-mods/"), "/req-mods/assets/a.css");
  assert.equal(resolveInternalRef("assets/a.css", "/req-mods/no/such/page"), "/req-mods/no/such/assets/a.css");
  assert.equal(resolveInternalRef("../a.css", "/req-mods/x/y"), "/req-mods/a.css");
  assert.equal(resolveInternalRef("/abs.css?v=2#top", "/anywhere/"), "/abs.css");
});

test("URL paths outside baseurl are not servable by this site", () => {
  assert.equal(urlPathToFile("/other/x.css", "/req-mods", ROOT), null);
  assert.equal(urlPathToFile("/req-mods", "/req-mods", ROOT), path.join(ROOT, "index.html"));
  assert.equal(urlPathToFile("/req-mods/assets/a.css", "/req-mods", ROOT), path.join(ROOT, "assets", "a.css"));
});

test("checkRef accepts fragments and externals, rejects missing files", async () => {
  const opts = { pageUrlPath: "/req-mods/", baseurl: "/req-mods", root: ROOT };
  assert.equal((await checkRef("#section", opts)).ok, true);
  assert.equal((await checkRef("https://example.com/x", opts)).ok, true);
  // A file that cannot exist under any plausible layout must be rejected:
  // this is the must-fail case for reference checking.
  const missing = await checkRef("assets/css/does-not-exist-9f3a.css", opts);
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /no such file/);
});

test("form ids are extracted from share URLs", () => {
  assert.equal(formIdFromUrl("https://share.forms.app/form/6b28820c22c6db0e962a7931"), "6b28820c22c6db0e962a7931");
  assert.equal(formIdFromUrl("https://example.com/nothing-here"), null);
  assert.equal(formIdFromUrl(undefined), null);
});

test("an embed whose iframe and script ids disagree is rejected", () => {
  assert.equal(validateEmbedConsistency("https://share.forms.app/form/aaa111", "aaa111").ok, true);
  // Must-fail cases: ids disagree, or one side carries no id at all.
  assert.match(validateEmbedConsistency("https://share.forms.app/form/aaa111", "bbb222").reason, /mismatch/);
  assert.match(validateEmbedConsistency("https://share.forms.app/form/aaa111", "").reason, /no form id/);
  assert.match(validateEmbedConsistency("https://example.com/x", "aaa111").reason, /no form id/);
});

async function makeSite(files) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "req-mods-check-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content);
  }
  return dir;
}

const VALID_SITE = {
  "_config.yml": 'baseurl: "/req-mods"\n',
  "index.html": `---
layout: default
---
<iframe data-formsapp-src="https://share.forms.app/form/abc123" title="Form"></iframe>
<script src="https://cdn.formsapp.io/embed.js" onload="new formsapp('abc123', 'fullscreen', {}, 'https://share.forms.app');"></script>
<noscript><p><a href="https://share.forms.app/form/abc123">Open the form</a></p></noscript>
`,
  "404.html": `---
layout: default
---
<p>Not found. <a href="{{ '/' | relative_url }}">Go home</a></p>
`,
  "assets/css/main.css": "body { background: #000; }\n",
  "_layouts/default.html": `<!DOCTYPE html>
<html lang="en"><head><link rel="stylesheet" href="{{ '/assets/css/main.css' | relative_url }}"></head><body>x</body></html>
`,
};

test("a structurally valid synthetic site passes", async () => {
  const dir = await makeSite(VALID_SITE);
  const { failures } = await checkSite(dir);
  assert.deepEqual(failures, []);
});

test("a synthetic site with a broken asset link is rejected", async () => {
  // Must-fail case: the layout points at a stylesheet that does not exist.
  const broken = {
    ...VALID_SITE,
    "_layouts/default.html": VALID_SITE["_layouts/default.html"].replace("main.css", "missing.css"),
  };
  const dir = await makeSite(broken);
  const { failures } = await checkSite(dir);
  assert.ok(failures.some((f) => f.includes("missing.css")), failures.join("\n"));
});

test("a synthetic site whose embed ids disagree is rejected", async () => {
  const broken = { ...VALID_SITE, "index.html": VALID_SITE["index.html"].replace("'abc123'", "'zzz999'") };
  const dir = await makeSite(broken);
  const { failures } = await checkSite(dir);
  assert.ok(failures.some((f) => f.includes("embed inconsistency")), failures.join("\n"));
});

test("this repository passes its own structural check", async () => {
  const { failures } = await checkSite(ROOT);
  assert.deepEqual(failures, []);
});
