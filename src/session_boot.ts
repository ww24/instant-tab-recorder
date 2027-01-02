// Boot id of the current extension session, with the journal-check
// bookkeeping for a fresh boot.
//
// The boot id is kept in chrome.storage.session, which survives service
// worker restarts but is cleared when the extension is reloaded/updated
// or the browser restarts. Creating a fresh boot id therefore means the
// whole extension context was reset and no offscreen document can be
// alive, so a leftover recording journal found at that point is always
// a genuine interruption. Creation also marks a journal check as
// pending in the same storage write; the flag survives service worker
// evictions, so a check interrupted by an eviction is retried on the
// next service worker start, and it is cleared only after a check
// completes.

export interface SessionStorageAreaLike {
    get(keys: string[]): Promise<Record<string, unknown>>
    set(items: Record<string, unknown>): Promise<void>
    remove(keys: string | string[]): Promise<void>
}

export interface SessionBoot {
    bootId: string
    created: boolean
    journalCheckPending: boolean
}

export interface SessionBootResolver {
    resolve(): Promise<SessionBoot>
    fetchBootId(): Promise<string>
    clearJournalCheckPending(): Promise<void>
}

const sessionBootIdKey = 'sessionBootId'
const journalCheckPendingKey = 'journalCheckPending'

export function createSessionBootResolver(deps: {
    storage: SessionStorageAreaLike
    createId: () => string
}): SessionBootResolver {
    let bootPromise: Promise<SessionBoot> | undefined
    const resolve = (): Promise<SessionBoot> => {
        bootPromise ??= (async () => {
            const stored = await deps.storage.get([sessionBootIdKey, journalCheckPendingKey])
            const existing: unknown = stored[sessionBootIdKey]
            if (typeof existing === 'string') {
                return {
                    bootId: existing,
                    created: false,
                    journalCheckPending: stored[journalCheckPendingKey] === true,
                }
            }
            const bootId = deps.createId()
            await deps.storage.set({ [sessionBootIdKey]: bootId, [journalCheckPendingKey]: true })
            return { bootId, created: true, journalCheckPending: true }
        })().catch((e: unknown) => {
            // Do not cache a rejection for the worker's lifetime: a
            // transient storage failure must not make every later
            // request fail too.
            bootPromise = undefined
            throw e
        })
        return bootPromise
    }
    return {
        resolve,
        fetchBootId: async () => (await resolve()).bootId,
        clearJournalCheckPending: () => deps.storage.remove(journalCheckPendingKey),
    }
}
