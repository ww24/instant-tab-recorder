import { Settings } from './element/settings'
import type {
    Message,
    StartRecordingResponse,
    TabTrackEndedMessage,
    PreviewFrameMessage,
    UnexpectedRecordingStateMessage,
    RecordingTickMessage,
    FetchSessionBootIdMessage,
    OffscreenPortMessage,
} from './message'
import { OFFSCREEN_PORT_NAME } from './message'
import { flush, sendEvent, sendException } from './sentry'
import { Preview } from './preview'
import { Crop } from './crop'
import { createRecordingSession } from './recorder'
import { OffscreenHandler } from './offscreen_handler'
import { TranscriptionSession } from './transcription/session'
import { TranscriptionModelDownloader } from './transcription/model_downloader'
import { SummarySession } from './summary/session'
import { SummaryModelDownloader } from './summary/model_downloader'
import { RecordingDB, parseRecordedAt } from './recording_db'
import { RecordingJournalDB } from './recording_journal'
import { errorToString } from './error'

const preview = new Preview(async ({ image, width, height }) => {
    const msg: PreviewFrameMessage = {
        type: 'preview-frame',
        recordingSize: { width, height },
        image: new Uint8Array(await image.arrayBuffer()).toBase64(),
    }
    await chrome.runtime.sendMessage(msg)
})
const crop = new Crop()

const session = createRecordingSession(preview, crop, {
    onTabTrackEnded: async () => {
        try {
            const msg: TabTrackEndedMessage = { type: 'tab-track-ended' }
            await chrome.runtime.sendMessage(msg)
        } catch (e) {
            console.error(e)
            sendException(e, { exceptionSource: 'tabTrack.ended' })
        }
    },
    onSourceError: async (e: Error) => {
        sendException(e, { exceptionSource: 'offscreen.startRecording' })
        const msg: UnexpectedRecordingStateMessage = { type: 'unexpected-recording-state', error: errorToString(e) }
        try {
            await chrome.runtime.sendMessage(msg)
        } catch (sendErr) {
            console.error(sendErr)
            sendException(sendErr, { exceptionSource: 'offscreen.startRecording.sendMessage' })
        }
    },
    onTick: async ({ startAtMs, bytesWritten }) => {
        const tickMsg: RecordingTickMessage = { type: 'recording-tick' }
        try {
            await chrome.runtime.sendMessage(tickMsg)
        } catch (e) {
            console.error(e)
            sendException(e, { exceptionSource: 'offscreen.recordingTick.sendMessage' })
        }
        try {
            await recordingJournalDB.updateIfExists({
                startAtMs,
                lastHeartbeatAt: Date.now(),
                bytesWritten,
            })
        } catch (e) {
            console.error(e)
        }
    },
})

const recordingDB = new RecordingDB()
const recordingJournalDB = new RecordingJournalDB()
const documentId = crypto.randomUUID()
let sessionBootIdPromise: Promise<string> | undefined
function getSessionBootId(): Promise<string> {
    sessionBootIdPromise ??= (async () => {
        const msg: FetchSessionBootIdMessage = { type: 'fetch-session-boot-id' }
        const response: unknown = await chrome.runtime.sendMessage(msg)
        if (typeof response !== 'string') {
            throw new Error('unexpected session boot id response')
        }
        return response
    })().catch((e: unknown) => {
        // Do not cache a rejection for the document's lifetime: a transient
        // failure (e.g. the service worker was not yet awake) must not make
        // every later lookup fail without retrying.
        sessionBootIdPromise = undefined
        throw e
    })
    return sessionBootIdPromise
}

const getVideoFile = async (path: string) => {
    const dirHandle = await navigator.storage.getDirectory()
    const fileHandle = await dirHandle.getFileHandle(path)
    return await fileHandle.getFile()
}

