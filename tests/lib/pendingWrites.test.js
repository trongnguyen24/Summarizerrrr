/**
 * Storage outbox for content-script DB writes (Safari iOS can't reliably wake
 * its non-persistent background, so SAVE_TO_HISTORY messages were lost).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = {}
vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: {
        // Copies, like the real API — callers must not share the stored array.
        get: vi.fn(async (key) => (key in store ? { [key]: structuredClone(store[key]) } : {})),
        set: vi.fn(async (obj) => Object.assign(store, structuredClone(obj))),
        remove: vi.fn(async (key) => {
          delete store[key]
        }),
      },
    },
  },
}))

const db = vi.hoisted(() => ({
  addHistory: vi.fn(),
  addSummary: vi.fn(),
  updateHistoryArchivedStatus: vi.fn(),
}))
vi.mock('@/lib/db/indexedDBService.js', () => db)

const { enqueuePendingWrite, readPendingWrites, PENDING_WRITES_KEY } = await import(
  '@/lib/db/pendingWritesQueue.js'
)
const { drainPendingWrites } = await import('@/lib/db/pendingWritesDrain.js')

const constraintError = () => Object.assign(new Error('dup'), { name: 'ConstraintError' })

describe('pending DB writes outbox', () => {
  beforeEach(() => {
    for (const k of Object.keys(store)) delete store[k]
    vi.clearAllMocks()
    db.addHistory.mockResolvedValue('h')
    db.addSummary.mockResolvedValue('s')
    db.updateHistoryArchivedStatus.mockResolvedValue(true)
  })

  it('applies queued history and archive writes in order, then empties the queue', async () => {
    await enqueuePendingWrite({ kind: 'history', historyData: { id: 'h1' } })
    await enqueuePendingWrite({
      qid: 'q2',
      kind: 'archive',
      archiveEntry: { title: 't' },
      historySourceId: 'h1',
    })

    expect(await drainPendingWrites()).toBe(2)
    expect(db.addHistory).toHaveBeenCalledWith({ id: 'h1' })
    expect(db.addSummary).toHaveBeenCalledWith({ title: 't' }, { id: 'q2' })
    expect(db.updateHistoryArchivedStatus).toHaveBeenCalledWith('h1', true)
    expect(PENDING_WRITES_KEY in store).toBe(false)
  })

  it('treats an already-stored entry (ConstraintError) as done', async () => {
    db.addHistory.mockRejectedValue(constraintError())
    db.addSummary.mockRejectedValue(constraintError())
    await enqueuePendingWrite({ kind: 'history', historyData: { id: 'h1' } })
    await enqueuePendingWrite({ kind: 'archive', archiveEntry: {}, historySourceId: 'h1' })

    expect(await drainPendingWrites()).toBe(2)
    expect(db.updateHistoryArchivedStatus).not.toHaveBeenCalled()
    expect(await readPendingWrites()).toEqual([])
  })

  it('keeps entries that fail for other reasons', async () => {
    db.addHistory.mockRejectedValueOnce(new Error('boom'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await enqueuePendingWrite({ qid: 'bad', kind: 'history', historyData: { id: 'h1' } })
    await enqueuePendingWrite({ qid: 'ok', kind: 'history', historyData: { id: 'h2' } })

    expect(await drainPendingWrites()).toBe(1)
    expect((await readPendingWrites()).map((w) => w.qid)).toEqual(['bad'])
  })

  it('keeps writes enqueued while a drain is running', async () => {
    await enqueuePendingWrite({ qid: 'first', kind: 'history', historyData: { id: 'h1' } })
    db.addHistory.mockImplementationOnce(async () => {
      await enqueuePendingWrite({ qid: 'late', kind: 'history', historyData: { id: 'h2' } })
    })

    await drainPendingWrites()
    expect((await readPendingWrites()).map((w) => w.qid)).toEqual(['late'])
  })
})
