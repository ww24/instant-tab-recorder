import type { Mock } from 'vitest'

vi.mock('mediabunny', () => ({
    canEncodeAudio: vi.fn().mockResolvedValue(true),
}))
vi.mock('@mediabunny/flac-encoder', () => ({
    registerFlacEncoder: vi.fn(),
}))

const generateThumbnailMock = vi.fn().mockResolvedValue(null)
vi.mock('../src/thumbnail', () => {
    class NoVideoError extends Error {
        constructor(message: string) {
            super(message)
            this.name = 'NoVideoError'
        }
    }
    return {
        generateThumbnail: (...args: unknown[]) => generateThumbnailMock(...args),
        NoVideoError,
    }
})

import { OffscreenHandler } from '../src/offscreen_handler'
import type { OffscreenDeps, OffscreenSession } from '../src/offscreen_handler'
import { NoVideoError } from '../src/thumbnail'
import type { CheckRecordingJournalsMessage, Message, StartRecordingResponse } from '../src/message'
import { Configuration, VideoFormat } from '../src/configuration'
import type { RecordingDB } from '../src/recording_db'
import type { RecordingJournalDB } from '../src/recording_journal'

// ---------- helpers ----------

function createMockSession(overrides: Partial<OffscreenSession> = {}): OffscreenSession {
    return {
        start: vi.fn().mockResolvedValue({
            startAtMs: 1000,
            mainFilePath: 'video-1000.webm',
            mimeType: 'video/webm',
            recordingMode: 'video-and-audio',
            micEnabled: false,
        }),
        stop: vi.fn().mockResolvedValue({
            startAtMs: 1000,
            durationMs: 5000,
            fileSize: 12345,
            mainFilePath: 'video-1000.webm',
            mimeType: 'video/webm',
            subFiles: [],
        }),
        cancel: vi.fn().mockResolvedValue(3000),
        pause: vi.fn(),
        resume: vi.fn(),
        isPaused: false,
        elapsedPausedMs: 0,
        startPreview: vi.fn(),
        stopPreview: vi.fn(),
        updateCropRegion: vi.fn(),
        ...overrides,
    }
}

function createMockRecordingDB(): RecordingDB {
    return {
        put: vi.fn().mockResolvedValue(undefined),
        get: vi.fn().mockResolvedValue(undefined),
        list: vi.fn().mockResolvedValue([]),
        delete: vi.fn().mockResolvedValue(undefined),
        count: vi.fn().mockResolvedValue(0),
        markStaleRecordingAsCanceled: vi.fn().mockResolvedValue(undefined),
        needsMigration: vi.fn().mockResolvedValue({ needed: false }),
        migrateFromOPFS: vi.fn().mockResolvedValue(0),
        deleteDatabase: vi.fn().mockResolvedValue(undefined),
    } as unknown as RecordingDB
}

function createMockRecordingJournal(): RecordingJournalDB {
    return {
        put: vi.fn().mockResolvedValue(undefined),
        get: vi.fn().mockResolvedValue(undefined),
        list: vi.fn().mockResolvedValue([]),
        delete: vi.fn().mockResolvedValue(undefined),
    } as unknown as RecordingJournalDB
}

function createMockDeps(overrides: Partial<OffscreenDeps> = {}): OffscreenDeps {
    const defaultConfig = new Configuration()
    const defaultVideoFile = new File(['video-data'], 'video-1000.webm', { type: 'video/webm' })
    let locationHash = ''
    return {
        getRecordingInfo: vi.fn().mockReturnValue({
            videoFormat: defaultConfig.videoFormat,
            recordingSize: { width: 1920, height: 1080 },
        }),
        getConfiguration: vi.fn().mockReturnValue(defaultConfig),
        mergeRemoteConfiguration: vi.fn(),
        session: createMockSession(),
        sendEvent: vi.fn(),
        sendException: vi.fn(),
        flush: vi.fn().mockResolvedValue(undefined),
        sendRuntimeMessage: vi.fn().mockResolvedValue(undefined),
        getLocationHash: vi.fn().mockImplementation(() => locationHash),
        setLocationHash: vi.fn().mockImplementation(hash => {
            locationHash = hash
        }),
        recordingDB: createMockRecordingDB(),
        getVideoFile: vi.fn().mockResolvedValue(defaultVideoFile),
        closeDocument: vi.fn(),
        ...overrides,
    }
}

// ---------- start-recording ----------

