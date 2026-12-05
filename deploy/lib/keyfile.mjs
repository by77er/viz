// Files that hold a key (bootstrap's --key-file and --smoke-key-file): mode 0600 whatever the umask,
// never an existing file and never through a symbolic link (review d83-keys, m-2).
//
// A path that already exists is refused before anything is created: it may hold the key of an
// earlier run, and writing over it would lose that key. A key that replaces another in the same
// run (the owner key after the first key) is written to a new file beside it and renamed over it,
// which replaces the name, never what a link at that name points to.
import { closeSync, constants, fchmodSync, fsyncSync, lstatSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { randomBytes } from 'node:crypto'

const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = constants

/** Throws when `path` exists in any form (a file, a directory, a link, a dangling link). */
export function assertAbsent(path, flag) {
  let st = null
  try {
    st = lstatSync(path)
  } catch (e) {
    if (e.code === 'ENOENT') return
    throw e
  }
  const what = st.isSymbolicLink() ? 'is a symbolic link' : 'exists'
  throw new Error(`${flag} ${path} ${what}; it may hold a key from an earlier run. Move it away or name another path. Nothing was done.`)
}

/** Creates `path` with `text`, mode 0600. Fails if anything is already at `path`. */
export function writeNewKeyFile(path, text) {
  const fd = openSync(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
  try {
    fchmodSync(fd, 0o600) // the umask may have taken bits away; it cannot have added any, but say exactly what it is
    writeSync(fd, text)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Replaces the key at `path` (which this run wrote) with `text`: a new 0600 file renamed over the name. */
export function replaceKeyFile(path, text) {
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`
  writeNewKeyFile(tmp, text)
  try {
    renameSync(tmp, path)
  } catch (e) {
    try {
      unlinkSync(tmp)
    } catch {}
    throw e
  }
}
