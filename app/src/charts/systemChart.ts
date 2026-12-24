/**
 * The design system's chart (design-system/src/chart.js, built into its dist/) and its press
 * script, as this app uses them.
 *
 * The chart is the system's own implementation of its Chart rules: slots and the colour map
 * ("what a person sees wins"), one Other band and one legend row, "Colour the eight largest"
 * offered only when it would change a colour (D73), direct labels, the readout in the foot,
 * zoom by button, the legend as a table of toggles, the text form, and the reserved height it
 * sets on itself (`--legend-rows`, `--legend-notes`) whenever it draws its legend. The app hands
 * it results and is told what a person does with it (Chart.tsx); it draws nothing of a chart and
 * changes nothing the chart writes.
 *
 * Both files are bundled with the app, so the page loads no script from anywhere but its own
 * origin. The press script is imported for its effect: it listens on the document.
 */
import '../../../design-system/dist/viz-press.js'

export { quantity, vzChart } from '../../../design-system/dist/viz-chart.mjs'
export type { Chart as SystemChart, ChartSeries, ChartSpec } from '../../../design-system/dist/viz-chart.mjs'
