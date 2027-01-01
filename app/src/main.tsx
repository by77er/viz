import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { OAUTH_APPROVAL_PATH } from '../../contracts/oauth'
import { installScrollKeeper } from './lib/scrollKeeper'
import { router } from './router'
import { CommandsProvider } from './shell/commands'
import { SessionProvider } from './shell/session'
import { ThemeProvider } from './shell/theme'
// The design system first (tokens, components, fonts), then the app's own layout.
import '../../design-system/dist/viz.css'
import './app.css'

const root = document.getElementById('root')!

/** The app: every document but the approval page. */
function startApp(): void {
  // A query's answer reaches the components that read it at the end of the task that resolved it, not in a task of its own after
  // it (react-query's default, `setTimeout(0)`): a task posted after the answer could run after a frame, and the chart it draws would
  // wait for the frame after that (review round 4, M-B1: a monitor's chart painted after its answer). Updates are still batched
  // within the task.
  notifyManager.setScheduler(queueMicrotask)

  const queryClient = new QueryClient({
    // When something is read again is for lib/readAgain.ts to say, and whether viz can be reached for lib/connection.ts: a request is
    // made whatever the browser thinks of its network ('always'; by default it would wait in silence until the browser says "online").
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false, networkMode: 'always' } },
  })

  // Before the app draws: a reload is put back where the page was scrolled to, in the frame its layout is drawn.
  installScrollKeeper()

  // The first number format a document makes costs about 50 ms at 4x CPU (the browser loads its number data), and the first is
  // otherwise made by the first chart drawn: profiled as most of a monitor's chart paint and of a dashboard's first chart (the third
  // design review, M-B1 and D-B2). Made here when the page is first idle instead, before any answer can arrive. It draws nothing.
  const warmNumbers = () => void new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(1.5)
  if ('requestIdleCallback' in window) requestIdleCallback(warmNumbers, { timeout: 1000 })
  else setTimeout(warmNumbers, 0)

  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          {/* Signing out drops everything that was fetched with the key. */}
          <SessionProvider onChange={() => queryClient.clear()}>
            <CommandsProvider>
              <RouterProvider router={router} />
            </CommandsProvider>
          </SessionProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </StrictMode>,
  )
}

if (window.location.pathname === OAUTH_APPROVAL_PATH) {
  // The page an application's sign-in opens (D107), in a chunk of its own: no session, no router, no shell, and nothing of the tenant's.
  void import('./connect/start').then(
    (m) => m.start(root),
    () => {
      root.textContent = 'This page could not be loaded, so nothing can be approved on it. Load it again.'
    },
  )
} else startApp()
