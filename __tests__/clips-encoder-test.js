/**
 * The hand-written ClipsPayload encoder, read back with capnp-es and the decoder generated from the
 * vendored schema, and compared with the gateway's conformance fixtures.
 */
import fs from 'fs';
import path from 'path';
import { encodeClipsPayload, pack } from '../src/utils/capnp';
import { decodeClips } from '../capnp/decode-clips';

const FIXTURES = path.join(__dirname, '..', 'capnp', 'conformance', 'clips');
const fixture = (name) => new Uint8Array(fs.readFileSync(path.join(FIXTURES, `${name}.bin`)));

const header = {
    sessionId: '1700000000_device',
    userId: 'device',
    sessionStartMilliseconds: 1700000000000,
    part: 4,
    hmdType: 'quest3',
};
const minimalClip = { id: 'clip-1', startMilliseconds: 1700000001000, endMilliseconds: 1700000002000, tags: [], properties: [] };

// The inverse of decodeClips: what the encoder takes, from what the decoder read.
function toInput(decoded) {
    const h = decoded.header;
    return {
        header: {
            sessionId: h.sessionId,
            userId: h.userId,
            sessionStartMilliseconds: h.sessionStartMs,
            part: h.part,
            ...(h.hmdType !== null && { hmdType: h.hmdType }),
            ...(h.lobbyId !== null && { lobbyId: h.lobbyId }),
            properties: h.properties,
        },
        clips: decoded.clips.map((clip) => ({
            id: clip.id,
            startMilliseconds: clip.startMs,
            endMilliseconds: clip.endMs,
            ...(clip.title !== null && { title: clip.title }),
            tags: clip.tags,
            ...(clip.start && { startPosition: clip.start }),
            ...(clip.end && { endPosition: clip.end }),
            properties: clip.properties,
        })),
    };
}

test('valid-minimal: the encoder writes the fixture byte for byte', () => {
    expect(Buffer.from(encodeClipsPayload(header, [minimalClip]))).toEqual(Buffer.from(fixture('valid-minimal')));
});

test('valid-full: the encoder writes what the fixture holds, every field set', () => {
    const mine = encodeClipsPayload({
        ...header,
        lobbyId: '6f1c2a9e-3b7d-4c55-9a1e-0d2f4b8c7e61',
        properties: [
            { key: 'c3d.sessionname', value: 'My session' },
            { key: 'c3d.version', value: '1.6.2' },
            { key: 'score', value: 3.5 },
            { key: 'tutorial', value: true },
        ],
    }, [
        {
            id: '6f1c2a9e-3b7d-4c55-9a1e-0d2f4b8c7e61',
            startMilliseconds: 1700000001000,
            endMilliseconds: 1700000004500,
            title: 'Picked the wrong box',
            tags: ['needs review', 'pick'],
            startPosition: [1, 0, 2.5],
            endPosition: [3, 0, -1.25],
            properties: [
                { key: 'dynamicId', value: 'box-17' },
                { key: 'confidence', value: 0.75 },
                { key: 'operator override', value: false },
            ],
        },
        { ...minimalClip, id: 'robot-1:clip.2_b' },
    ]);
    const decoded = decodeClips(mine);
    expect(decoded).toEqual(decodeClips(fixture('valid-full')));
    expect(decoded.clips[0]).toEqual({
        id: '6f1c2a9e-3b7d-4c55-9a1e-0d2f4b8c7e61',
        startMs: 1700000001000,
        endMs: 1700000004500,
        title: 'Picked the wrong box',
        tags: ['needs review', 'pick'],
        start: [1, 0, 2.5],
        end: [3, 0, -1.25],
        properties: [
            { key: 'dynamicId', value: 'box-17' },
            { key: 'confidence', value: 0.75 },
            { key: 'operator override', value: false },
        ],
    });
    expect(decoded.clips[1]).toEqual({
        id: 'robot-1:clip.2_b', startMs: 1700000001000, endMs: 1700000002000, title: null, tags: [], start: null, end: null, properties: [],
    });
});