describe('start-recording', () => {
    it('calls getRecordingInfo with tabSize from message', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({
            type: 'start-recording',
            data: { tabSize: { width: 1280, height: 720 }, streamId: 'stream-1' },
            trigger: 'action-icon',
        })
        expect(deps.getRecordingInfo).toHaveBeenCalledWith({ width: 1280, height: 720 })
    })

    it('calls getConfiguration', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({
            type: 'start-recording',
            data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
            trigger: 'action-icon',
        })
        expect(deps.getConfiguration).toHaveBeenCalled()
    })

    it('sends start_recording event with trigger tag', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({
            type: 'start-recording',
            data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
            trigger: 'keyboard-shortcut',
        })
        expect(deps.sendEvent).toHaveBeenCalledWith({
            type: 'start_recording',
            tags: {
                trigger: 'keyboard-shortcut',
            },
        })
    })

    it('calls session.start with correct config assembled from deps', async () => {
        const config = new Configuration()
        config.microphone = {
            enabled: true,
            gain: 0.8,
            deviceId: 'mic-1',
            noiseSuppression: true,
            echoCancellation: true,
            autoGainControl: false,
        }
        config.cropping = { enabled: true, region: { x: 10, y: 20, width: 640, height: 480 } }
        config.muteRecordingTab = true
        config.audioSeparation = { enabled: true }
        const videoFormat = new VideoFormat(
            'video-and-audio',
            'webm',
            'opus',
            'high',
            256000,
            44100,
            'vp9',
            'high',
            8000000,
            30,
        )
        const deps = createMockDeps({
            getRecordingInfo: vi.fn().mockReturnValue({
                videoFormat,
                recordingSize: { width: 1280, height: 720 },
            }),
            getConfiguration: vi.fn().mockReturnValue(config),
        })
        const handler = new OffscreenHandler(deps)
        const data = { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' }
        await handler.handleMessage({
            type: 'start-recording',
            data,
            trigger: 'action-icon',
        })
        expect(deps.session.start).toHaveBeenCalledWith(data, {
            videoFormat,
            recordingSize: { width: 1280, height: 720 },
            microphone: config.microphone,
            cropping: config.cropping,
            muteRecordingTab: true,
            audioSeparation: { enabled: true },
        })
    })

    it('sets location hash to recording', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({
            type: 'start-recording',
            data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
            trigger: 'action-icon',
        })
        expect(deps.setLocationHash).toHaveBeenCalledWith('recording')
    })

    it('returns StartRecordingResponse from session', async () => {
        const sessionResponse: StartRecordingResponse = {
            startAtMs: 2000,
            mainFilePath: 'video-2000.webm',
            mimeType: 'video/webm',
            recordingMode: 'audio-only',
            micEnabled: true,
        }
        const deps = createMockDeps({
            session: createMockSession({
                start: vi.fn().mockResolvedValue(sessionResponse),
            }),
        })
        const handler = new OffscreenHandler(deps)
        const result = await handler.handleMessage({
            type: 'start-recording',
            data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
            trigger: 'context-menu',
        })
        expect(result).toEqual(sessionResponse)
    })

    it('sets timer and adds stopAtMs when timer enabled', async () => {
        vi.useFakeTimers()
        try {
            const config = new Configuration()
            config.recordingTimer = { enabled: true, durationMinutes: 5, skipStopConfirmation: false }
            const deps = createMockDeps({
                getConfiguration: vi.fn().mockReturnValue(config),
            })
            const handler = new OffscreenHandler(deps)
            const result = await handler.handleMessage({
                type: 'start-recording',
                data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
                trigger: 'action-icon',
            })
            expect(result?.stopAtMs).toBeDefined()
            expect(typeof result?.stopAtMs).toBe('number')
        } finally {
            vi.useRealTimers()
        }
    })

    it('does not set stopAtMs when timer disabled', async () => {
        const config = new Configuration()
        config.recordingTimer = { enabled: false, durationMinutes: 5, skipStopConfirmation: false }
        const deps = createMockDeps({
            getConfiguration: vi.fn().mockReturnValue(config),
        })
        const handler = new OffscreenHandler(deps)
        const result = await handler.handleMessage({
            type: 'start-recording',
            data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
            trigger: 'action-icon',
        })
        expect(result?.stopAtMs).toBeUndefined()
    })

    it('does not set stopAtMs when durationMinutes is 0', async () => {
        const config = new Configuration()
        config.recordingTimer = { enabled: true, durationMinutes: 0, skipStopConfirmation: false }
        const deps = createMockDeps({
            getConfiguration: vi.fn().mockReturnValue(config),
        })
        const handler = new OffscreenHandler(deps)
        const result = await handler.handleMessage({
            type: 'start-recording',
            data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
            trigger: 'action-icon',
        })
        expect(result?.stopAtMs).toBeUndefined()
    })

    it('preserves all three trigger types', async () => {
        const triggers = ['action-icon', 'context-menu', 'keyboard-shortcut'] as const
        for (const trigger of triggers) {
            const deps = createMockDeps()
            const handler = new OffscreenHandler(deps)
            await handler.handleMessage({
                type: 'start-recording',
                data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
                trigger,
            })
            expect(deps.sendEvent).toHaveBeenCalledWith(
                expect.objectContaining({ tags: expect.objectContaining({ trigger }) }),
            )
        }
    })
    it('calls markStaleRecordingAsCanceled before writing new record', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({
            type: 'start-recording',
            data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
            trigger: 'action-icon',
        })
        expect(deps.recordingDB.markStaleRecordingAsCanceled).toHaveBeenCalled()
        // markStaleRecordingAsCanceled should be called before put
        const markOrder = (deps.recordingDB.markStaleRecordingAsCanceled as ReturnType<typeof vi.fn>).mock
            .invocationCallOrder[0]
        const putOrder = (deps.recordingDB.put as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]
        expect(markOrder).toBeLessThan(putOrder)
    })
})

// ---------- stop-recording ----------

describe('stop-recording', () => {
    beforeEach(() => {
        generateThumbnailMock.mockReset().mockResolvedValue(null)
    })

    it('calls session.stop and sends stop_recording event with metrics', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'stop-recording', trigger: 'action-icon' })
        expect(deps.session.stop).toHaveBeenCalled()
        expect(deps.sendEvent).toHaveBeenCalledWith({
            type: 'stop_recording',
            metrics: {
                trigger: 'action-icon',
                recording: {
                    durationSec: 5,
                    filesize: 12345,
                },
            },
        })
    })

    it('clears timer and location hash', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'stop-recording', trigger: 'action-icon' })
        expect(deps.setLocationHash).toHaveBeenCalledWith('')
    })

    it('calls flush', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'stop-recording', trigger: 'action-icon' })
        expect(deps.flush).toHaveBeenCalled()
    })

    it('does not send event when session.stop returns null', async () => {
        const deps = createMockDeps({
            session: createMockSession({
                stop: vi.fn().mockResolvedValue(null),
            }),
        })
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'stop-recording', trigger: 'action-icon' })
        expect(deps.sendEvent).not.toHaveBeenCalled()
        expect(deps.setLocationHash).toHaveBeenCalledWith('')
        expect(deps.flush).toHaveBeenCalled()
    })

    it('sends exception and still clears timer/hash when session.stop throws', async () => {
        const error = new Error('stop failed')
        const deps = createMockDeps({
            session: createMockSession({
                stop: vi.fn().mockRejectedValue(error),
            }),
        })
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'stop-recording', trigger: 'action-icon' })
        expect(deps.sendException).toHaveBeenCalledWith(error, { exceptionSource: 'offscreen.stopRecording' })
        expect(deps.setLocationHash).toHaveBeenCalledWith('')
        expect(deps.flush).toHaveBeenCalled()
    })

    it('preserves trigger in stop_recording event', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'stop-recording', trigger: 'timer' })
        expect(deps.sendEvent).toHaveBeenCalledWith(
            expect.objectContaining({
                metrics: expect.objectContaining({ trigger: 'timer' }),
            }),
        )
    })

    it('clears a previously set recording timer on stop', async () => {
        vi.useFakeTimers()
        try {
            const config = new Configuration()
            config.recordingTimer = { enabled: true, durationMinutes: 10, skipStopConfirmation: false }
            const deps = createMockDeps({
                getConfiguration: vi.fn().mockReturnValue(config),
            })
            const handler = new OffscreenHandler(deps)

            // Start (which sets a timer)
            await handler.handleMessage({
                type: 'start-recording',
                data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
                trigger: 'action-icon',
            })

            // Stop (which should clear the timer)
            await handler.handleMessage({ type: 'stop-recording', trigger: 'action-icon' })

            // Advance time past original timer duration — timer-expired should NOT be sent
            vi.advanceTimersByTime(10 * 60 * 1000 + 1000)
            expect(deps.sendRuntimeMessage).not.toHaveBeenCalledWith({ type: 'timer-expired' })
        } finally {
            vi.useRealTimers()
        }
    })

    it('generates thumbnail and stores it in IndexedDB record', async () => {
        const fakeVideoFile = new Blob(['video-data'], { type: 'video/webm' })
        const fakeThumbnail = new Blob(['jpeg-data'], { type: 'image/jpeg' })
        generateThumbnailMock.mockResolvedValue(fakeThumbnail)
        const deps = createMockDeps({
            getVideoFile: vi.fn().mockResolvedValue(fakeVideoFile),
        })
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'stop-recording', trigger: 'action-icon' })

        expect(deps.getVideoFile).toHaveBeenCalledWith('video-1000.webm')
        expect(generateThumbnailMock).toHaveBeenCalledWith(fakeVideoFile)
        expect(deps.recordingDB.put).toHaveBeenCalledWith(expect.objectContaining({ thumbnail: fakeThumbnail }))
    })

    it('stores null thumbnail and sends exception when getVideoFile throws', async () => {
        const error = new Error('OPFS read failed')
        const deps = createMockDeps({
            getVideoFile: vi.fn().mockRejectedValue(error),
        })
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'stop-recording', trigger: 'action-icon' })

        expect(generateThumbnailMock).not.toHaveBeenCalled()
        expect(deps.sendException).toHaveBeenCalledWith(error, {
            exceptionSource: 'offscreen.stopRecording.thumbnail',
        })
        expect(deps.recordingDB.put).toHaveBeenCalledWith(expect.objectContaining({ thumbnail: null }))
    })

    it('suppresses NoVideoError without sending exception or logging', async () => {
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
            const fakeVideoFile = new Blob(['video-data'], { type: 'video/webm' })
            generateThumbnailMock.mockRejectedValue(new NoVideoError('failed to get video track'))
            const deps = createMockDeps({
                getVideoFile: vi.fn().mockResolvedValue(fakeVideoFile),
            })
            const handler = new OffscreenHandler(deps)
            await handler.handleMessage({ type: 'stop-recording', trigger: 'action-icon' })

            expect(deps.sendException).not.toHaveBeenCalled()
            expect(consoleErrorSpy).not.toHaveBeenCalled()
            expect(deps.recordingDB.put).toHaveBeenCalledWith(expect.objectContaining({ thumbnail: null }))
        } finally {
            consoleErrorSpy.mockRestore()
        }
    })
})

