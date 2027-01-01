/**
 * The main module of the tests against the real query service (vitest.real.config.ts): the write path
 * and the query Worker in one script, as query/test/stack.ts puts them together, and the control
 * plane's object, which makes the tenants and their keys. The agent surface runs in the tests
 * themselves, as in the other suites; its query service is this script's default export.
 */
export { Flush, Leaf, Ledger, Shard, default } from '../../../query/test/stack'
export { Tenant } from '../../../control/src/tenant'
