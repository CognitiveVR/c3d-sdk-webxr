import { execFileSync } from 'child_process';

const settings = {
    config: {
        APIKey: 'test-api-key',
        networkHost: 'data.cognitive3d.com',
        allSceneData: [{ sceneName: 'BasicScene', sceneId: '93f486e4-0e22-4650-946a-e64ce527f915', versionNumber: '1' }],
    },
};

const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

// Like a real XRSession, this has no `mode`.
function createXRSession(supportedSpaces = ['local-floor', 'local', 'bounded-floor']) {
    return {
        inputSources: [],
        requestReferenceSpace: jest.fn((type) =>
            supportedSpaces.includes(type)
                ? Promise.resolve({ kind: type, boundsGeometry: [] })
                : Promise.reject(new Error(`Unsupported reference space: ${type}`))),
        requestAnimationFrame: jest.fn(() => 1),
        cancelAnimationFrame: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
    };
}

// Methods live on the prototype, as they do on the browser's XRSystem.
function createXRSystem(session = createXRSession()) {
    class XRSystem {
        requestSession() { return Promise.resolve(session); }
        offerSession() { return Promise.resolve(session); }
    }
    return new XRSystem();
}

function installXR(xr) {
    Object.defineProperty(globalThis, 'navigator', { value: { xr }, configurable: true, writable: true });
}

function loadSDK() {
    let C3DAnalytics;
    jest.isolateModules(() => { C3DAnalytics = require('../lib/cjs/index.cjs.js'); });
    return C3DAnalytics;
}

function createC3D(C3DAnalytics) {
    const c3d = new C3DAnalytics(settings);
    c3d.setScene('BasicScene');
    c3d.sendData = jest.fn().mockResolvedValue(200);
    c3d.customEvent.send = jest.fn();
    return c3d;
}

let c3d;

beforeEach(() => { c3d = null; });

afterEach(async () => {
    if (c3d && c3d.isSessionActive()) await c3d.endSession();
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
});

test.each([
    ['requestSession', 'immersive-vr'],
    ['requestSession', 'immersive-ar'],
    ['requestSession', 'inline'],
    ['offerSession', 'immersive-vr'],
    ['offerSession', 'immersive-ar'],
])('Sends the mode passed to %s(%s)', async (method, mode) => {
    installXR(createXRSystem());
    c3d = createC3D(loadSDK());

    await c3d.startSession(await navigator.xr[method](mode, { optionalFeatures: ['local-floor'] }));

    expect(c3d.core.sessionProperties['c3d.session.xr.mode']).toBe(mode);
    expect(c3d.getXRSessionMode()).toBe(mode);
    expect(c3d.isARSession()).toBe(mode === 'immersive-ar');
    expect(c3d.isVRSession()).toBe(mode === 'immersive-vr');
});

test('Knows the mode of a session requested before C3D was constructed', async () => {
    installXR(createXRSystem());
    const C3DAnalytics = loadSDK();
    const session = await navigator.xr.requestSession('immersive-vr');

    c3d = createC3D(C3DAnalytics);
    await c3d.startSession(session);

    expect(c3d.core.sessionProperties['c3d.session.xr.mode']).toBe('immersive-vr');
});

test('Observes a navigator.xr that was replaced after the SDK loaded', async () => {
    installXR(undefined);
    const C3DAnalytics = loadSDK();
    installXR(createXRSystem());
    c3d = createC3D(C3DAnalytics);

    await c3d.startSession(await navigator.xr.requestSession('immersive-vr'));

    expect(c3d.core.sessionProperties['c3d.session.xr.mode']).toBe('immersive-vr');
});

test('Sends the mode even when no reference space is available', async () => {
    installXR(createXRSystem(createXRSession([])));
    c3d = createC3D(loadSDK());

    await c3d.startSession(await navigator.xr.requestSession('immersive-ar'));

    expect(c3d.core.sessionProperties['c3d.session.xr.mode']).toBe('immersive-ar');
    expect(c3d.core.sessionProperties['c3d.session.xr.reference_space']).toBeUndefined();
});

