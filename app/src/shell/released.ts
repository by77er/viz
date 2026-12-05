/**
 * The views this version offers a person: the shell's navigation, the command palette's "Go to"
 * commands and Help's sections list these and no others (README, "Released in this version").
 *
 * Dashboards and monitors were built, served and unlisted in the first release (D78), and are
 * listed since their fifth design re-review (design-system/reviews/app-v9/rereview-r5.md:
 * monitors approved; dashboards approved with changes, D-M4, fixed). Nothing else changed to list
 * them: serve.json and the gateway are as the first release had them.
 */
export type View = 'explore' | 'dashboards' | 'monitors' | 'help' | 'settings'

export const RELEASED_VIEWS: readonly View[] = ['explore', 'dashboards', 'monitors', 'help', 'settings']

export const isReleased = (view: View): boolean => RELEASED_VIEWS.includes(view)