// ---------- cancel-recording ----------

describe('cancel-recording', () => {
    it('calls session.cancel and sends unexpected_stop event', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'cancel-recording' })
        expect(deps.session.cancel).toHaveBeenCalled()
        expect(deps.sendEvent).toHaveBeenCalledWith({
            type: 'unexpected_stop',
            metrics: {
                recording: {
                    durationSec: 3,
                },
            },
        })
    })

    it('clears timer and location hash', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'cancel-recording' })
        expect(deps.setLocationHash).toHaveBeenCalledWith('')
    })

    it('calls flush', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'cancel-recording' })
        expect(deps.flush).toHaveBeenCalled()
    })

    it('sends exception and still clears when session.cancel throws', async () => {
        const error = new Error('cancel failed')
        const deps = createMockDeps({
            session: createMockSession({
                cancel: vi.fn().mockRejectedValue(error),
            }),
        })
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'cancel-recording' })
        expect(deps.sendException).toHaveBeenCalledWith(error, { exceptionSource: 'offscreen.cancelRecording' })
        expect(deps.setLocationHash).toHaveBeenCalledWith('')
        expect(deps.flush).toHaveBeenCalled()
    })

    it('marks recording as canceled instead of deleting on cancel after start', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        // Start a recording first to set currentRecordingStartAtMs
        await handler.handleMessage({
            type: 'start-recording',
            data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
            trigger: 'action-icon',
        })
        await handler.handleMessage({ type: 'cancel-recording' })
        // markStaleRecordingAsCanceled is called (once from start, once from cancel)
        expect(deps.recordingDB.markStaleRecordingAsCanceled).toHaveBeenCalledTimes(2)
        // delete should NOT be called
        expect(deps.recordingDB.delete).not.toHaveBeenCalled()
    })
})

// ---------- save-config-local ----------

describe('save-config-local', () => {
    it('calls mergeRemoteConfiguration with data', async () => {
        const data = { userId: 'test-user' } as Configuration
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'save-config-local', data })
        expect(deps.mergeRemoteConfiguration).toHaveBeenCalledWith(data)
    })

    it('calls flush', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'save-config-local', data: {} as Configuration })
        expect(deps.flush).toHaveBeenCalled()
    })
})

// ---------- update-recording-timer ----------

describe('update-recording-timer', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })
    afterEach(() => {
        vi.useRealTimers()
    })

    it('sets timer and sends timer-updated when recording and enabled', async () => {
        const deps = createMockDeps({
            getLocationHash: vi.fn().mockReturnValue('#recording'),
        })
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({
            type: 'update-recording-timer',
            enabled: true,
            durationMinutes: 15,
        })
        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'timer-updated', stopAtMs: expect.any(Number) }),
        )
    })

    it('clears timer and sends timer-updated when recording and disabled', async () => {
        const deps = createMockDeps({
            getLocationHash: vi.fn().mockReturnValue('#recording'),
        })
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({
            type: 'update-recording-timer',
            enabled: false,
            durationMinutes: 0,
        })
        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'timer-updated', stopAtMs: null }),
        )
    })

    it('does nothing when not recording', async () => {
        const deps = createMockDeps({
            getLocationHash: vi.fn().mockReturnValue(''),
        })
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({
            type: 'update-recording-timer',
            enabled: true,
            durationMinutes: 10,
        })
        expect(deps.sendRuntimeMessage).not.toHaveBeenCalled()
    })

    it('replaces existing timer when called again', async () => {
        const deps = createMockDeps({
            getLocationHash: vi.fn().mockReturnValue('#recording'),
        })
        const handler = new OffscreenHandler(deps)

        // Set first timer (5 min)
        await handler.handleMessage({
            type: 'update-recording-timer',
            enabled: true,
            durationMinutes: 5,
        })
        const firstStopAtMs = (deps.sendRuntimeMessage as Mock).mock.calls[0][0].stopAtMs

        // Set second timer (10 min)
        await handler.handleMessage({
            type: 'update-recording-timer',
            enabled: true,
            durationMinutes: 10,
        })
        const secondStopAtMs = (deps.sendRuntimeMessage as Mock).mock.calls[1][0].stopAtMs

        expect(secondStopAtMs).toBeGreaterThan(firstStopAtMs)

        // Advancing past 5 min should NOT fire timer-expired (first timer replaced)
        vi.advanceTimersByTime(5 * 60 * 1000 + 1000)
        expect(deps.sendRuntimeMessage).not.toHaveBeenCalledWith({ type: 'timer-expired' })
    })
})