test('Leaves the mode out when the session was obtained without the SDK seeing it', async () => {
    installXR(createXRSystem());
    c3d = createC3D(loadSDK());

    await c3d.startSession(createXRSession());

    expect(c3d.core.sessionProperties).not.toHaveProperty(['c3d.session.xr.mode']);
    expect(c3d.getXRSessionMode()).toBeNull();
});

test('Capturing an immersive-ar mode does not change which reference space poses use', async () => {
    const session = createXRSession();
    installXR(createXRSystem(session));
    c3d = createC3D(loadSDK());

    await c3d.startSession(await navigator.xr.requestSession('immersive-ar'));

    expect(session.requestReferenceSpace.mock.calls.map(([type]) => type)).toEqual(['local-floor', 'bounded-floor']);
    expect(c3d.core.sessionProperties['c3d.session.xr.reference_space']).toBe('local-floor');
});

test('Passes arguments, receiver, result and errors through unchanged', async () => {
    const failure = new Error('denied');
    const session = createXRSession();
    const xr = createXRSystem();
    const original = jest.fn(() => Promise.resolve(session));
    Object.getPrototypeOf(xr).requestSession = original;
    Object.getPrototypeOf(xr).offerSession = () => Promise.reject(failure);
    installXR(xr);
    c3d = createC3D(loadSDK());
    const options = { optionalFeatures: ['hand-tracking'] };

    await expect(navigator.xr.requestSession('immersive-vr', options)).resolves.toBe(session);
    expect(original).toHaveBeenCalledWith('immersive-vr', options);
    expect(original.mock.contexts[0]).toBe(xr);
    await expect(navigator.xr.offerSession('immersive-vr')).rejects.toBe(failure);
});

test('Lets a rejection the app does not handle be reported as unhandled', () => {
    // Jest intercepts unhandled rejections in-process, so this runs in its own Node process.
    const script = `
        const failure = new Error('denied');
        const xr = { requestSession: () => Promise.reject(failure), offerSession: () => Promise.reject(failure) };
        Object.defineProperty(globalThis, 'navigator', { value: { xr }, configurable: true });
        let unhandled = 0;
        process.on('unhandledRejection', (reason) => { if (reason === failure) unhandled++; });
        require(${JSON.stringify(require.resolve('../lib/cjs/index.cjs.js'))});
        xr.requestSession('immersive-vr');
        xr.offerSession('immersive-vr');
        xr.requestSession('immersive-vr').catch(() => {});
        setTimeout(() => { process.stdout.write('unhandled=' + unhandled); process.exit(0); }, 50);
    `;

    expect(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' })).toContain('unhandled=2');
});

test('Passes through a result that is not a promise or not a session', async () => {
    installXR({ requestSession: () => undefined, offerSession: () => Promise.resolve(undefined) });
    loadSDK();

    expect(navigator.xr.requestSession('immersive-vr')).toBeUndefined();
    await expect(navigator.xr.offerSession('immersive-vr')).resolves.toBeUndefined();
});

test('Observes each method once however many C3D instances are created', () => {
    const xr = createXRSystem();
    installXR(xr);
    const C3DAnalytics = loadSDK();
    const { requestSession, offerSession } = xr;

    new C3DAnalytics(settings);
    new C3DAnalytics(settings);

    expect(xr.requestSession).toBe(requestSession);
    expect(xr.offerSession).toBe(offerSession);
    expect(Object.keys(xr)).toEqual([]);
});

test('Still constructs when navigator.xr cannot be patched or lacks offerSession', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const session = createXRSession();
    installXR(Object.freeze({ requestSession: () => Promise.resolve(session) }));
    c3d = createC3D(loadSDK());

    await c3d.startSession(await navigator.xr.requestSession('immersive-vr'));

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('navigator.xr.requestSession'), expect.anything());
    expect(c3d.core.sessionProperties).not.toHaveProperty(['c3d.session.xr.mode']);
    warn.mockRestore();
});
