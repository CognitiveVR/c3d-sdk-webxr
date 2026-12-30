/**
 * c3d.clips: starting, ending and sending clips, the platform's limits, part numbering, resends and
 * the end of a session. fetch is mocked; every clips body is read back with the generated decoder.
 */
import fs from 'fs';
import path from 'path';
import { decodeClips } from '../capnp/decode-clips';

const scene = { sceneName: 'BasicScene', sceneId: '93f486e4-0e22-4650-946a-e64ce527f915', versionNumber: '1' };
const otherScene = { sceneName: 'OtherScene', sceneId: 'b3ad7467-7ef8-43e7-93e6-6b62b3b9c52d', versionNumber: '2' };
const RETRY_AFTER = 5000;
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const NOW_SECONDS = NOW / 1000;

let requests;
let respond;

const ok = () => Promise.resolve({ status: 200, text: () => Promise.resolve('') });
const status = (code, text = '') => () => Promise.resolve({ status: code, text: () => Promise.resolve(text) });

function load() {
    let C3D;
    jest.isolateModules(() => {
        jest.doMock('../src/utils/environment', () => ({
            ...jest.requireActual('../src/utils/environment'),
            fetch: (url, options) => {
                requests.push({ url, options });
                return respond(url, options);
            },
        }));
        C3D = require('../src/index').default;
    });
    return C3D;
}

async function startSession(config = {}) {
    const C3D = load();
    const c3d = new C3D({ config: { APIKey: 'test-key', networkHost: 'data.c3ddev.com', allSceneData: [scene, otherScene], automaticSendInterval: 0, ...config } });
    c3d.setScene(scene.sceneName);
    c3d.deviceId = 'device-1';
    c3d.deviceIdPromise = null;
    jest.spyOn(c3d.fpsTracker, 'start').mockImplementation(() => {});
    await c3d.startSession(null);
    return c3d;
}

const clipRequests = () => requests.filter(({ url }) => url.includes('/capnp/clips/'));
const sentParts = () => clipRequests().map(({ options }) => decodeClips(options.body));