// ---------- exception ----------

describe('exception', () => {
    it('throws the exception data', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        const error = new Error('test exception')
        await expect(handler.handleMessage({ type: 'exception', data: error })).rejects.toBe(error)
    })

    it('throws non-Error data as-is', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await expect(handler.handleMessage({ type: 'exception', data: 'string error' })).rejects.toBe('string error')
    })
})

// ---------- sentry-event ----------

describe('sentry-event', () => {
    it('calls sendEvent with the event payload', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({
            type: 'sentry-event',
            event: {
                type: 'migration_start',
                metrics: { opfsMainFileCount: 5, idbRecordCount: 3 },
            },
        })
        expect(deps.sendEvent).toHaveBeenCalledWith({
            type: 'migration_start',
            metrics: { opfsMainFileCount: 5, idbRecordCount: 3 },
        })
    })
})

// ---------- preview-control ----------

describe('preview-control', () => {
    it('calls session.startPreview on start action', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'preview-control', action: 'start' })
        expect(deps.session.startPreview).toHaveBeenCalled()
        expect(deps.session.stopPreview).not.toHaveBeenCalled()
    })

    it('calls session.stopPreview on stop action', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'preview-control', action: 'stop' })
        expect(deps.session.stopPreview).toHaveBeenCalled()
        expect(deps.session.startPreview).not.toHaveBeenCalled()
    })
})

// ---------- update-crop-region ----------

describe('update-crop-region', () => {
    it('calls session.updateCropRegion with region', async () => {
        const region = { x: 10, y: 20, width: 640, height: 480 }
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'update-crop-region', region })
        expect(deps.session.updateCropRegion).toHaveBeenCalledWith(region)
    })
})

// ---------- timer integration ----------

describe('recording timer', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })
    afterEach(() => {
        vi.useRealTimers()
    })

    it('sends timer-expired message when timer fires', async () => {
        const config = new Configuration()
        config.recordingTimer = { enabled: true, durationMinutes: 2, skipStopConfirmation: false }
        const deps = createMockDeps({
            getConfiguration: vi.fn().mockReturnValue(config),
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({
            type: 'start-recording',
            data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
            trigger: 'action-icon',
        })

        // Advance time to just before expiry — should not fire
        vi.advanceTimersByTime(2 * 60 * 1000 - 1)
        expect(deps.sendRuntimeMessage).not.toHaveBeenCalledWith({ type: 'timer-expired' })

        // Advance past expiry
        vi.advanceTimersByTime(2)
        await Promise.resolve() // flush microtask
        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith({ type: 'timer-expired' })
    })

    it('clearing timer before expiry prevents timer-expired', async () => {
        const config = new Configuration()
        config.recordingTimer = { enabled: true, durationMinutes: 5, skipStopConfirmation: false }
        const deps = createMockDeps({
            getConfiguration: vi.fn().mockReturnValue(config),
        })
        const handler = new OffscreenHandler(deps)

        // Start recording (sets timer)
        await handler.handleMessage({
            type: 'start-recording',
            data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
            trigger: 'action-icon',
        })

        // Cancel recording (clears timer)
        await handler.handleMessage({ type: 'cancel-recording' })

        // Advance past original timer
        vi.advanceTimersByTime(5 * 60 * 1000 + 1000)
        expect(deps.sendRuntimeMessage).not.toHaveBeenCalledWith({ type: 'timer-expired' })
    })

    it('update-recording-timer can set a new timer that fires', async () => {
        const deps = createMockDeps({
            getLocationHash: vi.fn().mockReturnValue('#recording'),
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({
            type: 'update-recording-timer',
            enabled: true,
            durationMinutes: 1,
        })

        vi.advanceTimersByTime(1 * 60 * 1000 + 1)
        await Promise.resolve()
        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith({ type: 'timer-expired' })
    })
})

// ---------- unknown / unhandled message types ----------

describe('unknown message type', () => {
    it('returns null for unhandled message types', () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        const result = handler.handleMessage({ type: 'fetch-config' } as unknown as Message)
        expect(result).toBeNull()
    })
})

// ---------- pause-recording ----------

describe('pause-recording', () => {
    it('calls session.pause()', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'pause-recording', trigger: 'keyboard-shortcut' })
        expect(deps.session.pause).toHaveBeenCalled()
    })
})

// ---------- resume-recording ----------

describe('resume-recording', () => {
    it('calls session.resume()', async () => {
        const deps = createMockDeps()
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage({ type: 'resume-recording', trigger: 'keyboard-shortcut' })
        expect(deps.session.resume).toHaveBeenCalled()
    })
})

// ---------- pause/resume timer coordination ----------

describe('pause/resume timer coordination', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('pausing recording pauses the timer', async () => {
        const deps = createMockDeps({
            getLocationHash: vi.fn().mockReturnValue('#recording'),
        })
        const handler = new OffscreenHandler(deps)

        // Start with timer
        await handler.handleMessage({
            type: 'update-recording-timer',
            enabled: true,
            durationMinutes: 1,
        })

        // Advance 30 seconds
        vi.advanceTimersByTime(30_000)

        // Pause recording
        await handler.handleMessage({ type: 'pause-recording', trigger: 'keyboard-shortcut' })

        // Advance past original timer end
        vi.advanceTimersByTime(60_000)
        await Promise.resolve()

        // Timer should NOT have expired
        expect(deps.sendRuntimeMessage).not.toHaveBeenCalledWith({ type: 'timer-expired' })
    })

    it('pausing recording does not send timer-updated', async () => {
        const deps = createMockDeps({
            getLocationHash: vi.fn().mockReturnValue('#recording'),
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({
            type: 'update-recording-timer',
            enabled: true,
            durationMinutes: 1,
        })

        // Clear the timer-updated from setRecordingTimer
        ;(deps.sendRuntimeMessage as import('vitest').Mock).mockClear()

        vi.advanceTimersByTime(30_000)
        await handler.handleMessage({ type: 'pause-recording', trigger: 'keyboard-shortcut' })

        // timer-updated should NOT have been sent on pause
        expect(deps.sendRuntimeMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'timer-updated' }))
    })

    it('resuming recording sends timer-updated with new stopAtMs', async () => {
        const deps = createMockDeps({
            getLocationHash: vi.fn().mockReturnValue('#recording'),
        })
        const handler = new OffscreenHandler(deps)

        // Start with 1-minute timer
        await handler.handleMessage({
            type: 'update-recording-timer',
            enabled: true,
            durationMinutes: 1,
        })

        // Advance 30 seconds (30s remaining)
        vi.advanceTimersByTime(30_000)

        // Pause
        await handler.handleMessage({ type: 'pause-recording', trigger: 'keyboard-shortcut' })

        // Wait 10 seconds while paused
        vi.advanceTimersByTime(10_000)

        // Resume
        await handler.handleMessage({ type: 'resume-recording', trigger: 'keyboard-shortcut' })

        // timer-updated should have been sent with a new stopAtMs
        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'timer-updated', stopAtMs: expect.any(Number) }),
        )

        // Timer should fire after remaining ~30 seconds
        vi.advanceTimersByTime(30_001)
        await Promise.resolve()

        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith({ type: 'timer-expired' })
    })
})

