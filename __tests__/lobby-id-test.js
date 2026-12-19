/**
 * @jest-environment jsdom
 *
 * setLobbyId sends the id both as the top-level lobbyId field and as the session property
 * c3d.multiplayer.lobbyId, as the Unity SDK does.
 */
const scene = { sceneName: 'BasicScene', sceneId: '93f486e4-0e22-4650-946a-e64ce527f915', versionNumber: '1' };
const LOBBY_PROPERTY = 'c3d.multiplayer.lobbyId';

let c3d;
let gazePayloads;

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    let C3D;
    jest.isolateModules(() => {
        C3D = require('../src/index').default;
    });
    c3d = new C3D({ config: { APIKey: 'test-key', networkHost: 'data.c3ddev.com', allSceneData: [scene], automaticSendInterval: 0 } });
    c3d.setScene(scene.sceneName);
    c3d.deviceIdPromise = null;
    jest.spyOn(c3d.fpsTracker, 'start').mockImplementation(() => {});
    gazePayloads = [];
    const networkCall = jest.fn((route, payload) => {
        if (route === 'gaze') { gazePayloads.push(payload); }
        return Promise.resolve(200);
    });
    for (const stream of [c3d.customEvent, c3d.gaze, c3d.sensor, c3d.dynamicObject]) {
        stream.network.networkCall = networkCall;
    }
});

afterEach(() => {
    jest.restoreAllMocks();
});

async function firstGazeOfSession() {
    const before = gazePayloads.length;
    await c3d.startSession(null);
    c3d.gaze.recordGaze([0, 1.6, 0], [0, 0, 0, 1]);
    await c3d.gaze.sendData();
    return gazePayloads[before];
}

test('setLobbyId before startSession puts the property on the first gaze payload', async () => {
    c3d.setLobbyId('lobby-a');
    const payload = await firstGazeOfSession();
    expect(payload.part).toBe(1);
    expect(payload.lobbyId).toBe('lobby-a');
    expect(payload.properties[LOBBY_PROPERTY]).toBe('lobby-a');
});

test('setLobbyId during a session sends the property with the next gaze payload', async () => {
    await firstGazeOfSession();
    c3d.setLobbyId('lobby-b');
    c3d.gaze.recordGaze([0, 1.6, 0], [0, 0, 0, 1]);
    await c3d.gaze.sendData();
    const payload = gazePayloads[gazePayloads.length - 1];
    expect(payload.lobbyId).toBe('lobby-b');
    expect(payload.properties[LOBBY_PROPERTY]).toBe('lobby-b');
});

test('the next session\'s setLobbyId sets the property again after endSession', async () => {
    c3d.setLobbyId('lobby-first');
    await firstGazeOfSession();
    await c3d.endSession();

    c3d.setLobbyId('lobby-second');
    const payload = await firstGazeOfSession();
    expect(payload.part).toBe(1);
    expect(payload.lobbyId).toBe('lobby-second');
    expect(payload.properties[LOBBY_PROPERTY]).toBe('lobby-second');
});

test('a session that keeps the top-level lobbyId after endSession also keeps the property', async () => {
    c3d.setLobbyId('lobby-kept');
    await firstGazeOfSession();
    await c3d.endSession();

    const payload = await firstGazeOfSession();
    expect(payload.lobbyId).toBe('lobby-kept');
    expect(payload.properties[LOBBY_PROPERTY]).toBe('lobby-kept');
});

test('an empty lobby id sends neither the field nor the property', async () => {
    c3d.setLobbyId('lobby-dropped');
    c3d.setLobbyId('');
    const payload = await firstGazeOfSession();
    expect(payload.lobbyId).toBeUndefined();
    expect(payload.properties).not.toHaveProperty(LOBBY_PROPERTY);
});