beforeEach(() => {
    requests = [];
    respond = ok;
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe('sending', () => {
    test('startClip and endClip send one clip, with the session header, to the clips route', async () => {
        const c3d = await startSession();
        const id = c3d.clips.startClip({ title: 'Reach', tags: ['pick'], startPosition: [1, 2, 3], properties: { attempt: 1 } });
        jest.advanceTimersByTime(1500);
        c3d.clips.endClip(id, { endPosition: [4, 5, 6] });
        await c3d.sendData();

        const [request] = clipRequests();
        expect(request.url).toBe(`https://data.c3ddev.com/v0/capnp/clips/${scene.sceneId}?version=1`);
        expect(request.options.method).toBe('post');
        expect(request.options.headers).toEqual({ Authorization: 'APIKEY:DATA test-key', 'Content-Type': 'application/octet-stream' });
        expect(request.options.keepalive).toBeUndefined();

        const part = decodeClips(request.options.body);
        expect(part.header).toEqual({
            formatVersion: '1.0',
            sessionId: c3d.getSessionId(),
            userId: 'device-1',
            sessionStartMs: c3d.getSessionTimestamp() * 1000,
            part: 1,
            fromAndroidPlugin: false,
            hmdType: null,
            lobbyId: null,
            properties: [],
        });
        expect(part.clips).toEqual([{
            id,
            startMs: NOW,
            endMs: NOW + 1500,
            title: 'Reach',
            tags: ['pick'],
            start: [1, 2, 3],
            end: [4, 5, 6],
            properties: [{ key: 'attempt', value: 1 }],
        }]);
    });

    test('the default id is a UUID, and every clip gets its own', async () => {
        const c3d = await startSession();
        const first = c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 2, endTimeSeconds: NOW_SECONDS - 1 });
        const second = c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 2, endTimeSeconds: NOW_SECONDS - 1 });
        expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(second).not.toBe(first);
    });

    test('sendClip takes epoch seconds and sends milliseconds; leaving out title, tags and positions sends none', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ clipId: 'whole:1', startTimeSeconds: NOW_SECONDS - 3.25, endTimeSeconds: NOW_SECONDS - 1 });
        await c3d.sendData();
        expect(sentParts()[0].clips).toEqual([{
            id: 'whole:1', startMs: NOW - 3250, endMs: NOW - 1000, title: null, tags: [], start: null, end: null, properties: [],
        }]);
    });

    test('endClip replaces the title and tags and merges the properties', async () => {
        const c3d = await startSession();
        const id = c3d.clips.startClip({ title: 'Begun', tags: ['a'], properties: { kept: 'yes', changed: 1 } });
        jest.advanceTimersByTime(600);
        c3d.clips.endClip(id, { title: 'Ended', tags: ['b', 'c'], properties: { changed: 2, added: true } });
        await c3d.sendData();
        const [clip] = sentParts()[0].clips;
        expect(clip.title).toBe('Ended');
        expect(clip.tags).toEqual(['b', 'c']);
        expect(clip.properties).toEqual([{ key: 'kept', value: 'yes' }, { key: 'changed', value: 2 }, { key: 'added', value: true }]);
        expect(clip.end).toBeNull();
    });

    test('the lobby id goes in the header', async () => {
        const c3d = await startSession();
        c3d.setLobbyId('lobby-7');
        c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        await c3d.sendData();
        expect(sentParts()[0].header.lobbyId).toBe('lobby-7');
    });

    test('nothing is sent when there are no clips', async () => {
        const c3d = await startSession();
        await c3d.sendData();
        expect(clipRequests()).toHaveLength(0);
    });

    test('clips made before the session starts go with it', async () => {
        const C3D = load();
        const c3d = new C3D({ config: { APIKey: 'test-key', networkHost: 'data.c3ddev.com', allSceneData: [scene], automaticSendInterval: 0 } });
        c3d.setScene(scene.sceneName);
        c3d.deviceId = 'device-1';
        c3d.clips.sendClip({ clipId: 'early', startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        await expect(c3d.clips.sendData()).resolves.toMatch(/no session active/);
        jest.spyOn(c3d.fpsTracker, 'start').mockImplementation(() => {});
        await c3d.startSession(null);
        await c3d.sendData();
        expect(sentParts()[0].clips.map((clip) => clip.id)).toEqual(['early']);
    });

    test('a session with no user id or device id drops its clips with a clear warning', async () => {
        const c3d = await startSession();
        c3d.core.deviceId = '';
        c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        await c3d.clips.sendData();
        expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/dropped/), expect.objectContaining({ message: expect.stringMatching(/no user id or device id/) }));
        expect(clipRequests()).toHaveLength(0);
        expect(c3d.clips.batchedClips).toHaveLength(0);
    });

    test('null options are the same as none', async () => {
        const c3d = await startSession();
        const id = c3d.clips.startClip(null);
        jest.advanceTimersByTime(500);
        c3d.clips.endClip(id, null);
        await c3d.sendData();
        expect(sentParts()[0].clips.map((clip) => clip.id)).toEqual([id]);
    });

    test('a property named __proto__ is sent like any other', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS, properties: JSON.parse('{"__proto__": "kept", "other": 1}') });
        await c3d.sendData();
        expect(sentParts()[0].clips[0].properties).toEqual([{ key: '__proto__', value: 'kept' }, { key: 'other', value: 1 }]);
    });
});

describe('batches and parts', () => {
    test('parts are numbered from 1, one more for each part', async () => {
        const c3d = await startSession();
        for (let i = 0; i < 3; i++) {
            c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
            await c3d.sendData();
        }
        expect(sentParts().map((part) => part.header.part)).toEqual([1, 2, 3]);
    });

    test('clipsBatchSize finished clips send at once', async () => {
        const c3d = await startSession({ clipsBatchSize: 2 });
        c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        expect(clipRequests()).toHaveLength(0);
        c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        await jest.advanceTimersByTimeAsync(0);
        expect(clipRequests()).toHaveLength(1);
        expect(sentParts()[0].clips).toHaveLength(2);
    });

    test('a batch larger than 10,000 is split into parts of at most 10,000', async () => {
        const c3d = await startSession({ clipsBatchSize: 100000 });
        const clips = Array.from({ length: 10001 }, (_, i) => ({ id: `c${i}`, startMilliseconds: NOW - 1000, endMilliseconds: NOW, tags: [], properties: [] }));
        c3d.clips.batchedClips = clips;
        await c3d.clips.sendData();
        const parts = sentParts();
        expect(parts.map((part) => part.clips.length)).toEqual([10000, 1]);
        expect(parts.map((part) => part.header.part)).toEqual([1, 2]);
        expect(parts[1].clips[0].id).toBe('c10000');
    });

    test('endSession starts the next session at part 1 and lets ids be used again', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ clipId: 'same', startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        await c3d.endSession();
        jest.advanceTimersByTime(2000);
        await c3d.startSession(null);
        c3d.clips.sendClip({ clipId: 'same', startTimeSeconds: NOW_SECONDS, endTimeSeconds: NOW_SECONDS + 1 });
        await c3d.sendData();
        expect(sentParts().map((part) => [part.header.part, part.clips[0].id])).toEqual([[1, 'same'], [1, 'same']]);
        expect(sentParts()[0].header.sessionId).not.toBe(sentParts()[1].header.sessionId);
    });
});

