// @ts-nocheck
/**
 * Applies the content-script outbox (pendingWritesQueue.js) to IndexedDB.
 * Must run in an extension context (background, archive page, …).
 */
import {
  addHistory,
  addSummary,
  updateHistoryArchivedStatus,
} from './indexedDBService.js'
import { readPendingWrites, removePendingWrites } from './pendingWritesQueue.js'

let inFlight = null

async function applyWrite(write) {
  if (write.kind === 'history') {
    try {
      await addHistory(write.historyData)
    } catch (error) {
      // Same id already stored (another context drained it first, or an
      // earlier drain was interrupted before dequeuing) — the write is done.
      if (error?.name !== 'ConstraintError') throw error
    }
  } else if (write.kind === 'archive') {
    try {
      // The queue id doubles as the summary id, so two contexts draining the
      // same entry (background + archive page) can't store it twice.
      await addSummary(write.archiveEntry, { id: write.qid })
    } catch (error) {
      if (error?.name !== 'ConstraintError') throw error
      return
    }
    if (write.historySourceId) {
      // Don't throw past a stored summary: a retry would add it twice.
      try {
        await updateHistoryArchivedStatus(write.historySourceId, true)
      } catch (error) {
        console.warn('[pendingWrites] Could not flag history as archived:', error)
      }
    }
  }
}

/**
 * Write every queued entry to IndexedDB, in order. Entries that fail stay queued.
 * Concurrent callers share one run.
 * @returns {Promise<number>} how many entries were applied
 */
export function drainPendingWrites() {
  if (!inFlight) {
    inFlight = (async () => {
      const list = await readPendingWrites()
      const applied = []
      for (const write of list) {
        try {
          await applyWrite(write)
          applied.push(write.qid)
        } catch (error) {
          console.error('[pendingWrites] Failed to apply queued write:', error)
        }
      }
      await removePendingWrites(applied)
      return applied.length
    })().finally(() => {
      inFlight = null
    })
  }
  return inFlight
}
