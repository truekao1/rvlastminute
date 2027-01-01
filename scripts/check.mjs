import { checkPrivacy } from "./privacy.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import site from "../src/_data/site.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const citiesDir = path.join(root, "data", "cities");
const distDir = path.join(root, "dist");

const errors = [];
const warnings = [];

function fail(msg) {
  errors.push(msg);
}

function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function isDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
}

const days = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

const flagKeys = ["oneWay", "weekendHours", "petFriendly", "delivery"];

function checkHours(label, field, hours) {
  if (!hours || typeof hours !== "object") {
    fail(`${label}: ${field} must be an object`);
    return;
  }
  for (const day of days) {
    if (hours[day] == null || hours[day] === "") {
      fail(`${label}: missing ${field}.${day}`);
    }
  }
}

function checkCityFile(file) {
  const raw = fs.readFileSync(file, "utf8");
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    fail(`${path.basename(file)} is not valid JSON: ${err.message}`);
    return;
  }

  const expected = path.basename(file);
  const slugName = `${String(data.state || "").toLowerCase()}-${data.citySlug || ""}.json`;
  if (expected !== slugName) {
    warnings.push(`${expected} does not match suggested name ${slugName}`);
  }

  for (const field of ["slug", "city", "citySlug", "state", "stateName", "intro", "lastUpdated", "listings"]) {
    if (data[field] == null || data[field] === "") fail(`${expected}: missing ${field}`);
  }
  if (data.state && String(data.state).length !== 2) fail(`${expected}: state should be a two-letter code`);
  if (!isDate(data.lastUpdated)) fail(`${expected}: lastUpdated must be YYYY-MM-DD`);
  if (!Array.isArray(data.listings) || data.listings.length === 0) {
    fail(`${expected}: listings must be a non-empty array`);
    return;
  }
  // Short-page rule (as of 2026-12-06): one sourced listing is enough; zero listings already fails above.

  data.listings.forEach((listing, i) => {
    const label = `${expected} listing ${i + 1} (${listing.name || "unnamed"})`;
    for (const field of ["name", "area", "address", "hours", "flags", "sources", "lastChecked"]) {
      if (listing[field] == null || listing[field] === "") fail(`${label}: missing ${field}`);
    }
    if (listing.website && !isHttpUrl(listing.website)) fail(`${label}: website is not an http(s) URL`);
    if (listing.bookingUrl && !isHttpUrl(listing.bookingUrl)) fail(`${label}: bookingUrl is not an http(s) URL`);
    if (!isDate(listing.lastChecked)) fail(`${label}: lastChecked must be YYYY-MM-DD`);
    checkHours(label, "hours", listing.hours);
    if (listing.flags?.weekendHours === true) {
      const sat = String(listing.hours?.saturday || "");
      const sun = String(listing.hours?.sunday || "");
      const closedOrMissing = (value) => /^closed$/i.test(value.trim()) || /^not published$/i.test(value.trim()) || !value.trim();
      if (closedOrMissing(sat) && closedOrMissing(sun)) {
        fail(`${label}: flags.weekendHours is true, but Saturday and Sunday are closed or not published`);
      }
    }
    if (listing.price || listing.rate || listing.feeNotes) {
      const text = `${listing.price || ""} ${listing.rate || ""} ${listing.feeNotes || ""}`;
      if (/\$|\d+\s*\/\s*mo/i.test(text) && !/as listed on/i.test(text)) {
        fail(`${label}: published prices must be labeled “as listed on” a date`);
      }
      if (listing.rateAsOf && !isDate(listing.rateAsOf)) fail(`${label}: rateAsOf must be YYYY-MM-DD`);
    }
    if (!listing.flags) {
      fail(`${label}: missing flags`);
    } else {
      for (const key of flagKeys) {
        if (typeof listing.flags[key] !== "boolean") fail(`${label}: flags.${key} must be a boolean`);
      }
    }
    if (!Array.isArray(listing.sources) || listing.sources.length === 0) {
      fail(`${label}: at least one source is required`);
    } else {
      listing.sources.forEach((source, j) => {
        if (!source.label) fail(`${label}: source ${j + 1} is missing a label`);
        if (!isHttpUrl(source.url)) fail(`${label}: source ${j + 1} needs a public http(s) URL`);
      });
    }
  });
}

