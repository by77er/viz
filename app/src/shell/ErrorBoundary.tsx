import { Component, type ErrorInfo, type ReactNode } from 'react'

/** Whether an error says that a file of the app did not load: each engine's words for a failed `import()`, and Vite's for a style sheet's. Pure. */
export function isMissingFile(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return /dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(text)
}

/** Reloading is what helps, whatever failed: a release replaced the file, or the network dropped it. */
export function ReloadButton() {
  return (
    <button className="vz-button" data-size="sm" onClick={() => window.location.reload()} data-testid="reload">
      Reload the page
    </button>
  )
}

/** Where something in `children` threw, `fallback` stands in its place, with the error, until `resetKey` is another; `onError` is told once. */
export class Boundary extends Component<{ children: ReactNode; fallback: (error: Error) => ReactNode; resetKey?: string; onError?: (error: Error) => void }, { error: Error | null; key: string | undefined }> {
  state = { error: null as Error | null, key: this.props.resetKey }

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  static getDerivedStateFromProps(props: { resetKey?: string }, state: { error: Error | null; key: string | undefined }) {
    return props.resetKey === state.key ? null : { error: null, key: props.resetKey }
  }

  // The console gets the error and the component stack, never props. Keep it so: a render error inside
  // the keys' secret dialog must not quote the secret it was given (review d83-keys, n-5).
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('viz: the page stopped', error, info.componentStack)
    this.props.onError?.(error)
  }

  render() {
    return this.state.error ? this.props.fallback(this.state.error) : this.props.children
  }
}

/** In a page's place, or a part's: what happened and the one thing that helps. */
export function StoppedPage({ error }: { error: Error }) {
  const missing = isMissingFile(error)
  return (
    <div className="vz-empty" role="alert" data-testid="page-error">
      <p className="vz-empty-title">
        <span className="vz-mark" data-state="critical" />
        {missing ? 'A part of this page did not load' : 'This page hit an error'}
      </p>
      <p>{missing ? 'viz was updated, or the connection dropped. Reload the page.' : "Reload the page. If it happens again, report this page's address and the message below."}</p>
      <div className="vz-controls">
        <ReloadButton />
      </div>
      {!missing && (
        <div className="vz-help wrap-anywhere" data-testid="page-error-message">
          {error.message || String(error)}
        </div>
      )}
    </div>
  )
}

/**
 * What a page shows when something in it threw (a component, or the chart's script on a result it cannot draw). Without it React
 * removes the whole page and leaves the document empty. The navigation stays: it is outside. Another address is another page
 * (`resetKey`): the error does not follow the person there.
 */
export function ErrorBoundary({ children, resetKey }: { children: ReactNode; resetKey: string }) {
  return (
    <Boundary
      resetKey={resetKey}
      fallback={(error) => (
        <div className="vz-page">
          <StoppedPage error={error} />
        </div>
      )}
    >
      {children}
    </Boundary>
  )
}
