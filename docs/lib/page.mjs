// One documentation page as HTML: the design system's page (vz-page, vz-page-head, vz-sections) beside the contents (Docs in
// design-system/project/components). No inline script or style, so the page's policy can forbid both. Every link to another
// file is a path on this origin; the absolute URLs the text names are written with the canonical origin, which the gateway
// replaces with its own when it serves another (deploy/gateway/src/site.ts).
import { escapeHtml as e } from './markdown.mjs'

/** This page's sections in the contents: its "##" headings, each with its "###" ones under it when the page lists them. */
function sections(toc) {
  const out = []
  for (const t of toc) {
    if (t.level === 3 && out.length) out[out.length - 1].children.push({ ...t, children: [] })
    else out.push({ ...t, children: [] })
  }
  const li = (t) => `<li><a href="#${e(t.id)}">${e(t.text)}</a>${t.children.length ? `<ul>${t.children.map(li).join('')}</ul>` : ''}</li>`
  return out.length ? `<ul>${out.map(li).join('')}</ul>` : ''
}

/**
 * @param {{ path: string, title: string, description: string, html: string, toc: { id: string, text: string, level: number }[] }} page
 * @param {{ path: string, title: string }[]} pages  every page, in contents order
 * @param {{ css: string, js: string, font: string, origin: string }} assets
 * @param {{ notFound?: boolean, moved?: boolean }} [opts]  notFound: the docs' 404, with no canonical address, no Markdown twin and no
 *   page of the contents current. moved: a page whose text went elsewhere, which search engines are to forget
 */
export function pageHtml(page, pages, assets, opts = {}) {
  const contents = pages
    .map((p) => {
      const here = p.path === page.path
      return `<li><a href="${e(p.path)}"${here ? ' aria-current="page"' : ''}>${e(p.title)}</a>${here ? sections(page.toc) : ''}</li>`
    })
    .join('')
  const title = opts.notFound ? `${page.title} · viz documentation` : page.path === '/docs' ? 'viz documentation' : `${page.title} · viz documentation`
  // The bar marks the section the page is in (review 2, N11): MCP for /docs/mcp and its catalog, Documentation for every other page.
  const mcp = page.path === '/docs/mcp' || page.path.startsWith('/docs/mcp/')
  const current = (path, href, inSection) => (path === href ? ' aria-current="page"' : inSection ? ' aria-current="true"' : '')
  const twin = opts.notFound ? '' : `<a class="vz-link" href="${e(page.path)}.md">This page as Markdown</a>`
  const links = opts.notFound
    ? ''
    : `${opts.moved ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${e(assets.origin + page.path)}">`}
<link rel="alternate" type="text/markdown" href="${e(page.path)}.md">
`
  return `<!doctype html>
<html lang="en" class="vz">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${e(title)}</title>
<meta name="description" content="${e(page.description)}">
${links}<link rel="describedby" type="text/markdown" href="/llms.txt">
<link rel="service-doc" href="/docs/mcp">
<link rel="service-desc" type="application/json" href="/openapi.json">
<link rel="api-catalog" href="/.well-known/api-catalog">
<link rel="preload" href="${e(assets.font)}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${e(assets.css)}">
<script src="${e(assets.js)}" defer></script>
</head>
<body>
<a href="#main" class="vz-button vz-skip">Skip to the page</a>
<nav class="vz-nav" aria-label="Site"><a class="vz-nav-name" href="/docs">viz</a><a href="/docs"${current(page.path, '/docs', !mcp)}>Documentation</a><a href="/docs/mcp"${current(page.path, '/docs/mcp', mcp)}>MCP</a><a href="/" class="vz-nav-end">Open viz</a></nav>
<div class="vz-docs">
<details class="vz-docs-toc"><summary>Contents <span class="vz-docs-toc-count">· ${pages.length} pages</span></summary><nav aria-label="Documentation"><ul>${contents}</ul></nav><button type="button" class="vz-button vz-docs-toc-close" data-size="sm" data-close-contents hidden>Close contents</button></details>
<main class="vz-page vz-docs-page" id="main">
<header class="vz-page-head"><div><h1 class="vz-page-title">${e(page.title)}</h1><p class="vz-page-sub">${e(page.description)}</p></div>${twin}</header>
<div class="vz-sections">${page.html}</div>
</main>
</div>
</body>
</html>
`
}
