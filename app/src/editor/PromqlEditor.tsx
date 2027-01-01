import { memo, useEffect, useRef } from 'react'
import { Compartment, EditorState, Prec } from '@codemirror/state'
import { EditorView, getTooltip, keymap, placeholder as placeholderExt, repositionTooltips, showTooltip, tooltips, ViewPlugin, type Rect, type TooltipView } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete'
import { bracketMatching, ensureSyntaxTree } from '@codemirror/language'
import { PromQLExtension } from '@prometheus-io/codemirror-promql'
import type { PromClient } from '../api/client'
import { countRender } from '../lib/renders'
import { completionClient } from './promClient'

// The design system's query well does not colour tokens by type: the query is one ink, and
// only an error is marked. Every value below is a design token.
const critical = 'var(--status-critical)'
const underline = (color: string) => ({
  backgroundImage: 'none',
  textDecoration: `underline ${color}`,
  textDecorationThickness: 'var(--stroke)',
  textDecorationSkipInk: 'none',
  textUnderlineOffset: 'var(--space-half)',
})

const theme = EditorView.theme({
  // The type is the query well's (vz-query: the code style, and body size with a coarse pointer); the editor inherits it.
  '&': { color: 'var(--ink)', backgroundColor: 'transparent', font: 'inherit' },
  '&.cm-focused': { outline: 'none' },
  '.cm-content': { padding: '0', caretColor: 'var(--ink)', font: 'inherit' },
  '.cm-line': { padding: '0' },
  '.cm-scroller': { font: 'inherit', overflowX: 'auto' },
  '.cm-placeholder': { color: 'var(--ink-muted)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ink)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--rule)',
  },
  '&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket': { backgroundColor: 'var(--rule)', color: 'inherit' },
  // The suggestions, their details and an error's tooltip open from the editor and belong to it: the popover layer (design system,
  // Layers), over the page and a floating notice, under a scrim. They are drawn in the document's body, fixed to the window (below),
  // so no box round the editor clips them. Nothing is clipped here either: the details stand beside the list, outside its box.
  '.cm-tooltip': {
    zIndex: 'var(--layer-popover)',
    border: 'none',
    borderRadius: 'var(--radius-3)',
    backgroundColor: 'var(--raised)',
    color: 'var(--ink)',
    boxShadow: 'var(--shadow-overlay)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { font: 'var(--text-data)', maxHeight: 'calc(var(--row) * 8)', padding: 'var(--space-1)', boxSizing: 'border-box' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '0 var(--space-2)', lineHeight: 'var(--row)', borderRadius: 'var(--radius-2)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--hover)', color: 'var(--ink)' },
  '.cm-completionDetail': { color: 'var(--ink-muted)', fontStyle: 'normal', marginLeft: 'var(--space-3)' },
  '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: 'var(--text-data-strong-weight)' },
  '.cm-completionInfo': { padding: 'var(--space-1) var(--space-2)', font: 'var(--text-small)', maxWidth: 'calc(var(--overlay-min) * 2)' },
  // Where the details do not fit beside the list (a phone), they stand past its far edge, or past the well when there is no room there:
  // never over the options, never over the query (placeDetails, below)
  '.cm-tooltip.cm-completionInfo.cm-completionInfo-below': { top: 'calc(100% + var(--space-1))', left: '0', minWidth: '100%', overflowY: 'auto' },
  '.cm-tooltip.cm-completionInfo.cm-completionInfo-above': { bottom: 'calc(100% + var(--space-1))', left: '0', minWidth: '100%', overflowY: 'auto' },
  '.cm-tooltip.cm-completionInfo.cm-completionInfo-past-well': { left: '0', minWidth: '100%', overflowY: 'auto' },
  // A finger needs a touch-sized row (design system, Menu): the rows grow to control-touch, and the list shows six of them, about the
  // height the eight fine rows take
  '@media (pointer: coarse)': {
    '.cm-tooltip.cm-tooltip-autocomplete > ul': { maxHeight: 'calc(var(--control-touch) * 6 + var(--space-2))' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { lineHeight: 'var(--control-touch)' },
  },
  '.cm-diagnostic': { padding: 'var(--space-1) var(--space-2)', font: 'var(--text-small)', borderLeft: 'none' },
  '.cm-lintRange-error': underline(critical),
  '.cm-lintRange-warning, .cm-lintRange-info, .cm-lintRange-hint': underline('var(--ink-muted)'),
  '.cm-lintPoint:after': { borderBottomColor: critical },
})

/** The query well round the editor (`vz-query`), and how far a tooltip stays from it: its focus ring, then space-1. */
function wellOf(view: EditorView): { box: DOMRect; clear: number } {
  const host = view.dom.closest('.vz-query') ?? view.dom, css = getComputedStyle(host)
  const clear = (parseFloat(css.outlineWidth) || 0) + (parseFloat(css.outlineOffset) || 0) + (parseFloat(css.getPropertyValue('--space-1')) || 0)
  return { box: host.getBoundingClientRect(), clear }
}

/**
 * The room CodeMirror places the editor's tooltips in: the visual viewport, which a phone's on-screen keyboard shrinks while the layout
 * viewport stays as it was, less the page gutter on every side (space-4 below breakpoint-narrow, space-6 above, as `vz-page`), so a
 * tooltip's corners and shadow are never cut at the window's edge.
 */
export function tooltipRoom(view: EditorView): Rect {
  const win = view.dom.ownerDocument.defaultView ?? window, vv = win.visualViewport
  const root = getComputedStyle(view.dom.ownerDocument.documentElement), px = (name: string) => parseFloat(root.getPropertyValue(name)) || 0
  const left = vv ? vv.offsetLeft : 0, top = vv ? vv.offsetTop : 0, width = vv ? vv.width : win.innerWidth, height = vv ? vv.height : win.innerHeight
  const gutter = width < px('--breakpoint-narrow') ? px('--space-4') : px('--space-6')
  return { left: left + gutter, top: top + gutter, right: left + width - gutter, bottom: top + height - gutter }
}

/**
 * Where a suggestion's details go. Beside the list when they fit, level with the selected option (as CodeMirror places them). Where they
 * do not (a phone), CodeMirror would lay them over the options below the selected one. Here they stand past the list's far edge (under it,
 * or over it when the list has opened above the editor), or past the well, on the list's other side and clear of the well's ring, when
 * only that side has room for them whole. When neither has, they take the side with more room and scroll in it; fitToRoom has kept room
 * on the list's side by shortening the list. Either way they cover neither an option nor the query. `tooltip` is the list's own box,
 * which CodeMirror passes after the documented arguments.
 */
export function placeDetails(view: EditorView, list: Rect, option: Rect, info: Rect, space: Rect, tooltip?: HTMLElement): { style?: string; class?: string } {
  const width = info.right - info.left, box = tooltip?.querySelector<HTMLElement>('.cm-completionInfo')
  const height = box ? box.scrollHeight : info.bottom - info.top
  const onRight = space.right - list.right, onLeft = list.left - space.left
  if (width <= onRight || width <= onLeft) {
    const right = width <= onRight
    const top = Math.max(space.top, Math.min(option.top, space.bottom - height)) - list.top
    return { style: `top: ${top}px; max-width: ${right ? onRight : onLeft}px`, class: right ? 'cm-completionInfo-right' : 'cm-completionInfo-left' }
  }
  const above = !!tooltip?.classList.contains('cm-tooltip-above'), { box: well, clear } = wellOf(view)
  const gap = rootPx(view, '--space-1')
  const far = (above ? list.top - space.top : space.bottom - list.bottom) - gap
  const pastWell = above ? space.bottom - (well.bottom + clear) : well.top - clear - space.top
  const maxWidth = `max-width: min(calc(var(--overlay-min) * 2), ${space.right - list.left}px)`
  if (far >= height || (pastWell < height && far >= pastWell)) return { style: `${maxWidth}; max-height: ${Math.max(0, far)}px`, class: above ? 'cm-completionInfo-above' : 'cm-completionInfo-below' }
  // past the well, placed from the list's own box (the details are inside it)
  const edge = above ? `top: ${well.bottom + clear - list.top}px` : `bottom: ${list.bottom - (well.top - clear)}px`
  return { style: `${edge}; ${maxWidth}; max-height: ${pastWell}px`, class: 'cm-completionInfo-past-well' }
}

/** A length token's value in pixels, read from the document's root. */
function rootPx(view: EditorView, name: string): number {
  return parseFloat(getComputedStyle(view.dom.ownerDocument.documentElement).getPropertyValue(name)) || 0
}

/**
 * The editor's tooltips open from the box the editor sits in (the query well), clear of its focus ring by space-1, not from the line inside
 * it: anchored on the line, the list's top edge lay over the well's padding and ring, and an error's tooltip over the well and, on a phone,
 * over Run query beside it (design review, M1). CodeMirror lets a tooltip view say where it is anchored (`getCoords`); the completion and
 * hover packages make the views, so each is given one once it exists, before it is first measured (an update listener runs before the
 * measure CodeMirror schedules). The anchor grows to the well's box, so CodeMirror's choice of below or above, and its fit to the window,
 * are made against the well. The list keeps the cursor's left edge. An error's tooltip starts at the well's left edge (its anchor keeps the
 * error's right edge, inside the editor, or CodeMirror takes it for scrolled away and hides it) and is no wider than the well, so it lies
 * over or under the well alone, never over a control beside it.
 */
function anchorOnWell(view: EditorView, pos: number, fromWellEdge: boolean): Rect {
  const at = view.coordsAtPos(pos), { box, clear } = wellOf(view)
  const left = fromWellEdge || !at ? box.left : at.left
  return { left, right: at ? at.right : box.right, top: Math.min(at?.top ?? box.top, box.top - clear), bottom: Math.max(at?.bottom ?? box.bottom, box.bottom + clear) }
}

/**
 * Fits a tooltip to the room (tooltipRoom): no wider than the room (an error's tooltip no wider than the well either), and, for the list,
 * short enough that its details have room on the same side of the well (design review, m2): where the larger side cannot hold the list,
 * space-1 and at least two touch rows' height of details (or half the side, if that is less), the list gives up rows for them. Run at
 * every update, before CodeMirror measures, and when the visual viewport changes.
 */
function fitToRoom(view: EditorView, tv: TooltipView) {
  const room = tooltipRoom(view), { dom } = tv
  if (dom.classList.contains('cm-tooltip-hover')) {
    dom.style.maxWidth = `${Math.min(wellOf(view).box.width, room.right - room.left)}px`
    return
  }
  if (!dom.classList.contains('cm-tooltip-autocomplete')) return
  dom.style.maxWidth = `${room.right - room.left}px`
  const ul = dom.querySelector<HTMLElement>(':scope > ul')
  dom.style.maxHeight = ''
  if (!ul) return
  ul.style.maxHeight = ''
  const { box, clear } = wellOf(view), gap = rootPx(view, '--space-1')
  const side = Math.max(box.top - clear - room.top, room.bottom - (box.bottom + clear))
  const reserve = Math.min(rootPx(view, '--control-touch') * 2, (side - gap) / 2)
  const cap = Math.floor(side - gap - reserve)
  if (parseFloat(getComputedStyle(ul).maxHeight) > cap && cap > 0) ul.style.maxHeight = dom.style.maxHeight = `${cap}px`
}

const tooltipsClearOfWell = EditorView.updateListener.of((u) => {
  for (const t of u.state.facet(showTooltip)) {
    const tv = t && getTooltip(u.view, t)
    if (!tv) continue
    fitToRoom(u.view, tv)
    if (tv.getCoords) continue
    if (tv.dom.classList.contains('cm-tooltip-autocomplete')) tv.getCoords = (pos) => anchorOnWell(u.view, pos, false)
    // the hover host passes getCoords on from what it holds, through a getter: the anchor is set on this view itself
    else if (tv.dom.classList.contains('cm-tooltip-hover')) Object.defineProperty(tv, 'getCoords', { value: (pos: number) => anchorOnWell(u.view, pos, true), configurable: true })
  }
})

/** A phone's keyboard opening or closing changes the visual viewport alone: the tooltips are placed again in the room it leaves. */
const followVisualViewport = ViewPlugin.define((view) => {
  const vv = (view.dom.ownerDocument.defaultView ?? window).visualViewport
  const again = () => {
    for (const t of view.state.facet(showTooltip)) {
      const tv = t && getTooltip(view, t)
      if (tv) fitToRoom(view, tv)
    }
    repositionTooltips(view)
  }
  vv?.addEventListener('resize', again)
  vv?.addEventListener('scroll', again)
  return { destroy: () => { vv?.removeEventListener('resize', again); vv?.removeEventListener('scroll', again) } }
})

export interface PromqlEditorHandle {
  /** Focus the editor; with a position, put the cursor at that character (0-based). */
  focus(at?: number): void
  /** The text in the editor now. */
  getValue(): string
  /**
   * Where the editor's PromQL parser finds the first syntax error (0-based), when the text in
   * the editor is still `query`; null when it finds none, or the text has changed since.
   */
  syntaxErrorAt(query: string): number | null
}

/** The first error node of the parse tree, or null. */
export function firstSyntaxError(state: EditorState): number | null {
  const tree = ensureSyntaxTree(state, state.doc.length, 200)
  if (!tree) return null
  let at: number | null = null
  tree.iterate({
    enter: (node) => {
      if (at !== null) return false
      if (node.type.isError) {
        at = node.from
        return false
      }
      return undefined
    },
  })
  return at
}

interface Props {
  /**
   * The committed query (the URL's). The editor owns the text being typed: this prop only
   * replaces the document when it changes from outside (navigation, an example link).
   */
  value: string
  /** What was typed over `value` before the page was loaded again: the text the editor starts with. */
  draft?: string
  /** Ctrl/Cmd+Enter. */
  onRun: () => void
  client: PromClient
  handleRef?: React.RefObject<PromqlEditorHandle | null>
  /** The page's query window (epoch seconds), read by autocomplete at each lookup. */
  rangeRef?: React.RefObject<{ start: number; end: number } | null>
  /** Called once, when the editor and its handle exist (it is a lazily loaded chunk). */
  onReady?: () => void
}

/**
 * The editor keeps its own text. Nothing outside it is told about a keystroke: the page
 * reads the text when the query is run (`handleRef.current.getValue()`), so typing renders
 * nothing in React (design review B3). The extensions are built once per editor, and the
 * autocomplete source once per connection.
 */
export default memo(function PromqlEditor({ value, draft, onRun, client, handleRef, rangeRef, onReady }: Props) {
  countRender('PromqlEditor')
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const langCompartment = useRef(new Compartment())
  const cb = useRef({ onRun })
  cb.current = { onRun }

  const promqlExtension = (c: PromClient) =>
    new PromQLExtension().setComplete({ remote: completionClient(c, { range: () => rangeRef?.current ?? null }), maxMetricsMetadata: 10000 }).asExtension()

  useEffect(() => {
    const view = new EditorView({
      parent: hostRef.current!,
      state: EditorState.create({
        doc: draft ?? value,
        extensions: [
          history(),
          closeBrackets(),
          bracketMatching(),
          // The list shows eight rows; it is rebuilt on every keystroke while it is open, so it
          // renders five screens of options rather than ten (design review B3). Arrow keys move
          // the rendered window, so every option stays reachable.
          autocompletion({ icons: false, maxRenderedOptions: 40, positionInfo: placeDetails }),
          theme,
          // In the body, fixed to the window: the query well clips what overflows it (it scrolls the editor sideways, not itself), so
          // a tooltip placed inside the editor was cut to the well's one line (D96). CodeMirror moves a fixed tooltip with the page.
          tooltips({ parent: document.body, position: 'fixed', tooltipSpace: tooltipRoom }),
          tooltipsClearOfWell,
          followVisualViewport,
          placeholderExt('rate(http_requests_total[5m])'),
          // tabindex: the well scrolls sideways, and a scrolling region must hold something focusable.
          EditorView.contentAttributes.of({ 'aria-label': 'PromQL query', 'aria-multiline': 'true', spellcheck: 'false', tabindex: '0' }),
          Prec.highest(
            keymap.of([
              {
                key: 'Mod-Enter',
                run: () => {
                  cb.current.onRun()
                  return true
                },
              },
            ]),
          ),
          keymap.of([...closeBracketsKeymap, ...completionKeymap, ...historyKeymap, ...defaultKeymap]),
          langCompartment.current.of(promqlExtension(client)),
        ],
      }),
    })
    viewRef.current = view
    if (handleRef)
      handleRef.current = {
        focus: (at) => {
          view.focus()
          if (at !== undefined) {
            const anchor = Math.max(0, Math.min(view.state.doc.length, at))
            view.dispatch({ selection: { anchor }, scrollIntoView: true })
          }
        },
        getValue: () => view.state.doc.toString(),
        syntaxErrorAt: (query) => (view.state.doc.toString().trim() === query.trim() ? firstSyntaxError(view.state) : null),
      }
    onReady?.()
    return () => {
      view.destroy()
      viewRef.current = null
      if (handleRef) handleRef.current = null
    }
    // Created once; value and client are synchronised by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // External value changes (URL navigation, example queries).
  const given = useRef(value)
  useEffect(() => {
    if (given.current === value) return
    given.current = value
    const view = viewRef.current
    if (view && view.state.doc.toString() !== value) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } })
    }
  }, [value])

  // A new key -> a new autocomplete source.
  const firstClient = useRef(client)
  useEffect(() => {
    if (firstClient.current === client) return
    firstClient.current = client
    viewRef.current?.dispatch({ effects: langCompartment.current.reconfigure(promqlExtension(client)) })
  }, [client])

  return <div ref={hostRef} data-testid="query-editor" />
})
