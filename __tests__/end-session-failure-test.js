/**
 * @jest-environment jsdom
 *
 * endSession() when the final send fails: it rejects with the reason, and the SDK is ready to
 * start another session.
 */
const scene = { sceneName: 'BasicScene', sceneId: '93f486e4-0e22-4650-946a-e64ce527f915', versionNumber: '1' };

let requests;
let respond;

const status = (code) => () => Promise.resolve({ status: code, text: () => Promise.resolve('') });
const bodies = (stream) => requests.filter(({ url }) => url.includes(`/v0/${stream}/`)).map(({ options }) => JSON.parse(options.body));

function construct() {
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
    const c3d = new C3D({ config: { APIKey: 'test-key', networkHost: 'data.c3ddev.com', allSceneData: [scene], automaticSendInterval: 1 } });
    c3d.setScene(scene.sceneName);
    c3d.deviceIdPromise = null;
    c3d.deviceId = 'device-1';
    jest.spyOn(c3d.fpsTracker, 'start').mockImplementation(() => {});
    return c3d;
}

async function startSession() {
    const c3d = construct();
    await c3d.startSession(null);
    return c3d;
}

beforeEach(() => {
    requests = [];
    respond = status(200);
    jest.useFakeTimers();
    for (const method of ['log', 'warn', 'error']) {
        jest.spyOn(console, method).mockImplementation(() => {});
    }
});

afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
});

test.each([
    ['a refused key', status(401), 401],
    ['a server error', status(500), 500],
    ['an unreachable host', () => Promise.reject(new TypeError('Failed to fetch')), expect.any(TypeError)],
])('after %s, endSession rejects with the reason and a new session starts and ends', async (_name, failure, reason) => {
    const c3d = await startSession();
    const firstSessionId = c3d.getSessionId();
    c3d.setSessionProperty('attempt', 1);
    c3d.gaze.recordGaze([0, 0, 0], [0, 0, 0, 1]);
    c3d.sensor.recordSensor('pulse', 60);
    respond = failure;

    await expect(c3d.endSession()).rejects.toEqual(reason);

    expect(c3d.isSessionActive()).toBe(false);
    expect(c3d.core.sessionProperties).toEqual({});
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('not all held data was sent'), reason);

    respond = status(200);
    requests = [];
    jest.advanceTimersByTime(2000);
    expect(requests).toHaveLength(0);
    await expect(c3d.startSession(null)).resolves.toBe(true);
    c3d.setSessionProperty('attempt', 2);
    await expect(c3d.endSession()).resolves.toBe(200);

    const [events] = bodies('events');
    expect(events.sessionid).not.toBe(firstSessionId);
    expect(events.part).toBe(1);
    expect(events.data.map(({ name }) => name)).toEqual(['Session Start', 'c3d.sessionEnd']);
    expect(bodies('gaze')[0].properties).toEqual({ attempt: 2 });
    expect(bodies('sensors')).toHaveLength(0);
});

test('while offline, endSession rejects and leaves no session active', async () => {
    const c3d = await startSession();
    jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await expect(c3d.endSession()).rejects.toMatch(/check internet connection/);
    expect(c3d.isSessionActive()).toBe(false);
});

test('with no scene selected, endSession rejects and leaves no session active', async () => {
    const c3d = await startSession();
    c3d.core.sceneData = { sceneName: '', sceneId: '', versionNumber: '' };
    await expect(c3d.endSession()).rejects.toBe('no scene selected');
    expect(c3d.isSessionActive()).toBe(false);
    expect(c3d.customEvent.batchedCustomEvents).toHaveLength(0);
});

test('a gaze response that arrives after a failed end does not mark properties sent in the next session', async () => {
    const c3d = await startSession();
    c3d.setSessionProperty('level', 'one');
    let answerGaze;
    respond = (url) => (url.includes('/v0/gaze/') ? new Promise((resolve) => { answerGaze = resolve; }) : status(500)());
    await expect(c3d.endSession()).rejects.toBe(500);

    respond = status(200);
    requests = [];
    await c3d.startSession(null);
    c3d.setSessionProperty('level', 'one');
    answerGaze({ status: 200 });
    await jest.advanceTimersByTimeAsync(0);
    await c3d.endSession();
    expect(bodies('gaze')[0].properties).toEqual({ level: 'one' });
});

test('reading the session id and timestamp after a failed end does not carry them into the next session', async () => {
    const c3d = await startSession();
    respond = status(500);
    await c3d.endSession().catch(() => {
        c3d.getSessionId();
        c3d.getSessionTimestamp();
    });

    respond = status(200);
    requests = [];
    jest.advanceTimersByTime(600000);
    await c3d.startSession(null);
    const startSeconds = Math.floor(Date.now() / 1000);
    expect(c3d.getSessionTimestamp()).toBe(startSeconds);
    await c3d.endSession();
    expect(bodies('events')[0].sessionid).toBe(`${startSeconds}_device-1`);
});

test('a clip sent while the final send is under way is reported as too late', async () => {
    const c3d = await startSession();
    const ending = c3d.endSession();
    c3d.clips.sendClip({ startTimeSeconds: Date.now() / 1000 - 1, endTimeSeconds: Date.now() / 1000 });
    await ending;
    expect(console.warn).toHaveBeenCalledWith('C3D: 1 clip(s) not sent before the session ended were dropped');
});

test('endSession called with no session active does not answer for the session started right after', async () => {
    const c3d = await startSession();
    await c3d.endSession();
    c3d.endSession().catch(() => {});
    c3d.startSession(null);
    expect(c3d.isSessionActive()).toBe(true);
    await expect(c3d.endSession()).resolves.toBe(200);
});

test('an id read while a later session is starting is the id it sends', async () => {
    const c3d = await startSession();
    await c3d.endSession();
    requests = [];
    jest.advanceTimersByTime(60000);
    c3d.deviceIdPromise = new Promise((resolve) => setTimeout(resolve, 1200));
    const starting = c3d.startSession(null);
    const timestamp = c3d.getSessionTimestamp();
    const id = c3d.getSessionId();
    await jest.advanceTimersByTimeAsync(1200);
    await starting;
    await c3d.endSession();
    expect(id).toBe(`${timestamp}_device-1`);
    expect(bodies('events')[0].sessionid).toBe(id);
});

test('an id read before the first session starts is the id it sends', async () => {
    const c3d = construct();
    const timestamp = c3d.getSessionTimestamp();
    const id = c3d.getSessionId();
    jest.advanceTimersByTime(5000);
    await c3d.startSession(null);
    await c3d.endSession();
    expect(id).toBe(`${timestamp}_device-1`);
    expect(bodies('events')[0].sessionid).toBe(id);
});
