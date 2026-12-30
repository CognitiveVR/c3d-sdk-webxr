/**
 * @jest-environment jsdom
 *
 * The device id is computed once per origin and reused, so a headset keeps one id across its
 * 2D browser window and immersive pages, whose screen sizes give different fingerprints.
 */
const STORAGE_KEY = 'c3d.deviceid';
const FLAT_SCREEN = '1280x800';
const IMMERSIVE_SCREEN = '1619x1064';

let mockScreen;
let mockLoad;

jest.mock('@fingerprintjs/fingerprintjs', () => ({
    __esModule: true,
    default: { load: (...args) => mockLoad(...args) },
}));

// Each call is a fresh page load: new module state, the same localStorage.
async function openPage(screenSize) {
    mockScreen = screenSize;
    let C3D;
    jest.isolateModules(() => {
        C3D = require('../src/index').default;
    });
    const c3d = new C3D({ config: { APIKey: 'test-key', networkHost: 'data.c3ddev.com', allSceneData: [], automaticSendInterval: 0 } });
    await c3d.deviceIdPromise;
    return c3d;
}

function reported(c3d) {
    const properties = c3d.core.sessionProperties;
    return { id: properties['c3d.deviceid'], confidence: properties['c3d.deviceid.confidence'], coreId: c3d.core.deviceId };
}

beforeEach(() => {
    window.localStorage.clear();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockLoad = jest.fn(async () => ({
        get: async () => ({ visitorId: `fingerprint-of-${mockScreen}`, confidence: { score: 0.4 } }),
    }));
});

afterEach(() => {
    jest.restoreAllMocks();
});

test.each([
    [FLAT_SCREEN, IMMERSIVE_SCREEN],
    [IMMERSIVE_SCREEN, FLAT_SCREEN],
])('a page at %s and a later one at %s report the same id', async (first, second) => {
    const expected = { id: `fingerprint-of-${first}`, confidence: 0.4, coreId: `fingerprint-of-${first}` };

    expect(reported(await openPage(first))).toEqual(expected);
    expect(reported(await openPage(second))).toEqual(expected);
    expect(mockLoad).toHaveBeenCalledTimes(1);
});

test('the first id is the unchanged fingerprint, so an existing install keeps its id', async () => {
    const c3d = await openPage(FLAT_SCREEN);

    expect(reported(c3d).id).toBe(`fingerprint-of-${FLAT_SCREEN}`);
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY))).toEqual({ deviceId: `fingerprint-of-${FLAT_SCREEN}`, confidence: 0.4 });
});

test('two pages computing at once settle on the id stored first', async () => {
    const other = { deviceId: 'stored-by-another-page', confidence: 0.6 };
    mockLoad = jest.fn(async () => ({
        get: async () => {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(other));
            return { visitorId: 'late', confidence: { score: 0.4 } };
        },
    }));

    expect(reported(await openPage(FLAT_SCREEN))).toEqual({ id: other.deviceId, confidence: 0.6, coreId: other.deviceId });
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY))).toEqual(other);
});

test.each(['not json', 'null', '"text"', '{}', '{"deviceId":"","confidence":0.4}', '{"deviceId":"x"}', '{"deviceId":5,"confidence":0.4}'])(
    'an unusable stored value %s is replaced by the fingerprint', async (value) => {
        window.localStorage.setItem(STORAGE_KEY, value);

        expect(reported(await openPage(FLAT_SCREEN)).id).toBe(`fingerprint-of-${FLAT_SCREEN}`);
        expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)).deviceId).toBe(`fingerprint-of-${FLAT_SCREEN}`);
    });

test('blocked storage still reports the fingerprint', async () => {
    jest.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('SecurityError'); });

    expect(reported(await openPage(FLAT_SCREEN))).toEqual({
        id: `fingerprint-of-${FLAT_SCREEN}`, confidence: 0.4, coreId: `fingerprint-of-${FLAT_SCREEN}`,
    });
});

test('a failed fingerprint stores nothing', async () => {
    mockLoad = jest.fn(async () => { throw new Error('no fingerprint'); });

    expect(reported(await openPage(FLAT_SCREEN)).id).toBeUndefined();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
});

test('a stored id still replaces a device name set right after construction', async () => {
    await openPage(FLAT_SCREEN);
    let C3D;
    jest.isolateModules(() => {
        C3D = require('../src/index').default;
    });

    const c3d = new C3D({ config: { APIKey: 'test-key', networkHost: 'data.c3ddev.com', allSceneData: [], automaticSendInterval: 0 } });
    c3d.setDeviceName('Lab headset');
    await c3d.deviceIdPromise;

    expect(c3d.core.deviceId).toBe(`fingerprint-of-${FLAT_SCREEN}`);
});