// ---------- model download ----------

describe('start-model-download', () => {
    it('downloads model, logs duration to Sentry, and sends complete message', async () => {
        const mockModelDownloader = {
            download: vi.fn().mockImplementation(async (onProgress?: (p: any) => void) => {
                onProgress?.({
                    loaded: 50,
                    total: 100,
                    file: 'test.onnx',
                    fileIndex: 1,
                    totalFiles: 2,
                })
            }),
            abort: vi.fn(),
            clearCache: vi.fn().mockResolvedValue(undefined),
            isDownloading: false,
            getProgress: vi.fn().mockReturnValue(null),
        }
        const deps = createMockDeps({
            transcriptionModelDownloader: mockModelDownloader as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'start-model-download', modelType: 'transcription' })

        expect(mockModelDownloader.download).toHaveBeenCalled()
        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith({
            type: 'model-download-progress',
            modelType: 'transcription',
            loaded: 50,
            total: 100,
            file: 'test.onnx',
            fileIndex: 1,
            totalFiles: 2,
        })
        expect(deps.sendEvent).toHaveBeenCalledWith({
            type: 'model_download_complete',
            metrics: {
                totalMs: expect.any(Number),
            },
        })
        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith({
            type: 'model-download-complete',
            modelType: 'transcription',
        })
    })

    it('handles aborted model download without sending Sentry event', async () => {
        const mockModelDownloader = {
            download: vi.fn().mockRejectedValue(new Error('Model download aborted')),
            abort: vi.fn(),
            clearCache: vi.fn().mockResolvedValue(undefined),
            isDownloading: false,
            getProgress: vi.fn().mockReturnValue(null),
        }
        const deps = createMockDeps({
            transcriptionModelDownloader: mockModelDownloader as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'start-model-download', modelType: 'transcription' })

        expect(mockModelDownloader.clearCache).toHaveBeenCalled()
        expect(deps.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'model_download_complete' }))
        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith({
            type: 'model-download-error',
            modelType: 'transcription',
            error: 'Model download aborted',
        })
    })

    it('handles model download failure with exception logging', async () => {
        const downloadErr = new Error('Network error')
        const mockModelDownloader = {
            download: vi.fn().mockRejectedValue(downloadErr),
            abort: vi.fn(),
            clearCache: vi.fn().mockResolvedValue(undefined),
            isDownloading: false,
            getProgress: vi.fn().mockReturnValue(null),
        }
        const deps = createMockDeps({
            transcriptionModelDownloader: mockModelDownloader as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'start-model-download', modelType: 'transcription' })

        expect(deps.sendException).toHaveBeenCalledWith(downloadErr, {
            exceptionSource: 'offscreen.handleStartModelDownload',
        })
        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith({
            type: 'model-download-error',
            modelType: 'transcription',
            error: 'Network error',
        })
    })

    it('does nothing when modelDownloader is not provided', async () => {
        const deps = createMockDeps({ transcriptionModelDownloader: undefined })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'start-model-download', modelType: 'transcription' })

        expect(deps.sendEvent).not.toHaveBeenCalled()
        expect(deps.sendRuntimeMessage).not.toHaveBeenCalled()
    })

    it('downloads summary model when modelType is summary', async () => {
        const mockSummaryModelDownloader = {
            download: vi.fn().mockImplementation(async (onProgress?: (p: any) => void) => {
                onProgress?.({
                    loaded: 30,
                    total: 60,
                    file: 'summary.onnx',
                    fileIndex: 1,
                    totalFiles: 1,
                })
            }),
            abort: vi.fn(),
            clearCache: vi.fn().mockResolvedValue(undefined),
            isDownloading: false,
            getProgress: vi.fn().mockReturnValue(null),
        }
        const deps = createMockDeps({
            summaryModelDownloader: mockSummaryModelDownloader as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'start-model-download', modelType: 'summary' })

        expect(mockSummaryModelDownloader.download).toHaveBeenCalled()
        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith({
            type: 'model-download-progress',
            modelType: 'summary',
            loaded: 30,
            total: 60,
            file: 'summary.onnx',
            fileIndex: 1,
            totalFiles: 1,
        })
        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith({
            type: 'model-download-complete',
            modelType: 'summary',
        })
    })
})

describe('cancel-model-download', () => {
    it('aborts download and clears cache for transcription', async () => {
        const mockModelDownloader = {
            download: vi.fn(),
            abort: vi.fn(),
            clearCache: vi.fn().mockResolvedValue(undefined),
            isDownloading: false,
            getProgress: vi.fn().mockReturnValue(null),
        }
        const deps = createMockDeps({
            transcriptionModelDownloader: mockModelDownloader as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'cancel-model-download', modelType: 'transcription' })

        expect(mockModelDownloader.abort).toHaveBeenCalled()
        expect(mockModelDownloader.clearCache).toHaveBeenCalled()
    })

    it('aborts download and clears cache for summary', async () => {
        const mockSummaryModelDownloader = {
            download: vi.fn(),
            abort: vi.fn(),
            clearCache: vi.fn().mockResolvedValue(undefined),
            isDownloading: false,
            getProgress: vi.fn().mockReturnValue(null),
        }
        const deps = createMockDeps({
            summaryModelDownloader: mockSummaryModelDownloader as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'cancel-model-download', modelType: 'summary' })

        expect(mockSummaryModelDownloader.abort).toHaveBeenCalled()
        expect(mockSummaryModelDownloader.clearCache).toHaveBeenCalled()
    })
})