if (!fs.existsSync(citiesDir)) {
  fail("data/cities does not exist");
} else {
  const files = fs.readdirSync(citiesDir).filter((name) => name.endsWith(".json"));
  if (!files.length) fail("no city JSON files found");
  files.forEach((name) => checkCityFile(path.join(citiesDir, name)));
}

const built = spawnSync("npm", ["run", "build"], { cwd: root, encoding: "utf8" });
if (built.status !== 0) {
  fail(`eleventy build failed:\n${built.stdout}\n${built.stderr}`);
}

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function mountPrefix() {
  const prefix = site.pathPrefix || "/";
  if (prefix === "/") return "";
  return prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
}

function stripMount(hrefPath) {
  const prefix = mountPrefix();
  if (!prefix || !hrefPath.startsWith("/")) return hrefPath;
  if (hrefPath === prefix || hrefPath.startsWith(`${prefix}/`)) {
    return hrefPath.slice(prefix.length) || "/";
  }
  return hrefPath;
}

function resolveInternal(fromFile, href) {
  const raw = href.split("#")[0].split("?")[0];
  if (!raw || raw.startsWith("mailto:") || raw.startsWith("tel:") || /^(https?:)?\/\//.test(raw)) {
    return null;
  }
  const clean = stripMount(raw);
  if (clean.endsWith(".xml") || clean.endsWith(".txt") || clean.endsWith(".html") || path.extname(clean)) {
    const abs = clean.startsWith("/")
      ? path.join(distDir, clean.slice(1))
      : path.join(path.dirname(fromFile), clean);
    return abs;
  }
  const rel = clean.startsWith("/") ? clean.slice(1) : path.relative(distDir, path.join(path.dirname(fromFile), clean));
  const base = path.join(distDir, rel);
  return [base, path.join(base, "index.html"), `${base}.html`];
}

const guidePath = "guides/need-an-rv-this-weekend-how-to-find-a-last-minute-rv-rental/index.html";