const transcriptionSession = new TranscriptionSession({
    getVideoFile,
    saveTranscription: async (path, result) => {
        const recordedAt = parseRecordedAt(path)
        if (recordedAt == null) throw new Error(`Invalid recording path: ${path}`)
        const record = await recordingDB.get(recordedAt)
        if (!record) throw new Error(`Recording record not found for: ${path}`)
        record.transcription = result
        await recordingDB.put(record)
    },
    sendEvent,
    broadcastMessage: msg => chrome.runtime.sendMessage(msg),
    createWorker: () => {
        const workerUrl = chrome.runtime.getURL('dist/transcription_worker.js')
        return new Worker(workerUrl, { type: 'module' })
    },
    getLanguage: async () => {
        const config = Settings.getConfiguration()
        return config.transcription?.language || 'english'
    },
})

const modelDownloader = new TranscriptionModelDownloader()

const summarySession = new SummarySession({
    getTranscription: async path => {
        const recordedAt = parseRecordedAt(path)
        if (recordedAt == null) throw new Error(`Invalid recording path: ${path}`)
        const record = await recordingDB.get(recordedAt)
        return record?.transcription ?? null
    },
    saveSummary: async (path, result) => {
        const recordedAt = parseRecordedAt(path)
        if (recordedAt == null) throw new Error(`Invalid recording path: ${path}`)
        const record = await recordingDB.get(recordedAt)
        if (!record) throw new Error(`Recording record not found for: ${path}`)
        record.summary = result
        await recordingDB.put(record)
    },
    broadcastMessage: msg => chrome.runtime.sendMessage(msg),
    createWorker: () => {
        const workerUrl = chrome.runtime.getURL('dist/summary_worker.js')
        return new Worker(workerUrl, { type: 'module' })
    },
    getPrompt: () => Settings.getConfiguration().summary?.prompt,
})

const summaryModelDownloader = new SummaryModelDownloader()

const handler = new OffscreenHandler({
    getRecordingInfo: tabSize => Settings.getRecordingInfo(tabSize),
    getConfiguration: () => Settings.getConfiguration(),
    mergeRemoteConfiguration: remote => Settings.mergeRemoteConfiguration(remote),
    session,
    sendEvent,
    sendException,
    flush,
    sendRuntimeMessage: msg => chrome.runtime.sendMessage(msg),
    getLocationHash: () => window.location.hash,
    setLocationHash: hash => {
        window.location.hash = hash
    },
    recordingDB,
    recordingJournal: recordingJournalDB,
    getSessionBootId,
    documentId,
    getVideoFile,
    transcriptionSession,
    transcriptionModelDownloader: modelDownloader,
    summarySession,
    summaryModelDownloader,
    closeDocument: () => {
        setTimeout(() => {
            // Announce the deliberate close on the liveness port so the
            // service worker does not mistake it for a crash.
            try {
                const msg: OffscreenPortMessage = { type: 'will-close' }
                // oxlint-disable-next-line unicorn/require-post-message-target-origin -- chrome.runtime.Port.postMessage has no targetOrigin argument
                serviceWorkerPort?.postMessage(msg)
            } catch (e) {
                console.error(e)
            }
            window.close()
        }, 0)
    },
})

chrome.runtime.onMessage.addListener(
    (
        message: Message,
        _sender: chrome.runtime.MessageSender,
        sendResponse: (response?: StartRecordingResponse) => void,
    ) => {
        const resultPromise = handler.handleMessage(message)
        if (resultPromise == null) return

        resultPromise
            .then(result => {
                if (result != null) sendResponse(result)
                else sendResponse()
            })
            .catch(e => {
                console.error(e)
                sendException(e, {
                    exceptionSource: 'offscreen.onMessage',
                    additionalMetadata: { messageType: message.type },
                })
                sendResponse(undefined)
            })
        return true // asynchronous flag
    },
)

// Keep a liveness port to the service worker so it can detect when this
// document disappears (closed or crashed) and restore the idle state.
let serviceWorkerPort: chrome.runtime.Port | undefined
function connectToServiceWorker(): void {
    try {
        const port = chrome.runtime.connect({ name: OFFSCREEN_PORT_NAME })
        serviceWorkerPort = port
        port.onDisconnect.addListener(() => {
            if (serviceWorkerPort === port) serviceWorkerPort = undefined
            // The service worker was terminated; reconnect so it keeps a
            // liveness signal for this document.
            setTimeout(connectToServiceWorker, 1000)
        })
    } catch (e) {
        console.error(e)
    }
}
connectToServiceWorker()