describe('query-model-download-status', () => {
    it('responds with download status and progress', async () => {
        const progress = {
            loaded: 100,
            total: 200,
            file: 'test.onnx',
            fileIndex: 1,
            totalFiles: 1,
        }
        const mockModelDownloader = {
            download: vi.fn(),
            abort: vi.fn(),
            clearCache: vi.fn(),
            isDownloading: true,
            getProgress: vi.fn().mockReturnValue(progress),
        }
        const deps = createMockDeps({
            transcriptionModelDownloader: mockModelDownloader as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'query-model-download-status', modelType: 'transcription' })

        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith({
            type: 'model-download-status-response',
            modelType: 'transcription',
            isDownloading: true,
            progress: {
                loaded: 100,
                total: 200,
                file: 'test.onnx',
                fileIndex: 1,
                totalFiles: 1,
            },
        })
    })

    it('responds with download status and progress for summary', async () => {
        const mockSummaryModelDownloader = {
            download: vi.fn(),
            abort: vi.fn(),
            clearCache: vi.fn(),
            isDownloading: false,
            getProgress: vi.fn().mockReturnValue(null),
        }
        const deps = createMockDeps({
            summaryModelDownloader: mockSummaryModelDownloader as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'query-model-download-status', modelType: 'summary' })

        expect(deps.sendRuntimeMessage).toHaveBeenCalledWith({
            type: 'model-download-status-response',
            modelType: 'summary',
            isDownloading: false,
            progress: null,
        })
    })
})

describe('offscreen document lifecycle (closeDocument)', () => {
    it('does NOT close document immediately on stop-recording, but closes on subsequent close-offscreen-if-idle', async () => {
        const deps = createMockDeps()
        deps.setLocationHash('#recording')
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'stop-recording', trigger: 'action-icon' })
        expect(deps.closeDocument).not.toHaveBeenCalled()

        await handler.handleMessage({ type: 'close-offscreen-if-idle' })
        expect(deps.closeDocument).toHaveBeenCalledTimes(1)
    })

    it('does NOT close document on close-offscreen-if-idle when transcription is in progress', async () => {
        const mockTranscriptionSession = {
            isTranscribing: vi.fn().mockReturnValue(true),
            hasActiveTasks: vi.fn().mockReturnValue(true),
            transcribe: vi.fn(),
        }
        const deps = createMockDeps({
            transcriptionSession: mockTranscriptionSession as any,
        })
        deps.setLocationHash('#recording')
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'stop-recording', trigger: 'action-icon' })
        expect(deps.closeDocument).not.toHaveBeenCalled()

        await handler.handleMessage({ type: 'close-offscreen-if-idle' })
        expect(deps.closeDocument).not.toHaveBeenCalled()
    })

    it('does NOT close document on close-offscreen-if-idle when model download is in progress', async () => {
        const mockModelDownloader = {
            isDownloading: true,
            download: vi.fn(),
            abort: vi.fn(),
            clearCache: vi.fn(),
            getProgress: vi.fn().mockReturnValue(null),
        }
        const deps = createMockDeps({
            transcriptionModelDownloader: mockModelDownloader as any,
        })
        deps.setLocationHash('#recording')
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'stop-recording', trigger: 'action-icon' })
        expect(deps.closeDocument).not.toHaveBeenCalled()

        await handler.handleMessage({ type: 'close-offscreen-if-idle' })
        expect(deps.closeDocument).not.toHaveBeenCalled()
    })

    it('does NOT close document immediately on cancel-recording, but closes on subsequent close-offscreen-if-idle', async () => {
        const deps = createMockDeps()
        deps.setLocationHash('#recording')
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'cancel-recording' })
        expect(deps.closeDocument).not.toHaveBeenCalled()

        await handler.handleMessage({ type: 'close-offscreen-if-idle' })
        expect(deps.closeDocument).toHaveBeenCalledTimes(1)
    })

    it('does NOT close document on cancel-recording followed by close-offscreen-if-idle when transcription is in progress', async () => {
        const mockTranscriptionSession = {
            isTranscribing: vi.fn().mockReturnValue(true),
            hasActiveTasks: vi.fn().mockReturnValue(true),
            transcribe: vi.fn(),
        }
        const deps = createMockDeps({
            transcriptionSession: mockTranscriptionSession as any,
        })
        deps.setLocationHash('#recording')
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'cancel-recording' })
        expect(deps.closeDocument).not.toHaveBeenCalled()

        await handler.handleMessage({ type: 'close-offscreen-if-idle' })
        expect(deps.closeDocument).not.toHaveBeenCalled()
    })

    it('closes document when transcription completes and no other tasks are active', async () => {
        const mockTranscriptionSession = {
            isTranscribing: vi.fn().mockReturnValue(false),
            hasActiveTasks: vi.fn().mockReturnValue(false),
            transcribe: vi.fn().mockResolvedValue(undefined),
        }
        const deps = createMockDeps({
            transcriptionSession: mockTranscriptionSession as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'start-transcription', path: 'video-1000.webm' })

        expect(mockTranscriptionSession.transcribe).toHaveBeenCalledWith('video-1000.webm')
        expect(deps.closeDocument).toHaveBeenCalledTimes(1)
    })

    it('does NOT close document when transcription completes but recording is active', async () => {
        const mockTranscriptionSession = {
            isTranscribing: vi.fn().mockReturnValue(false),
            hasActiveTasks: vi.fn().mockReturnValue(false),
            transcribe: vi.fn().mockResolvedValue(undefined),
        }
        const deps = createMockDeps({
            getLocationHash: vi.fn().mockReturnValue('#recording'),
            transcriptionSession: mockTranscriptionSession as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'start-transcription', path: 'video-1000.webm' })

        expect(deps.closeDocument).not.toHaveBeenCalled()
    })

    it('closes document when transcription fails and no other tasks are active', async () => {
        const mockTranscriptionSession = {
            isTranscribing: vi.fn().mockReturnValue(false),
            hasActiveTasks: vi.fn().mockReturnValue(false),
            transcribe: vi.fn().mockRejectedValue(new Error('GPU failed')),
        }
        const deps = createMockDeps({
            transcriptionSession: mockTranscriptionSession as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'start-transcription', path: 'video-1000.webm' })

        expect(deps.closeDocument).toHaveBeenCalledTimes(1)
    })

    it('closes document when model download completes and no other tasks are active', async () => {
        const mockModelDownloader = {
            isDownloading: false,
            download: vi.fn().mockResolvedValue(undefined),
            abort: vi.fn(),
            clearCache: vi.fn(),
            getProgress: vi.fn().mockReturnValue(null),
        }
        const deps = createMockDeps({
            transcriptionModelDownloader: mockModelDownloader as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'start-model-download', modelType: 'transcription' })

        expect(deps.closeDocument).toHaveBeenCalledTimes(1)
    })

    it('closes document when model download is cancelled and no other tasks are active', async () => {
        const mockModelDownloader = {
            isDownloading: false,
            download: vi.fn(),
            abort: vi.fn(),
            clearCache: vi.fn().mockResolvedValue(undefined),
            getProgress: vi.fn().mockReturnValue(null),
        }
        const deps = createMockDeps({
            transcriptionModelDownloader: mockModelDownloader as any,
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage({ type: 'cancel-model-download', modelType: 'transcription' })

        expect(deps.closeDocument).toHaveBeenCalledTimes(1)
    })
})