function ClipError() {
    return expect.objectContaining({ name: 'ClipValidationError' });
}

describe('resends', () => {
    test.each([500, 503])('after a %i the same part is sent again, same bytes, same clip id', async (code) => {
        const c3d = await startSession();
        const id = c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        respond = status(code);
        await expect(c3d.clips.sendData()).rejects.toMatch(/will be sent again/);
        respond = ok;
        jest.advanceTimersByTime(RETRY_AFTER);
        await c3d.clips.sendData();
        const [first, second] = clipRequests();
        expect(Buffer.from(second.options.body)).toEqual(Buffer.from(first.options.body));
        expect(sentParts()[1].clips[0].id).toBe(id);
        expect(sentParts()[1].header.part).toBe(1);
        await c3d.clips.sendData();
        expect(clipRequests()).toHaveLength(2);
    });

    test('after a timeout the same part is sent again', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ clipId: 'slow', startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        respond = (url, options) => new Promise((resolve, reject) => {
            options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
        const sending = c3d.clips.sendData();
        const outcome = expect(sending).rejects.toThrow(/timed out after 30000 ms/);
        await jest.advanceTimersByTimeAsync(30000);
        await outcome;
        respond = ok;
        jest.advanceTimersByTime(RETRY_AFTER);
        await c3d.clips.sendData();
        const [first, second] = clipRequests();
        expect(Buffer.from(second.options.body)).toEqual(Buffer.from(first.options.body));
    });

    test('after a lost connection the same part is sent again', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        respond = () => Promise.reject(new TypeError('Failed to fetch'));
        await expect(c3d.clips.sendData()).rejects.toThrow('Failed to fetch');
        respond = ok;
        jest.advanceTimersByTime(RETRY_AFTER);
        await c3d.clips.sendData();
        expect(clipRequests()).toHaveLength(2);
    });

    test('new clips go in a new part while the waiting one is sent again', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ clipId: 'first', startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        respond = status(503);
        await expect(c3d.clips.sendData()).rejects.toBeDefined();
        respond = ok;
        jest.advanceTimersByTime(RETRY_AFTER);
        c3d.clips.sendClip({ clipId: 'second', startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        await c3d.clips.sendData();
        expect(sentParts().map((part) => [part.header.part, part.clips[0].id])).toEqual([[1, 'first'], [1, 'first'], [2, 'second']]);
    });

    test('a part is dropped after 5 failed attempts', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        respond = status(500);
        for (let i = 0; i < 4; i++) {
            await expect(c3d.clips.sendData()).rejects.toBeDefined();
            jest.advanceTimersByTime(RETRY_AFTER);
        }
        await c3d.clips.sendData();
        jest.advanceTimersByTime(RETRY_AFTER);
        await c3d.clips.sendData();
        expect(clipRequests()).toHaveLength(5);
        expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/dropped after 5 attempts/), expect.anything());
    });

    test.each([408, 429, 502, 504])('a %i from the gateway or a proxy in front of it is sent again', async (code) => {
        const c3d = await startSession();
        c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        respond = status(code);
        await expect(c3d.clips.sendData()).rejects.toMatch(/will be sent again/);
        respond = ok;
        jest.advanceTimersByTime(RETRY_AFTER);
        await c3d.clips.sendData();
        expect(clipRequests()).toHaveLength(2);
    });

    test.each([400, 401, 404, 413])('a %i is not sent again, says why, and does not hold up the session', async (code) => {
        const c3d = await startSession();
        c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        respond = (url) => (url.includes('/capnp/clips/') ? status(code, 'clips[0].id: must not be empty')() : ok());
        await c3d.endSession();
        expect(c3d.isSessionActive()).toBe(false);
        expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`refused with ${code}: clips\\[0\\]\\.id: must not be empty`)));
        expect(clipRequests()).toHaveLength(1);
    });

    test('a part is not sent again sooner than 5 seconds after it failed, however often sendData runs', async () => {
        const c3d = await startSession({ clipsBatchSize: 1 });
        respond = status(503);
        for (let i = 0; i < 6; i++) {
            c3d.clips.sendClip({ clipId: `burst${i}`, startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
            await jest.advanceTimersByTimeAsync(100);
        }
        expect(clipRequests()).toHaveLength(6);
        expect(console.warn).not.toHaveBeenCalledWith(expect.stringMatching(/dropped after/), expect.anything());
        respond = ok;
        jest.advanceTimersByTime(RETRY_AFTER);
        await c3d.clips.sendData();
        expect(new Set(sentParts().slice(6).map((part) => part.clips[0].id)).size).toBe(6);
    });

    test('while a part waits to be sent again, sendData reports it not stored and sends nothing', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        respond = status(503);
        await expect(c3d.clips.sendData()).rejects.toBeDefined();
        respond = ok;
        jest.advanceTimersByTime(RETRY_AFTER - 1);
        await expect(c3d.clips.sendData()).rejects.toMatch(/1 part\(s\) not stored yet/);
        expect(clipRequests()).toHaveLength(1);
    });

    test('endSession inside a part\'s retry delay sends the part at once, with keepalive', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ clipId: 'late', startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        respond = status(503);
        await expect(c3d.clips.sendData()).rejects.toBeDefined();
        respond = ok;
        jest.advanceTimersByTime(1000);
        await c3d.endSession();
        expect(c3d.isSessionActive()).toBe(false);
        const [first, second] = clipRequests();
        expect(second.options.keepalive).toBe(true);
        expect(Buffer.from(second.options.body)).toEqual(Buffer.from(first.options.body));
        expect(c3d.clips.inFlight.size).toBe(0);
    });


    test('a send that never settles times out even where AbortController is missing', async () => {
        const c3d = await startSession();
        const original = global.AbortController;
        global.AbortController = undefined;
        try {
            c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
            respond = () => new Promise(() => {});
            const sending = c3d.clips.sendData();
            const outcome = expect(sending).rejects.toThrow(/timed out after 30000 ms/);
            await jest.advanceTimersByTimeAsync(30000);
            await outcome;
            expect(c3d.clips.inFlight.size).toBe(0);
        } finally {
            global.AbortController = original;
        }
    });

    test('while the browser is offline nothing is sent and no attempt is used up', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ clipId: 'offline', startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        jest.spyOn(c3d.clips.network, 'isOnline').mockReturnValue(false);
        for (let i = 0; i < 10; i++) {
            await expect(c3d.clips.sendData()).rejects.toMatch(/not sent/);
        }
        c3d.clips.network.isOnline.mockReturnValue(true);
        await c3d.clips.sendData();
        expect(sentParts().map((part) => part.clips[0].id)).toEqual(['offline']);
    });

    test('a part waiting to be sent again goes to the scene it was made in', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ clipId: 'inA', startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        respond = status(503);
        await expect(c3d.clips.sendData()).rejects.toBeDefined();
        c3d.setScene(otherScene.sceneName);
        respond = ok;
        jest.advanceTimersByTime(RETRY_AFTER);
        await c3d.clips.sendData();
        expect(clipRequests().map(({ url }) => url)).toEqual([
            `https://data.c3ddev.com/v0/capnp/clips/${scene.sceneId}?version=1`,
            `https://data.c3ddev.com/v0/capnp/clips/${scene.sceneId}?version=1`,
        ]);
    });

    test('sendData waits for a part already on its way, and reports it if it is not stored', async () => {
        const c3d = await startSession();
        let answer;
        respond = (url) => (url.includes('/capnp/clips/') ? new Promise((resolve) => { answer = resolve; }) : ok());
        c3d.clips.sendClip({ clipId: 'flying', startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        const automatic = c3d.clips.sendData().catch(() => {});
        const ending = c3d.endSession();
        let ended = false;
        ending.then(() => { ended = true; }, () => { ended = true; });
        await jest.advanceTimersByTimeAsync(0);
        expect(ended).toBe(false);
        answer({ status: 503, text: () => Promise.resolve('') });
        await expect(ending).rejects.toMatch(/will be sent again/);
        await automatic;
        expect(c3d.isSessionActive()).toBe(false);
        respond = ok;
        jest.advanceTimersByTime(RETRY_AFTER);
        await c3d.clips.sendData();
        expect(sentParts().map((part) => part.clips[0].id)).toEqual(['flying', 'flying']);
    });

    test('a part of an ended session is sent again with the next one, under its own session id', async () => {
        const c3d = await startSession();
        const endedSessionId = c3d.getSessionId();
        let answer;
        respond = (url) => (url.includes('/capnp/clips/') ? new Promise((resolve) => { answer = resolve; }) : ok());
        c3d.clips.sendClip({ clipId: 'old', startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        const ending = c3d.endSession();
        await jest.advanceTimersByTimeAsync(0);
        answer({ status: 503, text: () => Promise.resolve('') });
        await expect(ending).rejects.toMatch(/will be sent again/);
        respond = ok;
        jest.advanceTimersByTime(RETRY_AFTER);
        await c3d.startSession(null);
        c3d.clips.sendClip({ clipId: 'new', startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        await c3d.sendData();
        const parts = sentParts();
        expect(parts.map((part) => part.clips[0].id)).toEqual(['old', 'old', 'new']);
        expect(parts.map((part) => part.header.sessionId)).toEqual([endedSessionId, endedSessionId, c3d.getSessionId()]);
        expect(c3d.getSessionId()).not.toBe(endedSessionId);
    });
});

describe('the end of a session', () => {
    test('endSession ends open clips and sends them with the session-end event', async () => {
        const c3d = await startSession();
        const id = c3d.clips.startClip({ title: 'Still open', startPosition: [0, 1, 0] });
        jest.advanceTimersByTime(2000);
        await c3d.endSession();
        expect(requests.some(({ url }) => url.includes('/v0/events/'))).toBe(true);
        expect(sentParts()[0].clips).toEqual([{
            id, startMs: NOW, endMs: NOW + 2000, title: 'Still open', tags: [], start: [0, 1, 0], end: null, properties: [],
        }]);
    });

    test('an open clip less than 500 ms old at the end is left out, with a warning', async () => {
        const c3d = await startSession();
        const id = c3d.clips.startClip();
        jest.advanceTimersByTime(499);
        await c3d.endSession();
        expect(clipRequests()).toHaveLength(0);
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(`clip ${id} was left out`));
    });

    test('a failed clips part ends the session and stays queued until it is stored', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ clipId: 'last', startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS });
        respond = (url) => (url.includes('/capnp/clips/') ? status(503)() : ok());
        await expect(c3d.endSession()).rejects.toBeDefined();
        expect(c3d.isSessionActive()).toBe(false);
        respond = ok;
        jest.advanceTimersByTime(RETRY_AFTER);
        await expect(c3d.clips.sendData()).resolves.toBe(200);
        await expect(c3d.clips.sendData()).resolves.toMatch(/no session active/);
        expect(sentParts().map((part) => part.clips[0].id)).toEqual(['last', 'last']);
    });
});

