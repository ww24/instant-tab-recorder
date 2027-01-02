import { describe, it, expect, vi, type Mock } from 'vitest'
import { createSessionBootResolver, type SessionStorageAreaLike } from '../src/session_boot'

// ---------- fake session storage ----------

function createFakeStorage(initial: Record<string, unknown> = {}) {
    const data = new Map<string, unknown>(Object.entries(initial))
    const storage: SessionStorageAreaLike & {
        data: Map<string, unknown>
        get: Mock
        set: Mock
        remove: Mock
    } = {
        data,
        get: vi.fn(async (keys: string[]) => {
            const result: Record<string, unknown> = {}
            for (const key of keys) {
                if (data.has(key)) result[key] = data.get(key)
            }
            return result
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
            for (const [key, value] of Object.entries(items)) data.set(key, value)
        }),
        remove: vi.fn(async (keys: string | string[]) => {
            for (const key of [keys].flat()) data.delete(key)
        }),
    }
    return storage
}

// ---------- session boot resolver ----------

describe('session boot resolver', () => {
    it('returns the existing boot id without creating one', async () => {
        const storage = createFakeStorage({ sessionBootId: 'boot-1' })
        const resolver = createSessionBootResolver({ storage, createId: () => 'boot-new' })

        await expect(resolver.resolve()).resolves.toEqual({
            bootId: 'boot-1',
            created: false,
            journalCheckPending: false,
        })
        expect(storage.set).not.toHaveBeenCalled()
    })

    it('creates a boot id and marks the journal check as pending', async () => {
        const storage = createFakeStorage()
        const resolver = createSessionBootResolver({ storage, createId: () => 'boot-new' })

        await expect(resolver.resolve()).resolves.toEqual({
            bootId: 'boot-new',
            created: true,
            journalCheckPending: true,
        })
        expect(storage.set).toHaveBeenCalledWith({ sessionBootId: 'boot-new', journalCheckPending: true })
    })

    it('reports a pending journal check left by a previous boot', async () => {
        const storage = createFakeStorage({ sessionBootId: 'boot-1', journalCheckPending: true })
        const resolver = createSessionBootResolver({ storage, createId: () => 'boot-new' })

        await expect(resolver.resolve()).resolves.toEqual({
            bootId: 'boot-1',
            created: false,
            journalCheckPending: true,
        })
    })

    it('caches the resolution across calls', async () => {
        const storage = createFakeStorage()
        const resolver = createSessionBootResolver({ storage, createId: () => 'boot-new' })

        await resolver.resolve()
        await resolver.fetchBootId()

        expect(storage.get).toHaveBeenCalledOnce()
        expect(storage.set).toHaveBeenCalledOnce()
    })

    it('does not cache a rejection, so a later call retries', async () => {
        const storage = createFakeStorage()
        ;(storage.get as Mock).mockRejectedValueOnce(new Error('storage unavailable'))
        const resolver = createSessionBootResolver({ storage, createId: () => 'boot-new' })

        await expect(resolver.resolve()).rejects.toThrow('storage unavailable')
        await expect(resolver.resolve()).resolves.toEqual({
            bootId: 'boot-new',
            created: true,
            journalCheckPending: true,
        })
    })

    it('clearJournalCheckPending removes only the pending flag', async () => {
        const storage = createFakeStorage({ sessionBootId: 'boot-1', journalCheckPending: true })
        const resolver = createSessionBootResolver({ storage, createId: () => 'boot-new' })

        await resolver.clearJournalCheckPending()

        expect(storage.remove).toHaveBeenCalledWith('journalCheckPending')
        expect(storage.data.get('sessionBootId')).toBe('boot-1')
        expect(storage.data.has('journalCheckPending')).toBe(false)
    })
})
