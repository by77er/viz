import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from '../shell/ErrorBoundary'
import { readRequest } from './api'
import { ConnectPage } from './ConnectPage'
import './connect.css'

/**
 * Draws the approval page (D107). Not a route of the app: the router writes an address back in its own form, and this
 * one holds an application's request, which control must read as it was sent; and the shell around a route is a
 * way out of a page that asks one question.
 */
export function start(root: HTMLElement): void {
  // Anyone can write this page's address. Its fragment could scroll the page past what it says and move the focus onto a control.
  if (window.location.hash !== '') window.history.replaceState(null, '', window.location.pathname + window.location.search)
  document.title = 'Connection request · viz'
  const { search } = window.location
  createRoot(root).render(
    <StrictMode>
      <ErrorBoundary resetKey="">
        <ConnectPage search={search} first={readRequest(search)} />
      </ErrorBoundary>
    </StrictMode>,
  )
}
