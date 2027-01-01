/**
 * The people of the mock's fixtures, each by the key they used. Two parts of the API name a key in two ways: control by the key's id
 * (`whoami`'s `subject`, a dashboard's `createdBy`), the ruler by its public part (an acknowledgement's `by`; ruler/src/http.ts).
 * The mock has both, so what a page makes of them is what it would make of the API's (mock/monitors.ts `named`).
 */
export interface Caller {
  /** control's id of the key: `k_` and 22 characters. */
  id: string
  /** The public part of the key, as it was sent: 16 characters. */
  keyId: string
  name: string
}
export const DANA: Caller = { id: 'k_mockDana00000000000001', keyId: 'mockDana00000001', name: 'Dana' }
export const LEE: Caller = { id: 'k_mockLee000000000000001', keyId: 'mockLee000000001', name: 'Lee' }
export const SAM: Caller = { id: 'k_mockSam000000000000001', keyId: 'mockSam000000001', name: 'Sam' }
export const AGENT: Caller = { id: 'k_mockAgent0000000000001', keyId: 'mockAgent0000001', name: 'incident-agent' }
