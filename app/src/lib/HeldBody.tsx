import { Component, createRef, type ReactNode } from 'react'

/**
 * A panel's body whose contents are replaced by others (the chart by the table, the waiting chart's place by the chart): it keeps its
 * height until the new contents have been laid out.
 *
 * WebKit lays the page out in the middle of such a change: before it gives the rows of a table their boxes it works out how wide the
 * table's container is (a container query), and at that moment the old contents are gone and the new ones have no height. The page is
 * then shorter by the whole body, and one that is scrolled below its new end is moved up and stays there (on a phone, Explore from
 * 484 px to 212 when the chart became a table). Other browsers lay it out once, when it is whole.
 */
export class HeldBody extends Component<{ form: string; view: string; children: ReactNode }> {
  private readonly body = createRef<HTMLDivElement>()

  /** Before the old contents go. A layout in the middle can come before the styles of what is inside the container are worked out, so the height is laid out here already. */
  getSnapshotBeforeUpdate(before: { form: string }): boolean {
    const el = this.body.current
    if (before.form === this.props.form || !el) return false
    el.style.minHeight = `${el.offsetHeight}px`
    void el.offsetHeight
    return true
  }

  componentDidUpdate(_props: unknown, _state: unknown, held: boolean) {
    const el = this.body.current
    if (!held || !el) return
    void el.offsetHeight // the layout, now and not in the frame, with the height held
    el.style.minHeight = ''
  }

  render() {
    return (
      <div className="vz-panel-body region" data-view={this.props.view} ref={this.body}>
        {this.props.children}
      </div>
    )
  }
}