// ---------- cancel-tasks-for-path ----------

describe('cancel-tasks-for-path', () => {
    it('cancels transcription and summary sessions and returns Promise<void>', async () => {
        const mockTranscriptionSession = {
            isTranscribing: vi.fn().mockReturnValue(false),
            hasActiveTasks: vi.fn().mockReturnValue(false),
            transcribe: vi.fn(),
            cancel: vi.fn(),
        }
        const mockSummarySession = {
            isSummarizing: vi.fn().mockReturnValue(false),
            hasActiveTasks: vi.fn().mockReturnValue(false),
            summarize: vi.fn(),
            cancel: vi.fn(),
        }
        const deps = createMockDeps({
            transcriptionSession: mockTranscriptionSession as any,
            summarySession: mockSummarySession as any,
        })
        const handler = new OffscreenHandler(deps)

        const result = handler.handleMessage({
            type: 'cancel-tasks-for-path',
            path: 'video-1000.webm',
        })

        expect(result).toBeInstanceOf(Promise)
        await result

        expect(mockTranscriptionSession.cancel).toHaveBeenCalledWith('video-1000.webm')
        expect(mockSummarySession.cancel).toHaveBeenCalledWith('video-1000.webm')
        expect(deps.closeDocument).toHaveBeenCalledTimes(1)
    })
})

