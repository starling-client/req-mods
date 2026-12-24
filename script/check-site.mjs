// Structural check for the Jekyll site: every internal href/src/action
// (and markdown link) must resolve to a file that exists under baseurl,
// the layout must declare a language, and every embedded form iframe must
// carry a title and a form id consistent with the embed script.
// Pure helpers are exported so test/check-site.test.mjs can drive them
// with synthetic inputs whose expected outcomes follow from the rules,
// not from the current contents of this repository.
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKIPPED_DIRS = new Set([".git", "_site", "vendor", "node_modules", ".jekyll-cache", ".sass-cache"]);

export function isExternalRef(ref) {
  return /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(ref) || /^(?:mailto|tel|data|javascript):/i.test(ref);
}

export function stripQueryAndFragment(ref) {
  return ref.split(/[?#]/, 1)[0];
}

// Resolve an internal reference to an absolute URL path.
// pageUrlPath is the URL the page is served from (directory semantics:
// a trailing slash or a bare directory treats the last segment as a dir;
// a file name means resolution happens against its parent directory).
export function resolveInternalRef(ref, pageUrlPath) {
  const clean = stripQueryAndFragment(ref);
  if (clean.startsWith("/")) return clean;
  const dir = pageUrlPath.endsWith("/") ? pageUrlPath : pageUrlPath.slice(0, pageUrlPath.lastIndexOf("/") + 1);
  return new URL(clean, `http://local${dir}`).pathname;
}

// Map an absolute URL path back to a candidate file under root.
// Returns null when the path escapes the deployed subpath (baseurl):
// such a URL would be served by something else, not by this site.
export function urlPathToFile(urlPath, baseurl, root) {
  let rel = urlPath;
  if (baseurl) {
    if (rel === baseurl) rel = "/";
    else if (rel.startsWith(`${baseurl}/`)) rel = rel.slice(baseurl.length);
    else return null;
  }
  rel = rel.replace(/^\/+/, "");
  if (rel === "" || rel.endsWith("/")) rel = `${rel}index.html`;
  return path.join(root, rel);
}

async function fileExists(p) {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

// A reference is OK if it is external, a bare fragment/query, or resolves
// inside baseurl to an existing file (trying .html / index.html fallbacks
// the way static hosting does).
export async function checkRef(ref, { pageUrlPath, baseurl, root }) {
  if (ref.trim() === "" || ref.startsWith("#")) return { ok: true, reason: "fragment-only" };
  if (isExternalRef(ref)) return { ok: true, reason: "external" };
  const resolved = resolveInternalRef(ref, pageUrlPath);
  const file = urlPathToFile(resolved, baseurl, root);
  if (file === null) return { ok: false, reason: `escapes baseurl ${baseurl || "/"}`, resolved };
  const candidates = [file, `${file}.html`, path.join(file, "index.html")];
  if ((await Promise.all(candidates.map(fileExists))).some(Boolean)) return { ok: true, reason: "found", resolved };
  return { ok: false, reason: "no such file", resolved };
}

export function formIdFromUrl(url) {
  const m = /\/form\/([A-Za-z0-9]+)/.exec(url || "");
  return m ? m[1] : null;
}

// The iframe src and the embed script must agree on the form id; an empty
// id can never be a working embed.
export function validateEmbedConsistency(iframeSrc, scriptFormId) {
  const srcId = formIdFromUrl(iframeSrc);
  if (!srcId) return { ok: false, reason: "iframe src carries no form id" };
  if (!scriptFormId) return { ok: false, reason: "embed script carries no form id" };
  if (srcId !== scriptFormId) return { ok: false, reason: `form id mismatch: src=${srcId} script=${scriptFormId}` };
  return { ok: true, reason: "consistent" };
}

async function collectFiles(dir, root, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await collectFiles(full, root, out);
    else if (/\.(html|md)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function refsFromHtml(text) {
  const refs = [];
  for (const m of text.matchAll(/(?:href|src|action)\s*=\s*"([^"]*)"/gi)) refs.push(m[1]);
  return refs;
}

function refsFromMarkdown(text) {
  const refs = [];
  for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) refs.push(m[1]);
  return refs;
}

// Expand a Jekyll `relative_url` expression to the path it produces at
// build time. Returns null for other liquid, which this checker rejects.
function expandLiquid(ref, baseurl) {
  const m = /^\{\{\s*(['"])(.*?)\1\s*\|\s*relative_url\s*\}\}$/.exec(ref.trim());
  if (m) return `${baseurl}${m[2].startsWith("/") ? m[2] : `/${m[2]}`}`;
  return ref.includes("{{") ? null : ref;
}

function pageUrlFor(file, root, baseurl) {
  const rel = path.relative(root, file).split(path.sep).join("/");
  // GitHub Pages serves 404.html for any unmatched deep URL, so its
  // relative references must survive resolution from a nested path.
  if (rel === "404.html") return `${baseurl}/no/such/page`;
  if (rel.endsWith("/index.html") || rel === "index.html") return `${baseurl}/${rel.slice(0, -"index.html".length)}`;
  return `${baseurl}/${rel.replace(/\.md$/, ".html")}`;
}

export async function checkSite(root) {
  const configText = await readFile(path.join(root, "_config.yml"), "utf8");
  const baseurl = (/\nbaseurl:\s*"([^"]*)"/.exec(configText) || [])[1] || "";
  const failures = [];
  const files = await collectFiles(root, root);

  for (const file of files) {
    const rel = path.relative(root, file);
    const text = await readFile(file, "utf8");
    const pageUrlPath = pageUrlFor(file, root, baseurl);
    const refs = file.endsWith(".md") ? refsFromMarkdown(text) : refsFromHtml(text);
    for (const rawRef of refs) {
      const ref = expandLiquid(rawRef, baseurl);
      if (ref === null) {
        failures.push(`${rel}: unsupported liquid reference "${rawRef}"`);
        continue;
      }
      const result = await checkRef(ref, { pageUrlPath, baseurl, root });
      if (!result.ok) failures.push(`${rel}: "${rawRef}" -> ${result.resolved} (${result.reason})`);
    }

    if (/<html[\s>]/i.test(text) && !/<html[^>]*\blang\s*=/i.test(text)) {
      failures.push(`${rel}: <html> without lang attribute`);
    }
    for (const m of text.matchAll(/<iframe\b[^>]*>/gi)) {
      if (!/\btitle\s*=\s*"[^"]+"/i.test(m[0])) failures.push(`${rel}: <iframe> without a non-empty title`);
    }
  }

  const indexText = await readFile(path.join(root, "index.html"), "utf8");
  const src = (/data-formsapp-src="([^"]+)"/.exec(indexText) || [])[1];
  const scriptId = (/new formsapp\('([^']+)'/.exec(indexText) || /new formsapp\("([^"]+)"/.exec(indexText) || [])[1];
  const embed = validateEmbedConsistency(src, scriptId);
  if (!embed.ok) failures.push(`index.html: embed inconsistency (${embed.reason})`);
  if (!/<noscript>[\s\S]*?<a\s[^>]*href=/i.test(indexText)) {
    failures.push("index.html: no <noscript> fallback link for visitors without JavaScript");
  }

  const notFound = await readFile(path.join(root, "404.html"), "utf8");
  if (!/(?:href|src)\s*=\s*"[^"]*(?:\/|'[^']*'\s*\|\s*relative_url)/.test(notFound)) {
    failures.push("404.html: no link back to the home page");
  }

  return { baseurl, failures };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const { baseurl, failures } = await checkSite(root);
  if (failures.length > 0) {
    console.error(`Site check FAILED (baseurl="${baseurl}"), ${failures.length} problem(s):`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(`Site check passed (baseurl="${baseurl}"): all internal references resolve, embed is consistent.`);
}