if (fs.existsSync(distDir) && built.status === 0) {
  const htmlFiles = walk(distDir).filter((file) => file.endsWith(".html"));
  const hrefRe = /(?:href|src)="([^"]+)"/g;
  const prefix = mountPrefix();
  for (const file of htmlFiles) {
    const html = fs.readFileSync(file, "utf8");
    let match;
    while ((match = hrefRe.exec(html))) {
      const href = match[1];
      if (prefix && href.startsWith("/") && !href.startsWith("//")) {
        if (href !== prefix && !href.startsWith(`${prefix}/`)) {
          fail(`root link missing path prefix in ${path.relative(distDir, file)}: ${href}`);
        }
      }
      const resolved = resolveInternal(file, href);
      if (!resolved) continue;
      const candidates = Array.isArray(resolved) ? resolved : [resolved];
      if (!candidates.some((candidate) => fs.existsSync(candidate))) {
        fail(`broken internal link in ${path.relative(distDir, file)}: ${href}`);
      }
    }

    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    blocks.forEach((block, i) => {
      try {
        JSON.parse(block[1]);
      } catch (err) {
        fail(`invalid JSON-LD in ${path.relative(distDir, file)} block ${i + 1}: ${err.message}`);
      }
    });
  }

  for (const required of [
    "index.html",
    "sitemap.xml",
    "robots.txt",
    "404.html",
    "about/index.html",
    guidePath,
    "affiliate-disclosure/index.html",
    "ca/los-angeles/index.html",
    "co/denver/index.html",
  ]) {
    if (!fs.existsSync(path.join(distDir, required))) fail(`missing dist/${required}`);
  }

  const base = String(site.url || "").replace(/\/$/, "");
  const sitemap = fs.readFileSync(path.join(distDir, "sitemap.xml"), "utf8");
  const robots = fs.readFileSync(path.join(distDir, "robots.txt"), "utf8");
  const home = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
  const cityPage = fs.readFileSync(path.join(distDir, "ca/los-angeles/index.html"), "utf8");
  const denPage = fs.readFileSync(path.join(distDir, "co/denver/index.html"), "utf8");
  const guidePage = fs.readFileSync(path.join(distDir, guidePath), "utf8");
  for (const loc of [
    `${base}/`,
    `${base}/about/`,
    `${base}/guides/need-an-rv-this-weekend-how-to-find-a-last-minute-rv-rental/`,
    `${base}/ca/los-angeles/`,
    `${base}/co/denver/`,
  ]) {
    if (!sitemap.includes(`<loc>${loc}</loc>`)) fail(`sitemap.xml missing ${loc}`);
  }
  if (!robots.includes(`Sitemap: ${base}/sitemap.xml`)) {
    fail(`robots.txt missing Sitemap: ${base}/sitemap.xml`);
  }
  if (!home.includes(`${base}/`)) fail(`home page missing absolute URL ${base}/`);
  if (!home.includes(`"@type":"WebSite"`) && !home.includes(`"@type": "WebSite"`)) {
    fail("home page missing WebSite JSON-LD");
  }
  if (!cityPage.includes(`${base}/ca/los-angeles/`)) {
    fail(`city page missing absolute URL ${base}/ca/los-angeles/`);
  }
  if (!denPage.includes(`${base}/co/denver/`)) {
    fail(`city page missing absolute URL ${base}/co/denver/`);
  }
  if (!cityPage.includes("as listed on") || !denPage.includes("as listed on")) {
    fail("city pages must say that any price is labeled as listed on a date");
  }
  if (
    !(cityPage.includes("RVshare") && cityPage.includes("Outdoorsy")) ||
    !(denPage.includes("RVshare") && denPage.includes("Outdoorsy"))
  ) {
    fail("city pages must explain that peer-to-peer platforms (RVshare, Outdoorsy) show live inventory");
  }
  if (
    !guidePage.includes("Need an RV this weekend") ||
    !guidePage.includes("one-way") ||
    !guidePage.includes("live inventory") ||
    !guidePage.includes("RVshare")
  ) {
    fail("weekend rental guide is missing expected sections (title, one-way, live inventory, RVshare)");
  }
  const cityJsonFiles = fs.readdirSync(citiesDir).filter((name) => name.endsWith(".json"));
  for (const name of cityJsonFiles) {
    const cityData = JSON.parse(fs.readFileSync(path.join(citiesDir, name), "utf8"));
    const rel = `${String(cityData.state).toLowerCase()}/${cityData.citySlug}/index.html`;
    const pagePath = path.join(distDir, rel);
    if (!fs.existsSync(pagePath)) {
      fail(`${rel}: city page was not built`);
      continue;
    }
    const html = fs.readFileSync(pagePath, "utf8");
    const label = `${cityData.city}, ${cityData.state}`;
    const nav = html.match(/<nav class="breadcrumbs"[\s\S]*?<\/nav>/);
    if (!nav || !nav[0].includes(label)) {
      fail(`${rel}: visible breadcrumbs must include "${label}"`);
    }
    let foundList = false;
    for (const block of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
      let dataLd;
      try {
        dataLd = JSON.parse(block[1]);
      } catch {
        continue;
      }
      if (dataLd && dataLd["@type"] === "BreadcrumbList") {
        foundList = true;
        const names = (dataLd.itemListElement || []).map((item) => item.name);
        const items = (dataLd.itemListElement || []).map((item) => item.item || "");
        if (!names.includes(label)) {
          fail(`${rel}: BreadcrumbList JSON-LD must include "${label}"`);
        }
        const expectedUrl = `${base}/${String(cityData.state).toLowerCase()}/${cityData.citySlug}/`;
        if (!items.includes(expectedUrl)) {
          fail(`${rel}: BreadcrumbList JSON-LD must point at ${expectedUrl}`);
        }
      }
    }
    if (!foundList) fail(`${rel}: missing BreadcrumbList JSON-LD`);
  }
  if (prefix && (home.includes(`${prefix}/${prefix.replace(/^\//, "")}`) || cityPage.includes(`${prefix}/${prefix.replace(/^\//, "")}`))) {
    fail("built HTML doubled the path prefix");
  }
}

if (warnings.length) {
  console.log("Warnings:");
  warnings.forEach((w) => console.log("  -", w));
}
checkPrivacy(root, fail);

if (errors.length) {
  console.error(`\n${errors.length} problem(s):`);
  errors.forEach((e) => console.error("  -", e));
  process.exit(1);
}

const cityCount = fs.readdirSync(citiesDir).filter((n) => n.endsWith(".json")).length;
console.log(`OK: ${cityCount} city file(s), build succeeded, internal links and JSON-LD parsed.`);
