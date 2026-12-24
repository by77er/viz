// Files that hold a key (bootstrap's --key-file and --smoke-key-file): mode 0600 whatever the umask,
// never an existing file and never through a symbolic link (review d83-keys, m-2).
//
// A path that already exists is refused before anything is created: it may hold the key of an
// earlier run, and writing over it would lose that key. A key that replaces another in the same
// run (the owner key after the first key) is written to a new file beside it and renamed over it,
// which replaces the name, never what a link at that name points to.
//
// bootstrap opens its files before it provisions anything and writes the keys through the open
// descriptors, so a path that cannot be created (a missing directory, no permission, a file that
// appeared) stops the run before a key exists (review d83-keys-r2, N-2).
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs'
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
  // What a run that was killed before it had a key leaves, and what one that is still running has.
  if (st.isFile() && st.size === 0) throw new Error(`${flag} ${path} exists and is empty: no key was ever written to it (a bootstrap that was killed leaves such a file, and one that is still running has one). If none is running, remove it and run this again. Nothing was done.`)
  const what = st.isSymbolicLink() ? 'is a symbolic link' : 'exists'
  throw new Error(`${flag} ${path} ${what}; it may hold a key from an earlier run. Move it away or name another path. Nothing was done.`)
}

/** Creates `path`, empty, mode 0600, and returns its descriptor. Fails if anything is already at `path`. */
export function openNewKeyFile(path) {
  const fd = openSync(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
  try {
    fchmodSync(fd, 0o600) // the umask may have taken bits away; it cannot have added any, but say exactly what it is
  } catch (e) {
    closeSync(fd)
    throw e
  }
  return fd
}

/**
 * Writes `text` as the whole content of the file open at `fd`, and flushes it to disk. `write` is
 * fs.writeSync; a test passes one that fails part-way.
 */
export function writeKeyFd(fd, text, write = writeSync) {
  try {
    ftruncateSync(fd, 0)
    const buf = Buffer.from(text)
    let done = 0
    while (done < buf.length) done += write(fd, buf, done, buf.length - done, done)
    fsyncSync(fd)
  } catch (e) {
    // Never leave part of a key behind: the caller prints the whole key instead.
    try {
      ftruncateSync(fd, 0)
    } catch {}
    throw e
  }
}

/**
 * Whether `path` still names the file open at `fd`: not moved, removed or replaced since it was
 * opened. Before saying a key is "in <path>", bootstrap asks this (review d83-keys-r3, N3-3).
 */
export function namesFd(fd, path) {
  try {
    const open = fstatSync(fd)
    const now = lstatSync(path)
    return now.ino === open.ino && now.dev === open.dev
  } catch {
    return false
  }
}

/** Closes `fd`; if nothing was written to it and `path` is still that file, removes it (a run that made no key leaves no empty file). */
export function closeKeyFd(fd, path) {
  try {
    if (fstatSync(fd).size === 0 && namesFd(fd, path)) unlinkSync(path)
  } catch {
    // Leaving an empty file is harmless; it is never worth an error.
  } finally {
    closeSync(fd)
  }
}

/** Creates `path` with `text`, mode 0600. Fails if anything is already at `path`. */
export function writeNewKeyFile(path, text) {
  const fd = openNewKeyFile(path)
  try {
    writeKeyFd(fd, text)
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
