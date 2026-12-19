/**
 * The manifest's `controllerType` is how Session Replay recognises a controller or a tracked
 * hand. These are the values SDK 2.8.0 sent, for every profile it recognised.
 */
import { resolveControllerProfile, resolveControllerMesh } from '../src/utils/ControllerInputTracker';

beforeAll(() => jest.spyOn(console, 'warn').mockImplementation(() => {}));
afterAll(() => console.warn.mockRestore());

const RELEASED_2_8_0 = [
    ['meta-quest-touch-plus', 'QuestPlusTouchLeft', 'QuestPlusTouchRight', 'quest_plus_touch_left', 'quest_plus_touch_right'],
    ['meta-quest-touch-pro', 'QuestProTouchLeft', 'QuestProTouchRight', 'quest_pro_touch_left', 'quest_pro_touch_right'],
    ['oculus-touch-v3', 'OculusQuestTouchLeft', 'OculusQuestTouchRight', 'oculus_quest_touch_left', 'oculus_quest_touch_right'],
    ['oculus-touch-v2', 'OculusQuestTouchLeft', 'OculusQuestTouchRight', 'oculus_quest_touch_left', 'oculus_quest_touch_right'],
    ['oculus-touch', 'OculusRiftTouchLeft', 'OculusRiftTouchRight', 'oculus_rift_controller_left', 'oculus_rift_controller_right'],
    ['htc-vive-focus-3', 'ViveFocusControllerLeft', 'ViveFocusControllerRight', 'vive_focus_controller_left', 'vive_focus_controller_right'],
    ['htc-vive', 'ViveController', 'ViveController', 'vive_controller', 'vive_controller'],
    ['valve-index', 'SteamIndexLeft', 'SteamIndexRight', 'steam_index_left', 'steam_index_right'],
    ['microsoft-mixed-reality', 'WindowsMixedRealityLeft', 'WindowsMixedRealityRight', 'windows_mixed_reality_controller_left', 'windows_mixed_reality_controller_right'],
    ['hp-mixed-reality', 'WindowsMixedRealityLeft', 'WindowsMixedRealityRight', 'windows_mixed_reality_controller_left', 'windows_mixed_reality_controller_right'],
    ['pico-neo3-controller', 'PicoNeo3ControllerLeft', 'PicoNeo3ControllerRight', 'pico_neo_3_eye_controller_left', 'pico_neo_3_eye_controller_right'],
    ['pico-4-controller', 'PicoNeo4ControllerLeft', 'PicoNeo4ControllerRight', 'pico_neo_4_eye_controller_left', 'pico_neo_4_eye_controller_right'],
];

test.each(RELEASED_2_8_0)('%s resolves to the 2.8.0 mesh and controllerType for each hand', (profile, meshLeft, meshRight, typeLeft, typeRight) => {
    expect(resolveControllerProfile([profile], 'left')).toEqual({ mesh: meshLeft, controllerType: typeLeft });
    expect(resolveControllerProfile([profile], 'right')).toEqual({ mesh: meshRight, controllerType: typeRight });
    expect(resolveControllerMesh([profile], 'left')).toBe(meshLeft);
});

test('an unrecognised controller gets the 2.8.0 unknown controllerType', () => {
    expect(resolveControllerProfile(['some-unknown'], 'left')).toEqual({ mesh: 'GenericController', controllerType: 'unknown_controller_left' });
    expect(resolveControllerProfile([], 'right')).toEqual({ mesh: 'GenericController', controllerType: 'unknown_controller_right' });
});

test('the configured fallback selects the controllerType as well as the mesh', () => {
    expect(resolveControllerProfile(['some-unknown'], 'right', 'valve-index')).toEqual({ mesh: 'SteamIndexRight', controllerType: 'steam_index_right' });
    expect(resolveControllerProfile(['some-unknown'], 'left', 'not-a-real-profile')).toEqual({ mesh: 'GenericController', controllerType: 'unknown_controller_left' });
});

test.each(['constructor', 'toString', 'hasOwnProperty'])('a fallback named %s is treated as unknown, not looked up on the prototype', (fallback) => {
    expect(resolveControllerProfile(['some-unknown'], 'left', fallback)).toEqual({ mesh: 'GenericController', controllerType: 'unknown_controller_left' });
});

test('an unrecognised controller warns once per resolution', () => {
    console.warn.mockClear();
    resolveControllerProfile(['some-unknown'], 'left');
    expect(console.warn).toHaveBeenCalledTimes(1);
});
