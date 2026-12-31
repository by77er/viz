import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SEED_DASHBOARDS } from '../../mock/dashboards'
import { AppLink, placeOf } from '../shell/AppLink'
import { Note, noteBlocks, notePlain } from './Note'

describe('a text note is read as text, not printed as Markdown (D-M1)', () => {
  it('headings, paragraphs, lists and strong words are blocks and parts; no Markdown mark is left in the words', () => {
    const md = '## How to read this\n\nCPU is in cores. A pod above **1.2 cores** for an hour\nneeds a replica.\n\n- one\n- two *now*\n\n1. first\n2. second'
    const b = noteBlocks(md)
    expect(b.map((x) => x.kind)).toEqual(['heading', 'paragraph', 'list', 'list'])
    expect(b[1]!.lines[0]).toBe('CPU is in cores. A pod above **1.2 cores** for an hour needs a replica.')
    expect(b[3]!.ordered).toBe(true)
    expect(notePlain(md).join(' ')).toBe('How to read this CPU is in cores. A pod above 1.2 cores for an hour needs a replica. one two now first second')
  })
  it('the mock\'s note reads without its asterisks', () => {
    const note = SEED_DASHBOARDS.find((d) => d.spec.metadata.id === 'pod_capacity')!.spec.panels.notes as { content: string }
    expect(notePlain(note.content).join(' ')).not.toMatch(/\*|#/)
  })
})

describe('the links of a note', () => {
  const html = (markdown: string) => renderToStaticMarkup(createElement(Note, { markdown, level: 3 }))

  it('a list whose every item begins with a link is the system\'s list of links, each link its item\'s own child, with its words after it', () => {
    const on = html('- [Monitors](/monitors): who was told.\n- [Runbook](https://runbooks.example/a): what to do.')
    expect(on).toMatch(/<ul class="vz-links"><li><a class="vz-link" href="\/monitors">Monitors<\/a><span>: who was told\.<\/span><\/li><li><a class="vz-link" href="https:\/\/runbooks\.example\/a"/)
    // One item that is a sentence makes it prose, whatever the others are; so does an order.
    expect(html('- [Monitors](/monitors): who was told.\n- Look at [the runbook](/dashboards?id=r).')).toContain('<ul class="vz-text">')
    expect(html('1. [Monitors](/monitors)\n2. [Explore](/explore)')).toContain('<ol class="vz-text">')
    expect(html('- one\n- two')).toContain('<ul class="vz-text">')
  })

  it('an address of the app\'s own origin is a link in the same tab, any other opens a new one', () => {
    const link = (href: string) => renderToStaticMarkup(createElement(AppLink, { href, origin: 'https://viz.example', children: 'x' }))
    expect(link('https://viz.example/dashboards?id=a#b')).toBe('<a class="vz-link" href="/dashboards?id=a#b">x</a>')
    expect(link('/monitors')).toBe('<a class="vz-link" href="/monitors">x</a>')
    for (const other of ['https://viz.example.evil.test/monitors', 'http://viz.example/monitors', 'https://viz.example:8443/monitors', 'https://runbooks.example/a']) {
      expect(link(other), other).toBe(`<a class="vz-link" href="${other}" rel="noreferrer noopener" target="_blank">x</a>`)
    }
  })

  it('what is no web address and no path of the app is words, not a link', () => {
    for (const bad of ['javascript:alert(1)', '//elsewhere.example/', '/\\elsewhere.example', 'data:text/html,x', 'monitors']) {
      expect(placeOf(bad, 'https://viz.example'), bad).toBeNull()
      expect(html(`[x](${bad})`), bad).not.toContain('<a')
    }
  })
})
