// Post-build integration: injects a Content-Security-Policy <meta> into every HTML page.
//
// Adapted from kuml.dev (src/integrations/csp.mjs) and cloud.lapisproject.dev
// (scripts/harden-dist.mjs). This site is served by GitHub Pages, which neither sets
// custom HTTP response headers nor evaluates .htaccess, so the meta tag is the only
// layer available here. Consequence: frame-ancestors, report-uri and sandbox cannot be
// expressed (browsers ignore them in a meta-delivered policy), and HSTS / nosniff /
// X-Frame-Options are out of reach without a proxy in front of Pages.
//
// Inline <script> blocks (Astro inlines small bundles) are allowed by SHA-256 hash
// computed from the final HTML, so script-src needs no 'unsafe-inline'. Hashes are
// per page.
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

async function* walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith(".html")) yield p;
  }
}

const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

export function buildPolicy(hashes) {
  return [
    "default-src 'none'",
    `script-src 'self' ${[...hashes].sort().join(" ")}`.trim(),
    // Stylesheets are emitted as files (build.inlineStylesheets: 'never') and the
    // markup carries no style="" attributes, so no 'unsafe-inline' is needed.
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    // Same-origin only: /plugins/index.json and the manifests.
    "connect-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    // The submission form never posts anywhere; it opens a pre-filled GitHub issue
    // in a new tab (a navigation, not a form submission).
    "form-action 'self'",
  ].join("; ");
}

export default function cspIntegration() {
  return {
    name: "plugins-kuml-csp",
    hooks: {
      "astro:build:done": async ({ dir }) => {
        const root = fileURLToPath(dir);
        let pages = 0;
        for await (const file of walk(root)) {
          let html = await readFile(file, "utf8");
          const hashes = new Set();
          for (const m of html.matchAll(SCRIPT_RE)) {
            const attrs = m[1];
            if (/\bsrc\s*=/.test(attrs)) continue; // external: covered by 'self'
            const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase();
            if (type && type !== "module" && type !== "text/javascript") continue; // data block
            hashes.add(`'sha256-${createHash("sha256").update(m[2], "utf8").digest("base64")}'`);
          }
          const meta =
            `<meta http-equiv="Content-Security-Policy" content="${buildPolicy(hashes)}">` +
            `<meta name="referrer" content="strict-origin-when-cross-origin">`;
          if (!/<meta charset=[^>]*>/i.test(html)) {
            throw new Error(`[plugins-kuml-csp] no <meta charset> in ${file}; cannot inject CSP`);
          }
          html = html.replace(/(<meta charset=[^>]*>)/i, `$1${meta}`);
          await writeFile(file, html);
          pages++;
        }
        console.log(`[plugins-kuml-csp] CSP meta injected into ${pages} HTML pages`);
      },
    },
  };
}
