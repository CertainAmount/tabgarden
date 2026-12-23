#!/usr/bin/env node
// The outside hosts a page may talk to = the services the privacy policy names (2026-12-23, audit
// improve/2026-12-22-guideline-vs-device-audit.md row 7: nothing compared the two). Google Publisher Policies ask for a
// privacy policy that discloses the data collection, sharing and usage of the site's own code and of others'.
//   allowed  every https host of the Content-Security-Policy in build.mjs and of its <script src>, <img src>, <iframe src>
//            and preload/stylesheet <link> templates
//   code     every https address handed to fetch, import, importScripts, new Worker, sendBeacon, WebSocket or .src in src/
//   named    HOSTS below: host → the words of content/en/_privacy.md that name the service (and, for a host that only ads
//            use, `ads: true`: the policy must then speak of it as a thing of the future until ads are on)
// A host outside HOSTS, or a HOSTS row whose words are gone from the policy, fails.
// Usage: node tests/privacy-hosts.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HOSTS = {
  'static.cloudflareinsights.com': { words: 'Cloudflare Web Analytics' },
  'cloudflareinsights.com': { words: 'Cloudflare Web Analytics' },
  'pagead2.googlesyndication.com': { words: 'Google AdSense', ads: true },
};
const LOADS = /<(?:script|img|iframe)\b[^>]*?\bsrc="(https:\/\/[^/"$?]+)|<link\b(?=[^>]*rel="(?:stylesheet|preload|preconnect|modulepreload|icon)")[^>]*?href="(https:\/\/[^/"$?]+)/g;
const CALLS = /(?:\b(?:fetch|import|importScripts|sendBeacon)\s*\(\s*|new\s+(?:Worker|SharedWorker|WebSocket|EventSource)\s*\(\s*|\bfrom\s+|\.src\s*=\s*)["'`]((?:https|wss):\/\/[^/"'`$?]+)/g;
const host = (u) => u.replace(/^\w+:\/\//, '').toLowerCase();
export function hostsOf(build, src) {
  const out = new Set();
  const csp = build.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
  assert.ok(csp, 'privacy-hosts: no Content-Security-Policy found in build.mjs (the place this check reads moved)');
  for (const m of csp[1].matchAll(/https:\/\/[a-z0-9.*-]+/gi)) out.add(host(m[0]));
  for (const m of build.matchAll(LOADS)) out.add(host(m[1] || m[2]));
  for (const text of src) for (const m of text.matchAll(CALLS)) out.add(host(m[1]));
  return [...out].sort();
}
export function problems(hosts, policy, table = HOSTS) {
  const bad = [];
  for (const h of hosts) {
    if (!table[h]) bad.push(`${h} is used by the site but no row of HOSTS names its service: add the service to content/en/_privacy.md (what it receives, why, where), then the row`);
    else if (!policy.includes(table[h].words)) bad.push(`${h}: content/en/_privacy.md no longer says "${table[h].words}"`);
  }
  for (const h of Object.keys(table)) if (!hosts.includes(h)) bad.push(`${h} is in HOSTS but the site does not use it any more: take the row out and check the policy still tells the truth`);
  return bad;
}
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.m?js$/.test(e.name) ? [path.join(d, e.name)] : []));
const build = fs.readFileSync(path.join(SITE, 'build.mjs'), 'utf8');
const files = walk(path.join(SITE, 'src'));
const src = files.map((f) => fs.readFileSync(f, 'utf8'));
const policy = fs.readFileSync(path.join(SITE, 'content/en/_privacy.md'), 'utf8');
const hosts = hostsOf(build, src);
assert.deepEqual(problems(hosts, policy), [], 'privacy-hosts: the policy and the site disagree');

// ---------- broken on purpose ----------
let n = 0;
const fails = (b, s, p, why) => { assert.ok(problems(hostsOf(b, s), p).length, `${why} not caught`); n++; };
fails(build.replace("connect-src 'self' blob:", "connect-src 'self' https://api.example.org blob:"), src, policy, 'a new host in the policy header');
fails(build + '`<script src="https://cdn.example.org/x.js"></script>`', src, policy, 'a script from a new host');
fails(build, [...src, "await fetch('https://api.example.org/v1')"], policy, 'a request to a new host in src/');
fails(build, [...src, 'const m = await import("https://cdn.example.org/m.js")'], policy, 'an import from a new host');
fails(build, src, policy.replaceAll('Cloudflare Web Analytics', 'a counter'), 'the statistics service gone from the policy');
fails(build.replaceAll('static.cloudflareinsights.com', 'static.example.org'), src, policy, 'a host changed');
assert.deepEqual(problems(hostsOf(build, [...src, "// see https://example.org/spec\nconst NS = 'https://example.org/ns';"]), policy), [], 'an address in a comment or a namespace refused'); n++;
console.log(`privacy-hosts.test: ${hosts.length} outside hosts (${hosts.join(', ')}) in build.mjs and ${files.length} files of src/, each named in the privacy policy; ${n} broken copies judged as written`);
