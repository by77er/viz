// One documentation page as HTML: the design system's page (vz-page, vz-page-head, vz-sections) beside the contents (Docs in
// design-system/project/components). No inline script or style, so the page's policy can forbid both. Every link to another
// file is a path on this origin; the absolute URLs the text names are written with the canonical origin, which the gateway
// replaces with its own when it serves another (deploy/gateway/src/site.ts).
import { escapeHtml as e } from './markdown.mjs'

/**
 * @param {{ path: string, title: string, description: string, html: string, toc: { id: string, text: string }[] }} page
 * @param {{ path: string, title: string }[]} pages  every page, in contents order
 * @param {{ css: string, js: string, font: string, origin: string }} assets
 */
export function pageHtml(page, pages, assets) {
  const contents = pages
    .map((p) => {
      const here = p.path === page.path
      const sections = here && page.toc.length ? `<ul>${page.toc.map((t) => `<li><a href="#${e(t.id)}">${e(t.text)}</a></li>`).join('')}</ul>` : ''
      return `<li><a href="${e(p.path)}"${here ? ' aria-current="page"' : ''}>${e(p.title)}</a>${sections}</li>`
    })
    .join('')
  const title = page.path === '/docs' ? 'viz documentation' : `${page.title} · viz documentation`
  return `<!doctype html>
<html lang="en" class="vz">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${e(title)}</title>
<meta name="description" content="${e(page.description)}">
<link rel="canonical" href="${e(assets.origin + page.path)}">
<link rel="alternate" type="text/markdown" href="${e(page.path)}.md">
<link rel="describedby" type="text/markdown" href="/llms.txt">
<link rel="service-desc" type="application/json" href="/openapi.json">
<link rel="api-catalog" href="/.well-known/api-catalog">
<link rel="preload" href="${e(assets.font)}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${e(assets.css)}">
<script src="${e(assets.js)}" defer></script>
</head>
<body>
<a href="#main" class="vz-button vz-skip">Skip to the page</a>
<nav class="vz-nav" aria-label="Site"><span class="vz-nav-name">viz</span><a href="/docs"${page.path === '/docs' ? ' aria-current="page"' : ''}>Documentation</a><a href="/docs/mcp"${page.path === '/docs/mcp' ? ' aria-current="page"' : ''}>MCP</a><a href="/" class="vz-nav-end">Open viz</a></nav>
<div class="vz-docs">
<details class="vz-docs-toc"><summary>Contents</summary><nav aria-label="Documentation"><ul>${contents}</ul></nav></details>
<main class="vz-page vz-docs-page" id="main">
<header class="vz-page-head"><div><h1 class="vz-page-title">${e(page.title)}</h1><p class="vz-page-sub">${e(page.description)}</p></div><a class="vz-link" href="${e(page.path)}.md">This page as Markdown</a></header>
<div class="vz-sections">${page.html}</div>
</main>
</div>
</body>
</html>
`
}