describe('the platform\'s limits are checked before sending', () => {
    let c3d;
    beforeEach(async () => { c3d = await startSession(); });
    const send = (options) => () => c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS, ...options });
    const rejects = (options, message) => expect(send(options)).toThrow(expect.objectContaining({ name: 'ClipValidationError', message: expect.stringMatching(message) }));

    test('the error is a ClipValidationError', () => {
        let caught;
        try { send({ title: '' })(); } catch (err) { caught = err; }
        expect(caught).toBeInstanceOf(Error);
        expect(caught.name).toBe('ClipValidationError');
        expect(caught.constructor.name).toBe('ClipValidationError');
    });

    test('the end at least 500 ms after the start', () => {
        rejects({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS - 0.6 }, /less than 0\.5 seconds after/);
        expect(send({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS - 0.5 })).not.toThrow();
    });

    test('a length a hair under 0.5 seconds from binary rounding is sent as 500 ms', async () => {
        const start = NOW_SECONDS - 10.3;
        c3d.clips.sendClip({ clipId: 'edge', startTimeSeconds: start, endTimeSeconds: start + 0.5 - 1e-7 });
        rejects({ startTimeSeconds: start, endTimeSeconds: start + 0.5 - 2e-6 }, /less than 0\.5 seconds after/);
        await c3d.sendData();
        const [clip] = sentParts()[0].clips;
        expect(clip.endMs - clip.startMs).toBe(500);
    });

    test('endClip less than 500 ms after startClip is refused, and the clip stays open', async () => {
        const id = c3d.clips.startClip();
        jest.advanceTimersByTime(499);
        expect(() => c3d.clips.endClip(id)).toThrow(/at least 500 ms/);
        jest.advanceTimersByTime(1);
        c3d.clips.endClip(id);
        await c3d.sendData();
        expect(sentParts()[0].clips[0].endMs - sentParts()[0].clips[0].startMs).toBe(500);
    });

    test('endClip of an unknown or ended clip is refused', () => {
        expect(() => c3d.clips.endClip('nope')).toThrow(/names no clip that was started and not ended/);
        const id = c3d.clips.startClip();
        jest.advanceTimersByTime(500);
        c3d.clips.endClip(id);
        expect(() => c3d.clips.endClip(id)).toThrow(/names no clip/);
    });

    test('times in epoch seconds, not milliseconds, and never before 2017-07-14', () => {
        rejects({ startTimeSeconds: NOW, endTimeSeconds: NOW + 1000 }, /more than 24 hours from now/);
        rejects({ startTimeSeconds: 1700000.001, endTimeSeconds: 1700001 }, /before 2017-07-14/);
        rejects({ startTimeSeconds: NaN }, /not a number of epoch seconds/);
        rejects({ endTimeSeconds: '1' }, /not a number of epoch seconds/);
    });

    test('a title of at most 120 characters, never empty or blank', () => {
        expect(send({ title: 'x'.repeat(120) })).not.toThrow();
        expect(send({ title: '😀'.repeat(120) })).not.toThrow();
        rejects({ title: 'x'.repeat(121) }, /a 121-character value is longer than 120 characters/);
        rejects({ title: '' }, /title: must not be empty/);
        rejects({ title: ' \u00a0\u200b\ufeff\t' }, /title: must not be blank/);
        rejects({ title: 7 }, /title: 7 is not text/);
    });

    test('at most 20 tags of 1 to 40 characters, never blank or edged with whitespace', () => {
        expect(send({ tags: Array.from({ length: 20 }, (_, i) => `t${i}`) })).not.toThrow();
        expect(send({ tags: ['x'.repeat(40)] })).not.toThrow();
        rejects({ tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }, /tags: 21 entries, more than 20/);
        rejects({ tags: ['ok', 'x'.repeat(41)] }, /tags\[1\]: a 41-character value is longer than 40 characters/);
        rejects({ tags: [''] }, /tags\[0\]: must not be empty/);
        rejects({ tags: ['a', '  '] }, /tags\[1\]: must not be blank/);
        rejects({ tags: [' pick'] }, /tags\[0\]: must not start or end with whitespace/);
        rejects({ tags: ['pick\u00a0'] }, /tags\[0\]: must not start or end with whitespace/);
        rejects({ tags: 'pick' }, /tags: is not a list/);
    });

    test('at most 50 properties, keys up to 128 bytes, text up to 256 bytes, finite numbers', () => {
        const fifty = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`p${i}`, i]));
        expect(send({ properties: fifty })).not.toThrow();
        rejects({ properties: { ...fifty, p50: 1 } }, /properties: 51 entries, more than 50/);
        expect(send({ properties: { ['k'.repeat(128)]: 1 } })).not.toThrow();
        rejects({ properties: { ['é'.repeat(65)]: 1 } }, /a 130-byte name is longer than 128 bytes/);
        expect(send({ properties: { s: 'v'.repeat(256), empty: '' } })).not.toThrow();
        rejects({ properties: { s: 'é'.repeat(129) } }, /a 258-byte value is longer than 256 bytes/);
        rejects({ properties: { n: Infinity } }, /must be a finite 32-bit number/);
        rejects({ properties: { n: 1e39 } }, /must be a finite 32-bit number/);
        rejects({ properties: { o: null } }, /is not text, a number, or true or false/);
        rejects({ properties: { '': 1 } }, /properties key: must not be empty/);
        rejects({ properties: ['a'] }, /properties: is not an object/);
    });

    test('positions are three finite numbers', () => {
        rejects({ startPosition: [1, 2] }, /startPosition: is not \[x, y, z\]/);
        rejects({ endPosition: [1, NaN, 3] }, /endPosition\[1\]: NaN must be a finite 32-bit number/);
        rejects({ startPosition: new Array(3) }, /startPosition\[0\]: undefined must be a finite 32-bit number/);
    });

    test('a list with holes is checked at every index', () => {
        rejects({ tags: new Array(1) }, /tags\[0\]: undefined is not text/);
    });

    test('ids: 1 to 64 of A-Z a-z 0-9 . _ : -, never reused in the session', () => {
        expect(send({ clipId: `${'a'.repeat(60)}.:_-` })).not.toThrow();
        rejects({ clipId: 'x'.repeat(65) }, /a 65-character value is longer than 64 characters/);
        rejects({ clipId: '' }, /clipId: must not be empty/);
        rejects({ clipId: 'clip 7' }, /'clip 7' has a character outside/);
        send({ clipId: 'once' })();
        rejects({ clipId: 'once' }, /names a clip of this session already/);
        expect(() => c3d.clips.startClip({ clipId: 'once' })).toThrow(/names a clip of this session already/);
    });

    test('text that is not valid UTF-8 is refused', () => {
        rejects({ title: 'bad \ud800 surrogate' }, /not valid UTF-8/);
    });

    test('a refused clip uses up no id', () => {
        rejects({ clipId: 'retry-me', title: '' }, /title/);
        expect(send({ clipId: 'retry-me' })).not.toThrow();
    });

    test('at most 10,000 clips per session', () => {
        c3d.clips.usedIds = new Set(Array.from({ length: 10000 }, (_, i) => `u${i}`));
        rejects({}, /this session has 10000 clips/);
    });
});

