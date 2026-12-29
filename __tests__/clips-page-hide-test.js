/**
 * @jest-environment jsdom
 *
 * Clips when the page goes away: pagehide ends open clips and sends them, and a hidden page sends
 * the finished ones, both with keepalive so the request outlives the page.
 */
// jsdom leaves out TextEncoder, which every browser has.
const { TextEncoder, TextDecoder } = require('util');
Object.assign(global, { TextEncoder, TextDecoder });
const { decodeClips } = require('../capnp/decode-clips');

const scene = { sceneName: 'BasicScene', sceneId: '93f486e4-0e22-4650-946a-e64ce527f915', versionNumber: '1' };
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);

let requests;
let respond;
let current;

async function startSession(config = {}) {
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
    const c3d = new C3D({ config: { APIKey: 'test-key', networkHost: 'data.c3ddev.com', allSceneData: [scene], automaticSendInterval: 0, ...config } });
    c3d.setScene(scene.sceneName);
    c3d.deviceId = 'device-1';
    c3d.deviceIdPromise = null;
    jest.spyOn(c3d.fpsTracker, 'start').mockImplementation(() => {});
    await c3d.startSession(null);
    current = c3d;
    return c3d;
}

const clipRequests = () => requests.filter(({ url }) => url.includes('/capnp/clips/'));

function setVisibility(state) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
    requests = [];
    respond = () => Promise.resolve({ status: 200, text: () => Promise.resolve('') });
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
    // Listeners from earlier tests stay on the shared window; a session left open would answer them.
    current.core.isSessionActive = false;
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    setVisibility('visible');
});

test('pagehide ends open clips and sends them with keepalive', async () => {
    const c3d = await startSession();
    const id = c3d.clips.startClip({ title: 'Open at unload' });
    jest.advanceTimersByTime(3000);
    window.dispatchEvent(new Event('pagehide'));
    await jest.advanceTimersByTimeAsync(0);

    const [request] = clipRequests();
    expect(request.options.keepalive).toBe(true);
    expect(decodeClips(request.options.body).clips).toEqual([
        expect.objectContaining({ id, title: 'Open at unload', startMs: NOW, endMs: NOW + 3000 }),
    ]);
});

test('a hidden page sends finished clips with keepalive and leaves open ones open', async () => {
    const c3d = await startSession();
    const open = c3d.clips.startClip();
    c3d.clips.sendClip({ clipId: 'done', startTimeSeconds: NOW / 1000 - 2, endTimeSeconds: NOW / 1000 - 1 });
    setVisibility('hidden');
    await jest.advanceTimersByTimeAsync(0);

    const [request] = clipRequests();
    expect(request.options.keepalive).toBe(true);
    expect(decodeClips(request.options.body).clips.map((clip) => clip.id)).toEqual(['done']);
    jest.advanceTimersByTime(1000);
    expect(() => c3d.clips.endClip(open)).not.toThrow();
});

test('nothing is sent on pagehide when no session is active', async () => {
    const c3d = await startSession();
    await c3d.endSession();
    requests = [];
    window.dispatchEvent(new Event('pagehide'));
    await jest.advanceTimersByTimeAsync(0);
    expect(clipRequests()).toHaveLength(0);
});

test('keepalive bodies together stay under the browser\'s limit; a part over it goes without keepalive', async () => {
    const c3d = await startSession({ clipsBatchSize: 3 });
    const properties = Array.from({ length: 50 }, (_, i) => ({ key: `key${i}`, value: 'v'.repeat(256) }));
    c3d.clips.batchedClips = Array.from({ length: 6 }, (_, i) => ({ id: `big${i}`, startMilliseconds: NOW - 1000, endMilliseconds: NOW, tags: [], properties }));
    window.dispatchEvent(new Event('pagehide'));
    await jest.advanceTimersByTimeAsync(0);

    const sizes = clipRequests().map(({ options }) => options.body.length);
    expect(sizes).toHaveLength(2);
    expect(sizes[0] + sizes[1]).toBeGreaterThan(60000);
    expect(sizes[1]).toBeLessThanOrEqual(60000);
    expect(clipRequests().map(({ options }) => options.keepalive === true)).toEqual([true, false]);
});