test.each(['valid-minimal', 'valid-full', 'valid-empty-part', 'valid-duplicate-id', 'valid-duplicate-key'])(
    '%s: what the fixture holds, encoded again, reads back the same',
    (name) => {
        const decoded = decodeClips(fixture(name));
        const input = toInput(decoded);
        expect(decodeClips(encodeClipsPayload(input.header, input.clips))).toEqual(decoded);
    }
);

test('unset optional fields stay unset on the wire, never ""', () => {
    const decoded = decodeClips(encodeClipsPayload({ ...header, hmdType: undefined }, [minimalClip]));
    expect(decoded.header.hmdType).toBeNull();
    expect(decoded.header.lobbyId).toBeNull();
    expect(decoded.clips[0].title).toBeNull();
    expect(decoded.clips[0].start).toBeNull();
    expect(decoded.clips[0].end).toBeNull();
    expect(decoded.header.formatVersion).toBe('1.0');
    expect(decoded.header.fromAndroidPlugin).toBe(false);
});

test('times past 2^32 milliseconds and multi-byte text survive', () => {
    const clip = {
        ...minimalClip,
        startMilliseconds: 4102444799123,
        endMilliseconds: 4102444800000,
        title: 'Grüße 👋 「テスト」',
        tags: ['é', '日本語のタグ'],
        properties: [{ key: 'ключ', value: 'значение' }, { key: 'n', value: -1.5 }, { key: 'yes', value: true }],
    };
    const decoded = decodeClips(encodeClipsPayload(header, [clip]));
    expect(decoded.clips[0].startMs).toBe(4102444799123);
    expect(decoded.clips[0].endMs).toBe(4102444800000);
    expect(decoded.clips[0].title).toBe('Grüße 👋 「テスト」');
    expect(decoded.clips[0].tags).toEqual(['é', '日本語のタグ']);
    expect(decoded.clips[0].properties).toEqual([
        { key: 'ключ', value: 'значение' }, { key: 'n', value: -1.5 }, { key: 'yes', value: true },
    ]);
});

test('10,000 clips with every field, in one part, read back whole', () => {
    const clips = Array.from({ length: 10000 }, (_, index) => ({
        id: `clip-${index}`,
        startMilliseconds: 1700000000000 + index,
        endMilliseconds: 1700000000500 + index,
        title: `Clip number ${index}`,
        tags: ['a', `tag-${index % 7}`],
        startPosition: [index, -index, 0.25],
        endPosition: [0, 0, 0],
        properties: [{ key: 'index', value: index }, { key: 'even', value: index % 2 === 0 }],
    }));
    const decoded = decodeClips(encodeClipsPayload(header, clips));
    expect(decoded.clips).toHaveLength(10000);
    expect(decoded.clips[9999]).toEqual({
        id: 'clip-9999',
        startMs: 1700000009999,
        endMs: 1700000010499,
        title: 'Clip number 9999',
        tags: ['a', 'tag-3'],
        start: [9999, -9999, 0.25],
        end: [0, 0, 0],
        properties: [{ key: 'index', value: 9999 }, { key: 'even', value: false }],
    });
});

describe('pack', () => {
    const words = (...bytes) => Uint8Array.from(bytes);

    test('a zero word, then a run of zero words, as a count', () => {
        expect(Array.from(pack(new Uint8Array(8 * 3)))).toEqual([0x00, 2]);
    });

    test('more than 256 zero words take several runs', () => {
        expect(Array.from(pack(new Uint8Array(8 * 300)))).toEqual([0x00, 255, 0x00, 43]);
    });

    test('a word with some zero bytes keeps only the others', () => {
        expect(Array.from(pack(words(0, 0, 12, 0, 0, 34, 0, 0)))).toEqual([0x24, 12, 34]);
    });

    test('a full word, then words with at most one zero byte copied as they are', () => {
        const input = words(
            1, 2, 3, 4, 5, 6, 7, 8,
            1, 2, 3, 4, 5, 6, 7, 0,
            0, 0, 0, 0, 0, 0, 1, 0,
        );
        expect(Array.from(pack(input))).toEqual([0xff, 1, 2, 3, 4, 5, 6, 7, 8, 1, 1, 2, 3, 4, 5, 6, 7, 0, 0x40, 1]);
    });
});