describe('the conformance fixtures the gateway refuses cannot be built', () => {
    const FIXTURES = path.join(__dirname, '..', 'capnp', 'conformance', 'clips');
    const invalid = fs.readdirSync(FIXTURES)
        .filter((name) => name.startsWith('invalid-') && name.endsWith('.bin'))
        .map((name) => name.slice(0, -'.bin'.length))
        // Not a readable payload at all; and a property with no value set, which the API cannot express.
        .filter((name) => !['invalid-malformed', 'invalid-property-without-value'].includes(name));

    test.each(invalid)('%s', async (name) => {
        const c3d = await startSession();
        const [clip] = decodeClips(new Uint8Array(fs.readFileSync(path.join(FIXTURES, `${name}.bin`)))).clips;
        expect(() => c3d.clips.sendClip({
            clipId: clip.id,
            startTimeSeconds: clip.startMs / 1000,
            endTimeSeconds: clip.endMs / 1000,
            ...(clip.title !== null && { title: clip.title }),
            tags: clip.tags,
            ...(clip.start && { startPosition: clip.start }),
            ...(clip.end && { endPosition: clip.end }),
            properties: Object.fromEntries(clip.properties.map(({ key, value }) => [key, value])),
        })).toThrow(expect.objectContaining({ name: 'ClipValidationError' }));
    });

    test('an empty text property is sent set, not unset', async () => {
        const c3d = await startSession();
        c3d.clips.sendClip({ startTimeSeconds: NOW_SECONDS - 1, endTimeSeconds: NOW_SECONDS, properties: { dynamicId: '' } });
        await c3d.sendData();
        const body = clipRequests()[0].options.body;
        const $ = require('capnp-es');
        const { ClipsPayload } = require('../capnp/generated/session_payload');
        const property = new $.Message(body, true, false).getRoot(ClipsPayload).clips.get(0).properties.get(0);
        expect($.utils.isNull($.utils.getPointer(1, property))).toBe(false);
    });
});
