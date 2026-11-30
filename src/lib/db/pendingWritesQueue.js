// @ts-nocheck
/**
 * Outbox for IndexedDB writes made from content scripts.
 *
 * Content scripts can't open the extension's IndexedDB (they run on the page's
 * origin), so they normally ask the background to write. On Safari for
 * iOS/iPadOS the background must be non-persistent, and once suspended it does
 * not reliably wake for runtime messages — `SAVE_TO_HISTORY` resolved with
 * `undefined` and nothing was written. `browser.storage.local` *is* reachable
 * from content scripts without the background, so writes are parked here and
 * applied by whichever extension context runs next (see pendingWritesDrain.js).
 *
 * Kept free of IndexedDB imports so content bundles stay small.
 */
import { browser } from 'wxt/browser'

export const PENDING_WRITES_KEY = 'pendingDbWrites'

/**
 * @typedef {{ qid: string, kind: 'history', historyData: object }
 *   | { qid: string, kind: 'archive', archiveEntry: object, historySourceId: string|null }} PendingWrite
 */

/** @returns {Promise<PendingWrite[]>} */
export async function readPendingWrites() {
  const result = await browser.storage.local.get(PENDING_WRITES_KEY)
  const list = result?.[PENDING_WRITES_KEY]
  return Array.isArray(list) ? list : []
}

/**
 * Append a write to the outbox.
 * @param {Omit<PendingWrite, 'qid'> & { qid?: string }} write
 */
export async function enqueuePendingWrite(write) {
  const entry = { qid: write.qid || crypto.randomUUID(), ...write }
  const list = await readPendingWrites()
  list.push(entry)
  await browser.storage.local.set({ [PENDING_WRITES_KEY]: list })
  return entry.qid
}

/**
 * Remove the given entries, re-reading first so writes enqueued meanwhile survive.
 * @param {string[]} qids
 */
export async function removePendingWrites(qids) {
  if (qids.length === 0) return
  const done = new Set(qids)
  const list = await readPendingWrites()
  const remaining = list.filter((w) => !done.has(w.qid))
  if (remaining.length === 0) {
    await browser.storage.local.remove(PENDING_WRITES_KEY)
  } else {
    await browser.storage.local.set({ [PENDING_WRITES_KEY]: remaining })
  }
}
