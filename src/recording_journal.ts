const DB_NAME = 'instant-tab-recorder-journal'
const DB_VERSION = 1
const STORE_NAME = 'journals'

export interface RecordingJournal {
    /** Primary key: recording start timestamp (ms) */
    startAtMs: number
    /** Last heartbeat timestamp (ms) */
    lastHeartbeatAt: number
    /** Size of the recording swap file in bytes at the last heartbeat */
    bytesWritten: number
    /** Boot id of the extension session (chrome.storage.session) that started the recording */
    sessionBootId?: string
    /** Id of the offscreen document instance that started the recording */
    documentId?: string
}

function openDB(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION)
        request.addEventListener('upgradeneeded', event => {
            const db = request.result
            const oldVersion = (event as IDBVersionChangeEvent).oldVersion
            if (oldVersion < 1 && !db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME, { keyPath: 'startAtMs' })
            }
        })
        request.addEventListener('success', () => resolve(request.result))
        request.addEventListener('error', () => reject(request.error))
    })
}

export class RecordingJournalDB {
    private dbPromise: Promise<IDBDatabase> | null = null

    private getDB(): Promise<IDBDatabase> {
        if (this.dbPromise == null) {
            this.dbPromise = openDB().catch(e => {
                this.dbPromise = null
                throw e
            })
        }
        return this.dbPromise
    }

    async put(journal: RecordingJournal): Promise<void> {
        const db = await this.getDB()
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite')
            tx.objectStore(STORE_NAME).put(journal)
            tx.addEventListener('complete', () => resolve())
            tx.addEventListener('error', () => reject(tx.error))
            tx.addEventListener('abort', () => reject(tx.error))
        })
    }

    /**
     * Update a journal only if it already exists, within a single transaction.
     * Unlike put(), this never creates an entry, so a heartbeat that lands
     * after the journal was deleted (stop/cancel) cannot resurrect it.
     * Resolves true when an entry was updated, false when none existed.
     * The update is merged onto the stored record so fields the heartbeat
     * does not carry (such as sessionBootId and documentId) are preserved.
     */
    async updateIfExists(journal: RecordingJournal): Promise<boolean> {
        const db = await this.getDB()
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite')
            const store = tx.objectStore(STORE_NAME)
            const request = store.get(journal.startAtMs)
            let updated = false
            request.addEventListener('success', () => {
                if (request.result !== undefined) {
                    store.put({ ...(request.result as RecordingJournal), ...journal })
                    updated = true
                }
            })
            tx.addEventListener('complete', () => resolve(updated))
            tx.addEventListener('error', () => reject(tx.error))
            tx.addEventListener('abort', () => reject(tx.error))
        })
    }

    async get(startAtMs: number): Promise<RecordingJournal | undefined> {
        const db = await this.getDB()
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readonly')
            const request = tx.objectStore(STORE_NAME).get(startAtMs)
            request.addEventListener('success', () => resolve(request.result as RecordingJournal | undefined))
            request.addEventListener('error', () => reject(request.error))
            tx.addEventListener('abort', () => reject(tx.error))
        })
    }

    async delete(startAtMs: number): Promise<void> {
        const db = await this.getDB()
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite')
            tx.objectStore(STORE_NAME).delete(startAtMs)
            tx.addEventListener('complete', () => resolve())
            tx.addEventListener('error', () => reject(tx.error))
            tx.addEventListener('abort', () => reject(tx.error))
        })
    }

    async list(): Promise<RecordingJournal[]> {
        const db = await this.getDB()
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readonly')
            const request = tx.objectStore(STORE_NAME).getAll()
            request.addEventListener('success', () => resolve(request.result as RecordingJournal[]))
            request.addEventListener('error', () => reject(request.error))
            tx.addEventListener('abort', () => reject(tx.error))
        })
    }

    /**
     * Close the database connection, releasing the held IDBDatabase handle.
     */
    async close(): Promise<void> {
        if (this.dbPromise != null) {
            const db = await this.dbPromise
            db.close()
            this.dbPromise = null
        }
    }

    /**
     * Delete the database entirely. Used for testing.
     */
    async deleteDatabase(): Promise<void> {
        await this.close()
        return new Promise((resolve, reject) => {
            const request = indexedDB.deleteDatabase(DB_NAME)
            request.addEventListener('success', () => resolve())
            request.addEventListener('error', () => reject(request.error))
        })
    }
}