describe('recording journal', () => {
    const startMessage: Message = {
        type: 'start-recording',
        data: { tabSize: { width: 1920, height: 1080 }, streamId: 'stream-1' },
        trigger: 'action-icon',
    }
    const stopMessage: Message = {
        type: 'stop-recording',
        trigger: 'action-icon',
    }
    const cancelMessage: Message = {
        type: 'cancel-recording',
    }

    it('writes an initial journal on start-recording', async () => {
        const recordingJournal = createMockRecordingJournal()
        const deps = createMockDeps({ recordingJournal })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage(startMessage)

        expect(recordingJournal.put).toHaveBeenCalledWith({
            startAtMs: 1000,
            lastHeartbeatAt: expect.any(Number),
            bytesWritten: 0,
        })
    })

    it('reports and deletes leftover journals before writing the new journal on start-recording', async () => {
        const recordingJournal = createMockRecordingJournal()
        ;(recordingJournal.list as Mock).mockResolvedValue([
            { startAtMs: 500, lastHeartbeatAt: 60500, bytesWritten: 777 },
        ])
        const deps = createMockDeps({ recordingJournal })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage(startMessage)

        expect(deps.sendEvent).toHaveBeenCalledWith({
            type: 'interrupted_recording',
            metrics: { recording: { durationSec: 60, filesize: 777, interruptionReason: 'unknown' } },
        })
        expect(recordingJournal.delete).toHaveBeenCalledWith(500)
        expect((recordingJournal.delete as Mock).mock.invocationCallOrder[0]).toBeLessThan(
            (recordingJournal.put as Mock).mock.invocationCallOrder[0],
        )
    })

    it('does not send interrupted_recording event when there are no leftover journals', async () => {
        const recordingJournal = createMockRecordingJournal()
        ;(recordingJournal.list as Mock).mockResolvedValue([])
        const deps = createMockDeps({ recordingJournal })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage(startMessage)

        expect(deps.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'interrupted_recording' }))
        expect(recordingJournal.delete).not.toHaveBeenCalled()
    })

    it('flushes telemetry and closes the document after a check when idle', async () => {
        const recordingJournal = createMockRecordingJournal()
        ;(recordingJournal.list as Mock).mockResolvedValue([
            { startAtMs: 500, lastHeartbeatAt: 60500, bytesWritten: 777, sessionBootId: 'boot-1', documentId: 'doc-1' },
        ])
        const deps = createMockDeps({
            recordingJournal,
            getSessionBootId: vi.fn().mockResolvedValue('boot-1'),
            documentId: 'doc-2',
        })
        const handler = new OffscreenHandler(deps)
        const checkMessage: CheckRecordingJournalsMessage = { type: 'check-recording-journals' }

        await handler.handleMessage(checkMessage)

        expect(deps.flush).toHaveBeenCalled()
        expect(deps.closeDocument).toHaveBeenCalledOnce()
    })

    it('does not close the document after a check while a recording is in progress', async () => {
        const recordingJournal = createMockRecordingJournal()
        const deps = createMockDeps({
            recordingJournal,
            getSessionBootId: vi.fn().mockResolvedValue('boot-1'),
            documentId: 'doc-1',
        })
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage(startMessage)
        const checkMessage: CheckRecordingJournalsMessage = { type: 'check-recording-journals' }

        await handler.handleMessage(checkMessage)

        expect(deps.closeDocument).not.toHaveBeenCalled()
    })

    it('writes the session boot id and document id into the journal', async () => {
        const recordingJournal = createMockRecordingJournal()
        const deps = createMockDeps({
            recordingJournal,
            getSessionBootId: () => Promise.resolve('boot-1'),
            documentId: 'doc-1',
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage(startMessage)

        expect(recordingJournal.put).toHaveBeenCalledWith(
            expect.objectContaining({ sessionBootId: 'boot-1', documentId: 'doc-1' }),
        )
    })

    it('classifies an interruption as offscreen_closed when only the document changed', async () => {
        const recordingJournal = createMockRecordingJournal()
        ;(recordingJournal.list as Mock).mockResolvedValue([
            { startAtMs: 500, lastHeartbeatAt: 60500, bytesWritten: 777, sessionBootId: 'boot-1', documentId: 'doc-1' },
        ])
        const deps = createMockDeps({
            recordingJournal,
            getSessionBootId: () => Promise.resolve('boot-1'),
            documentId: 'doc-2',
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage(startMessage)

        expect(deps.sendEvent).toHaveBeenCalledWith({
            type: 'interrupted_recording',
            metrics: { recording: { durationSec: 60, filesize: 777, interruptionReason: 'offscreen_closed' } },
        })
    })

    it('classifies an interruption as session_lost when the same document reports it', async () => {
        const recordingJournal = createMockRecordingJournal()
        ;(recordingJournal.list as Mock).mockResolvedValue([
            { startAtMs: 500, lastHeartbeatAt: 60500, bytesWritten: 777, sessionBootId: 'boot-1', documentId: 'doc-1' },
        ])
        const deps = createMockDeps({
            recordingJournal,
            getSessionBootId: () => Promise.resolve('boot-1'),
            documentId: 'doc-1',
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage(startMessage)

        expect(deps.sendEvent).toHaveBeenCalledWith({
            type: 'interrupted_recording',
            metrics: { recording: { durationSec: 60, filesize: 777, interruptionReason: 'session_lost' } },
        })
    })

    it('classifies an interruption as extension_restarted when the boot id changed', async () => {
        const recordingJournal = createMockRecordingJournal()
        ;(recordingJournal.list as Mock).mockResolvedValue([
            { startAtMs: 500, lastHeartbeatAt: 60500, bytesWritten: 777, sessionBootId: 'boot-1', documentId: 'doc-1' },
        ])
        const deps = createMockDeps({
            recordingJournal,
            getSessionBootId: () => Promise.resolve('boot-2'),
            documentId: 'doc-2',
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage(startMessage)

        expect(deps.sendEvent).toHaveBeenCalledWith({
            type: 'interrupted_recording',
            metrics: { recording: { durationSec: 60, filesize: 777, interruptionReason: 'extension_restarted' } },
        })
    })

    it('reports unknown and surfaces the error when the boot id cannot be fetched', async () => {
        const recordingJournal = createMockRecordingJournal()
        ;(recordingJournal.list as Mock).mockResolvedValue([
            { startAtMs: 500, lastHeartbeatAt: 60500, bytesWritten: 777, sessionBootId: 'boot-1', documentId: 'doc-1' },
        ])
        const bootError = new Error('storage unavailable')
        const deps = createMockDeps({
            recordingJournal,
            getSessionBootId: () => Promise.reject(bootError),
            documentId: 'doc-2',
        })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage(startMessage)

        expect(deps.sendEvent).toHaveBeenCalledWith({
            type: 'interrupted_recording',
            metrics: { recording: { durationSec: 60, filesize: 777, interruptionReason: 'unknown' } },
        })
        expect(deps.sendException).toHaveBeenCalledWith(bootError, { exceptionSource: 'offscreen.getSessionBootId' })
    })

    it('reports leftover journals when asked to check', async () => {
        const recordingJournal = createMockRecordingJournal()
        ;(recordingJournal.list as Mock).mockResolvedValue([
            { startAtMs: 500, lastHeartbeatAt: 60500, bytesWritten: 777, sessionBootId: 'boot-1', documentId: 'doc-1' },
        ])
        const deps = createMockDeps({
            recordingJournal,
            getSessionBootId: vi.fn().mockResolvedValue('boot-1'),
            documentId: 'doc-2',
        })
        const handler = new OffscreenHandler(deps)
        const checkMessage: CheckRecordingJournalsMessage = { type: 'check-recording-journals' }

        await handler.handleMessage(checkMessage)

        expect(deps.sendEvent).toHaveBeenCalledWith({
            type: 'interrupted_recording',
            metrics: { recording: { durationSec: 60, filesize: 777, interruptionReason: 'offscreen_closed' } },
        })
        expect(recordingJournal.delete).toHaveBeenCalledWith(500)
    })

    it('does not report the journal of the session currently recording in this document', async () => {
        const recordingJournal = createMockRecordingJournal()
        const deps = createMockDeps({
            recordingJournal,
            getSessionBootId: vi.fn().mockResolvedValue('boot-1'),
            documentId: 'doc-1',
        })
        const handler = new OffscreenHandler(deps)
        await handler.handleMessage(startMessage)
        ;(recordingJournal.list as Mock).mockResolvedValue([
            { startAtMs: 1000, lastHeartbeatAt: 61000, bytesWritten: 5, sessionBootId: 'boot-1', documentId: 'doc-1' },
        ])
        const checkMessage: CheckRecordingJournalsMessage = { type: 'check-recording-journals' }

        await handler.handleMessage(checkMessage)

        expect(deps.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'interrupted_recording' }))
        expect(recordingJournal.delete).not.toHaveBeenCalled()
    })

    it('deletes the journal on stop-recording', async () => {
        const recordingJournal = createMockRecordingJournal()
        const deps = createMockDeps({ recordingJournal })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage(startMessage)
        await handler.handleMessage(stopMessage)

        expect(recordingJournal.delete).toHaveBeenCalledWith(1000)
    })

    it('deletes the journal on cancel-recording', async () => {
        const recordingJournal = createMockRecordingJournal()
        const deps = createMockDeps({ recordingJournal })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage(startMessage)
        await handler.handleMessage(cancelMessage)

        expect(recordingJournal.delete).toHaveBeenCalledWith(1000)
    })

    it('deletes the journal even when session.stop() rejects', async () => {
        const recordingJournal = createMockRecordingJournal()
        const deps = createMockDeps({ recordingJournal })
        const handler = new OffscreenHandler(deps)

        await handler.handleMessage(startMessage)
        ;(deps.session.stop as Mock).mockRejectedValue(new Error('finalize failed'))
        await handler.handleMessage(stopMessage)

        expect(recordingJournal.delete).toHaveBeenCalledWith(1000)
    })

    it('does not write a journal when the session is cancelled during startup', async () => {
        const recordingJournal = createMockRecordingJournal()
        let resolveList: (journals: never[]) => void = () => {}
        ;(recordingJournal.list as Mock).mockImplementation(
            () =>
                new Promise<never[]>(resolve => {
                    resolveList = resolve
                }),
        )
        const deps = createMockDeps({ recordingJournal })
        const handler = new OffscreenHandler(deps)

        const startPromise = handler.handleMessage(startMessage)
        await vi.waitFor(() => {
            expect(recordingJournal.list).toHaveBeenCalled()
        })

        await handler.handleMessage(cancelMessage)
        resolveList([])
        await startPromise

        expect(recordingJournal.put).not.toHaveBeenCalled()
    })

    it('still returns start response and reports exception when recordingJournal.put rejects', async () => {
        const recordingJournal = createMockRecordingJournal()
        ;(recordingJournal.put as Mock).mockRejectedValue(new Error('journal write failed'))
        const deps = createMockDeps({ recordingJournal })
        const handler = new OffscreenHandler(deps)

        const response = await handler.handleMessage(startMessage)

        expect(response).toEqual(expect.objectContaining({ startAtMs: 1000 }))
        expect(deps.sendException).toHaveBeenCalledWith(expect.anything(), {
            exceptionSource: 'offscreen.startRecording.journal',
        })
    })
})
