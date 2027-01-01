/** What the parts and their nodes may take. A request with more of them has the rest read again. */
export const MAX_SEEN_BYTES = 4 << 20
/** About what a node takes beside its bytes, in `nodes` and in `byHash`. */
const NODE = 64

/**
 * The parts of label sets that a request had before, each with a number of the caller's: a part is found
 * again by the part it stands under and its bytes, all of them compared. So a data point finds its series
 * by its own attributes, and the labels of its resource are read once for each series and not for each point.
 *
 * Of two parts with the same hash the later one is kept. A part that is not found again, for this or for
 * want of room, is only read once more: what is found is always right, what is not is a matter of speed.
 */
export class Seen {
  private bytes = new Uint8Array(1 << 12)
  private used = 0
  /** Four numbers each: the node it is under, where its bytes are and how many, and the caller's number. Node 0 is the root. */
  private nodes = new Int32Array(4 * 64)
  private count = 1
  private readonly byHash = new Map<number, number>()

  /** The node of `buf[from..to)` under `parent`, made if there is none: then its number is 0. -1: there is no room for it, or none for its parent. */
  find(parent: number, buf: Uint8Array, from: number, to: number): number {
    if (parent < 0) return -1
    // Two hashes of 20 bits. No number here needs more than 30: keep it so, as in `addSeries` (src/batch.ts).
    let a = parent & 0xfffff
    let b = (37 * parent + 0x5bd1e) & 0xfffff
    for (let i = from; i < to; i++) {
      const c = buf[i]!
      a = ((a ^ c) * 435 + (a >>> 11)) & 0xfffff
      b = ((b ^ c) * 489 + (b >>> 9)) & 0xfffff
    }
    const hash = (a << 10) ^ b
    const n = to - from
    const was = this.byHash.get(hash)
    if (was !== undefined && this.nodes[4 * was] === parent && this.nodes[4 * was + 2] === n) {
      const { bytes } = this
      const at = this.nodes[4 * was + 1]!
      let same = 0
      while (same < n && bytes[at + same] === buf[from + same]) same++
      if (same === n) return was
    }
    if (this.used + n + NODE * (this.count + 1) > MAX_SEEN_BYTES) return -1
    if (this.used + n > this.bytes.length) {
      const grown = new Uint8Array(Math.max(2 * this.bytes.length, this.used + n))
      grown.set(this.bytes)
      this.bytes = grown
    }
    if (4 * this.count === this.nodes.length) {
      const grown = new Int32Array(2 * this.nodes.length)
      grown.set(this.nodes)
      this.nodes = grown
    }
    this.bytes.set(buf.subarray(from, to), this.used)
    const node = this.count++
    this.nodes[4 * node] = parent
    this.nodes[4 * node + 1] = this.used
    this.nodes[4 * node + 2] = n
    this.used += n
    this.byHash.set(hash, node)
    return node
  }

  /** The caller's number of a node, 0 if it has none. */
  get(node: number): number {
    return node < 0 ? 0 : this.nodes[4 * node + 3]!
  }

  /** Nothing for the node -1. */
  set(node: number, value: number): void {
    if (node > 0) this.nodes[4 * node + 3] = value
  }
}