test('keepalive bytes are given back when a send settles', async () => {
    const c3d = await startSession();
    const properties = Array.from({ length: 50 }, (_, i) => ({ key: `key${i}`, value: 'v'.repeat(256) }));
    const big = (id) => ({ id, startMilliseconds: NOW - 1000, endMilliseconds: NOW, tags: [], properties });
    for (let round = 0; round < 3; round++) {
        c3d.clips.batchedClips = [big(`a${round}`), big(`b${round}`), big(`c${round}`)];
        setVisibility('hidden');
        await jest.advanceTimersByTimeAsync(0);
        setVisibility('visible');
    }
    expect(clipRequests().map(({ options }) => options.keepalive === true)).toEqual([true, true, true]);
});

test('a part endSession could not store is sent at once by pagehide', async () => {
    const c3d = await startSession();
    c3d.clips.sendClip({ clipId: 'late', startTimeSeconds: NOW / 1000 - 2, endTimeSeconds: NOW / 1000 - 1 });
    respond = () => Promise.resolve({ status: 503, text: () => Promise.resolve('') });
    await expect(c3d.endSession()).rejects.toBeDefined();
    respond = () => Promise.resolve({ status: 200, text: () => Promise.resolve('') });
    jest.advanceTimersByTime(1000);
    window.dispatchEvent(new Event('pagehide'));
    await jest.advanceTimersByTimeAsync(0);
    const [first, second, third] = clipRequests();
    expect(third).toBeUndefined();
    expect(second.options.keepalive).toBe(true);
    expect(Buffer.from(second.options.body)).toEqual(Buffer.from(first.options.body));
});

test('pagehide sends a part that is waiting out its retry delay, with keepalive', async () => {
    const c3d = await startSession();
    c3d.clips.sendClip({ clipId: 'unlucky', startTimeSeconds: NOW / 1000 - 2, endTimeSeconds: NOW / 1000 - 1 });
    respond = () => Promise.resolve({ status: 503, text: () => Promise.resolve('') });
    await expect(c3d.clips.sendData()).rejects.toBeDefined();
    respond = () => Promise.resolve({ status: 200, text: () => Promise.resolve('') });
    jest.advanceTimersByTime(1000);
    window.dispatchEvent(new Event('pagehide'));
    await jest.advanceTimersByTimeAsync(0);
    const [first, second] = clipRequests();
    expect(second.options.keepalive).toBe(true);
    expect(Buffer.from(second.options.body)).toEqual(Buffer.from(first.options.body));
});

test('endClip of a clip that pagehide already ended warns instead of throwing', async () => {
    const c3d = await startSession();
    const id = c3d.clips.startClip();
    jest.advanceTimersByTime(1000);
    window.dispatchEvent(new Event('pagehide'));
    await jest.advanceTimersByTimeAsync(0);
    expect(() => c3d.clips.endClip(id)).not.toThrow();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(`clip ${id} was already ended and sent`));
    expect(() => c3d.clips.endClip('never-started')).toThrow(expect.objectContaining({ name: 'ClipValidationError' }));
});

test('endClip of a clip that pagehide left out as too short says so', async () => {
    const c3d = await startSession();
    const id = c3d.clips.startClip();
    jest.advanceTimersByTime(100);
    window.dispatchEvent(new Event('pagehide'));
    await jest.advanceTimersByTimeAsync(0);
    expect(() => c3d.clips.endClip(id)).not.toThrow();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(`clip ${id} was left out when the page was hidden`));
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining('already ended and sent'));
    expect(clipRequests()).toHaveLength(0);
});
