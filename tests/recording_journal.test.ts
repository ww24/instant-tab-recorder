import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { RecordingJournalDB } from '../src/recording_journal'
import type { RecordingJournal } from '../src/recording_journal'

// ---------- fake IndexedDB ----------

type EventListenerFn = (event: unknown) => void

interface FakeObjectStoreData {
    keyPath: string
    records: Map<unknown, unknown>
}

interface FakeDatabaseData {
    version: number
    stores: Map<string, FakeObjectStoreData>
}

class FakeEventTarget {
    private listeners = new Map<string, EventListenerFn[]>()

    addEventListener(type: string, cb: EventListenerFn): void {
        const list = this.listeners.get(type) ?? []
        list.push(cb)
        this.listeners.set(type, list)
    }

    dispatch(type: string, event: unknown = {}): void {
        const list = this.listeners.get(type)
        if (list) {
            for (const cb of list) {
                cb(event)
            }
        }
    }
}

class FakeIDBRequest<T = unknown> extends FakeEventTarget {
    result: T = undefined as T
    error: Error | null = null
}

class FakeIDBObjectStore {
    constructor(
        private readonly storeData: FakeObjectStoreData,
        private readonly tx: FakeIDBTransaction,
    ) {}

    put(value: unknown): FakeIDBRequest<unknown> {
        const cloned = structuredClone(value)
        return this.tx.enqueue(() => {
            const key = (cloned as Record<string, unknown>)[this.storeData.keyPath]
            this.storeData.records.set(key, cloned)
            return key
        })
    }

    get(key: unknown): FakeIDBRequest<unknown> {
        return this.tx.enqueue(() => {
            const value = this.storeData.records.get(key)
            return value !== undefined ? structuredClone(value) : undefined
        })
    }

    getAll(): FakeIDBRequest<unknown[]> {
        return this.tx.enqueue(() => Array.from(this.storeData.records.values()).map(v => structuredClone(v)))
    }

    delete(key: unknown): FakeIDBRequest<undefined> {
        return this.tx.enqueue(() => {
            this.storeData.records.delete(key)
            return undefined
        })
    }
}

class FakeIDBTransaction extends FakeEventTarget {
    error: Error | null = null
    private pendingRequests = 0
    private finished = false

    constructor(private readonly dbData: FakeDatabaseData) {
        super()
        queueMicrotask(() => this.maybeComplete())
    }

    objectStore(name: string): FakeIDBObjectStore {
        const storeData = this.dbData.stores.get(name)
        if (!storeData) {
            throw new Error(`Object store '${name}' not found`)
        }
        return new FakeIDBObjectStore(storeData, this)
    }

    enqueue<T>(operation: () => T): FakeIDBRequest<T> {
        const request = new FakeIDBRequest<T>()
        this.pendingRequests++
        queueMicrotask(() => {
            try {
                request.result = operation()
                request.dispatch('success', { target: request })
            } catch (e) {
                const err = e instanceof Error ? e : new Error(String(e))
                request.error = err
                this.error = err
                request.dispatch('error', { target: request })
                this.finished = true
                this.dispatch('error', { target: this })
                return
            } finally {
                this.pendingRequests--
            }
            this.maybeComplete()
        })
        return request
    }

    private maybeComplete(): void {
        if (!this.finished && this.pendingRequests === 0) {
            this.finished = true
            this.dispatch('complete', { target: this })
        }
    }
}

class FakeIDBDatabase {
    readonly objectStoreNames: { contains: (name: string) => boolean }

    constructor(private readonly dbData: FakeDatabaseData) {
        this.objectStoreNames = {
            contains: (name: string) => this.dbData.stores.has(name),
        }
    }

    createObjectStore(name: string, options?: { keyPath?: string }): FakeIDBObjectStore {
        const storeData: FakeObjectStoreData = {
            keyPath: options?.keyPath ?? 'startAtMs',
            records: new Map(),
        }
        this.dbData.stores.set(name, storeData)
        return new FakeIDBObjectStore(storeData, new FakeIDBTransaction(this.dbData))
    }

    transaction(_storeName: string, _mode?: IDBTransactionMode): FakeIDBTransaction {
        return new FakeIDBTransaction(this.dbData)
    }

    close(): void {
        // no-op for in-memory stub
    }
}

class FakeIndexedDB {
    private databases = new Map<string, FakeDatabaseData>()

    open(name: string, version = 1): FakeIDBRequest<FakeIDBDatabase> {
        const request = new FakeIDBRequest<FakeIDBDatabase>()
        queueMicrotask(() => {
            let dbData = this.databases.get(name)
            if (!dbData) {
                dbData = { version: 0, stores: new Map() }
                this.databases.set(name, dbData)
            }
            const db = new FakeIDBDatabase(dbData)
            request.result = db
            if (dbData.version < version) {
                const oldVersion = dbData.version
                dbData.version = version
                request.dispatch('upgradeneeded', { oldVersion, newVersion: version, target: request })
            }
            request.dispatch('success', { target: request })
        })
        return request
    }

    deleteDatabase(name: string): FakeIDBRequest<undefined> {
        const request = new FakeIDBRequest<undefined>()
        queueMicrotask(() => {
            this.databases.delete(name)
            request.dispatch('success', { target: request })
        })
        return request
    }

    reset(): void {
        this.databases.clear()
    }
}

const fakeIndexedDB = new FakeIndexedDB()
globalThis.indexedDB = fakeIndexedDB as unknown as IDBFactory

// ---------- tests ----------

describe('RecordingJournalDB', () => {
    let db: RecordingJournalDB

    beforeEach(() => {
        fakeIndexedDB.reset()
        db = new RecordingJournalDB()
    })

    afterEach(async () => {
        await db.deleteDatabase()
    })

    it('put() then get() returns the stored journal with identical fields', async () => {
        const journal: RecordingJournal = {
            startAtMs: 1000,
            lastHeartbeatAt: 5000,
            bytesWritten: 2048,
        }

        await db.put(journal)
        const result = await db.get(1000)

        expect(result).toEqual({
            startAtMs: 1000,
            lastHeartbeatAt: 5000,
            bytesWritten: 2048,
        })
    })

    it('put() a second time with the same startAtMs updates lastHeartbeatAt and bytesWritten', async () => {
        await db.put({
            startAtMs: 1000,
            lastHeartbeatAt: 2000,
            bytesWritten: 512,
        })
        await db.put({
            startAtMs: 1000,
            lastHeartbeatAt: 8000,
            bytesWritten: 4096,
        })

        const result = await db.get(1000)
        expect(result).toEqual({
            startAtMs: 1000,
            lastHeartbeatAt: 8000,
            bytesWritten: 4096,
        })
    })

    it('get() for a non-existent startAtMs resolves to undefined', async () => {
        const result = await db.get(9999)
        expect(result).toBeUndefined()
    })

    it('delete() removes the journal', async () => {
        await db.put({
            startAtMs: 1000,
            lastHeartbeatAt: 3000,
            bytesWritten: 1024,
        })

        await db.delete(1000)
        const result = await db.get(1000)
        expect(result).toBeUndefined()
    })

    it('delete() for a non-existent startAtMs resolves without throwing', async () => {
        await expect(db.delete(9999)).resolves.toBeUndefined()
    })

    it('list() returns all stored journals', async () => {
        const first: RecordingJournal = {
            startAtMs: 1000,
            lastHeartbeatAt: 4000,
            bytesWritten: 1000,
        }
        const second: RecordingJournal = {
            startAtMs: 2000,
            lastHeartbeatAt: 6000,
            bytesWritten: 2000,
        }

        await db.put(first)
        await db.put(second)

        const journals = await db.list()
        expect(journals).toHaveLength(2)
        expect(journals).toEqual(expect.arrayContaining([first, second]))
    })

    it('list() on an empty database returns an empty array', async () => {
        const journals = await db.list()
        expect(journals).toEqual([])
    })

    it('journals are keyed independently by startAtMs', async () => {
        const first: RecordingJournal = {
            startAtMs: 1000,
            lastHeartbeatAt: 3000,
            bytesWritten: 500,
        }
        const second: RecordingJournal = {
            startAtMs: 2000,
            lastHeartbeatAt: 5000,
            bytesWritten: 1500,
        }

        await db.put(first)
        await db.put(second)

        expect(await db.get(1000)).toEqual(first)
        expect(await db.get(2000)).toEqual(second)
    })

    it('updateIfExists() updates an existing journal and resolves true', async () => {
        await db.put({
            startAtMs: 1000,
            lastHeartbeatAt: 1000,
            bytesWritten: 0,
        })

        const updated = await db.updateIfExists({
            startAtMs: 1000,
            lastHeartbeatAt: 61_000,
            bytesWritten: 2048,
        })

        expect(updated).toBe(true)
        expect(await db.get(1000)).toEqual({
            startAtMs: 1000,
            lastHeartbeatAt: 61_000,
            bytesWritten: 2048,
        })
    })

    it('updateIfExists() resolves false and does not create an entry for a non-existent startAtMs', async () => {
        const updated = await db.updateIfExists({
            startAtMs: 9999,
            lastHeartbeatAt: 61_000,
            bytesWritten: 512,
        })

        expect(updated).toBe(false)
        expect(await db.get(9999)).toBeUndefined()
    })

    it('updateIfExists() does not resurrect a deleted journal', async () => {
        await db.put({
            startAtMs: 2000,
            lastHeartbeatAt: 2000,
            bytesWritten: 100,
        })
        await db.delete(2000)

        const updated = await db.updateIfExists({
            startAtMs: 2000,
            lastHeartbeatAt: 62_000,
            bytesWritten: 1024,
        })

        expect(updated).toBe(false)
        expect(await db.get(2000)).toBeUndefined()
    })

    it('updateIfExists() preserves stored fields that the update does not carry', async () => {
        await db.put({
            startAtMs: 1000,
            lastHeartbeatAt: 1000,
            bytesWritten: 0,
            sessionBootId: 'boot-1',
            documentId: 'doc-1',
        })

        const updated = await db.updateIfExists({
            startAtMs: 1000,
            lastHeartbeatAt: 61_000,
            bytesWritten: 2048,
        })

        expect(updated).toBe(true)
        expect(await db.get(1000)).toEqual({
            startAtMs: 1000,
            lastHeartbeatAt: 61_000,
            bytesWritten: 2048,
            sessionBootId: 'boot-1',
            documentId: 'doc-1',
        })
    })
})
