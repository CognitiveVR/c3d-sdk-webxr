// A minimal Cap'n Proto writer for the one payload this SDK sends in binary: ClipsPayload, from the
// gateway's session_payload.capnp (vendored, unchanged, in capnp/). Field offsets come from that schema.

export type PropertyValue = string | number | boolean;

export interface PayloadProperty {
    key: string;
    value: PropertyValue;
}

export interface ClipsPayloadHeader {
    sessionId: string;
    userId: string;
    sessionStartMilliseconds: number;
    part: number;
    hmdType?: string;
    lobbyId?: string;
    properties?: PayloadProperty[];
}

export interface ClipRecord {
    id: string;
    startMilliseconds: number;
    endMilliseconds: number;
    title?: string;
    tags: string[];
    startPosition?: number[];
    endPosition?: number[];
    properties: PayloadProperty[];
}

const FORMAT_VERSION = '1.0';
const WORD_BYTES = 8;
const TWO_TO_THE_32 = 4294967296;

const POINTER_STRUCT = 0;
const POINTER_LIST = 1;
const ELEMENT_BYTE = 2;
const ELEMENT_POINTER = 6;
const ELEMENT_COMPOSITE = 7;

// [data words, pointer count] of each struct, as the schema lays them out.
const CLIPS_PAYLOAD = [0, 2] as const;
const SESSION_HEADER = [2, 6] as const;
const CLIP = [2, 6] as const;
const PROPERTY = [1, 2] as const;
const VEC3 = [2, 0] as const;

let utf8: TextEncoder | null = null;

class Segment {
    private bytes = new Uint8Array(1024);
    private view = new DataView(this.bytes.buffer);
    words = 0;

    allocate(words: number): number {
        const at = this.words;
        this.words += words;
        const needed = this.words * WORD_BYTES;
        if (needed > this.bytes.length) {
            let size = this.bytes.length;
            while (size < needed) { size *= 2; }
            const grown = new Uint8Array(size);
            grown.set(this.bytes);
            this.bytes = grown;
            this.view = new DataView(grown.buffer);
        }
        return at;
    }

    content(): Uint8Array {
        return this.bytes.subarray(0, this.words * WORD_BYTES);
    }

    private pointer(at: number, target: number, kind: number, upper: number): void {
        const offset = target - at - 1;
        this.view.setUint32(at * WORD_BYTES, ((offset << 2) | kind) >>> 0, true);
        this.view.setUint32(at * WORD_BYTES + 4, upper >>> 0, true);
    }

    initStruct(pointerAt: number, [dataWords, pointerCount]: readonly [number, number]): number {
        const at = this.allocate(dataWords + pointerCount);
        this.pointer(pointerAt, at, POINTER_STRUCT, dataWords | (pointerCount << 16));
        return at;
    }

    initStructList(pointerAt: number, count: number, [dataWords, pointerCount]: readonly [number, number]): number {
        const elementWords = dataWords + pointerCount;
        const tag = this.allocate(1 + count * elementWords);
        this.pointer(pointerAt, tag, POINTER_LIST, ELEMENT_COMPOSITE | ((count * elementWords) << 3));
        this.view.setUint32(tag * WORD_BYTES, (count << 2) >>> 0, true);
        this.view.setUint32(tag * WORD_BYTES + 4, dataWords | (pointerCount << 16), true);
        return tag + 1;
    }

    initPointerList(pointerAt: number, count: number): number {
        const at = this.allocate(count);
        this.pointer(pointerAt, at, POINTER_LIST, ELEMENT_POINTER | (count << 3));
        return at;
    }

    setText(pointerAt: number, text: string): void {
        utf8 = utf8 || new TextEncoder();
        const encoded = utf8.encode(text);
        const length = encoded.length + 1;
        const at = this.allocate(Math.ceil(length / WORD_BYTES));
        this.bytes.set(encoded, at * WORD_BYTES);
        this.pointer(pointerAt, at, POINTER_LIST, ELEMENT_BYTE | (length << 3));
    }

    setUint16(word: number, byte: number, value: number): void {
        this.view.setUint16(word * WORD_BYTES + byte, value, true);
    }

    setUint32(word: number, byte: number, value: number): void {
        this.view.setUint32(word * WORD_BYTES + byte, value, true);
    }

    setUint64(word: number, byte: number, value: number): void {
        this.view.setUint32(word * WORD_BYTES + byte, value % TWO_TO_THE_32, true);
        this.view.setUint32(word * WORD_BYTES + byte + 4, Math.floor(value / TWO_TO_THE_32), true);
    }

    setFloat32(word: number, byte: number, value: number): void {
        this.view.setFloat32(word * WORD_BYTES + byte, value, true);
    }

    setBit(word: number, bit: number, value: boolean): void {
        const at = word * WORD_BYTES + (bit >> 3);
        const mask = 1 << (bit & 7);
        this.bytes[at] = value ? (this.bytes[at] | mask) : (this.bytes[at] & ~mask);
    }
}

function writeVec3(segment: Segment, pointerAt: number, position: number[]): void {
    const at = segment.initStruct(pointerAt, VEC3);
    segment.setFloat32(at, 0, position[0]);
    segment.setFloat32(at, 4, position[1]);
    segment.setFloat32(at, 8, position[2]);
}

function writeProperties(segment: Segment, pointerAt: number, properties: PayloadProperty[]): void {
    if (properties.length === 0) { return; }
    const first = segment.initStructList(pointerAt, properties.length, PROPERTY);
    const words = PROPERTY[0] + PROPERTY[1];
    properties.forEach((property, index) => {
        const at = first + index * words;
        const pointers = at + PROPERTY[0];
        segment.setText(pointers, property.key);
        if (typeof property.value === 'string') {
            segment.setUint16(at, 0, 0);
            segment.setText(pointers + 1, property.value);
        } else if (typeof property.value === 'number') {
            segment.setUint16(at, 0, 1);
            segment.setFloat32(at, 4, property.value);
        } else {
            segment.setUint16(at, 0, 2);
            segment.setBit(at, 32, property.value);
        }
    });
}

function writeHeader(segment: Segment, pointerAt: number, header: ClipsPayloadHeader): void {
    const at = segment.initStruct(pointerAt, SESSION_HEADER);
    const pointers = at + SESSION_HEADER[0];
    segment.setText(pointers, FORMAT_VERSION);
    segment.setText(pointers + 1, header.sessionId);
    segment.setText(pointers + 2, header.userId);
    segment.setUint64(at, 0, header.sessionStartMilliseconds);
    segment.setUint32(at, 8, header.part);
    if (header.hmdType !== undefined) {
        segment.setText(pointers + 3, header.hmdType);
    }
    if (header.lobbyId !== undefined) {
        segment.setText(pointers + 4, header.lobbyId);
    }
    writeProperties(segment, pointers + 5, header.properties || []);
}

function writeClip(segment: Segment, at: number, clip: ClipRecord): void {
    const pointers = at + CLIP[0];
    segment.setText(pointers, clip.id);
    segment.setUint64(at, 0, clip.startMilliseconds);
    segment.setUint64(at, 8, clip.endMilliseconds);
    if (clip.title !== undefined) {
        segment.setText(pointers + 1, clip.title);
    }
    if (clip.tags.length > 0) {
        const tags = segment.initPointerList(pointers + 2, clip.tags.length);
        clip.tags.forEach((tag, index) => segment.setText(tags + index, tag));
    }
    if (clip.startPosition) {
        writeVec3(segment, pointers + 3, clip.startPosition);
    }
    if (clip.endPosition) {
        writeVec3(segment, pointers + 4, clip.endPosition);
    }
    writeProperties(segment, pointers + 5, clip.properties);
}

/** The packed message whose root is a ClipsPayload holding `clips`. Values must already be valid. */
export function encodeClipsPayload(header: ClipsPayloadHeader, clips: ClipRecord[]): Uint8Array {
    const segment = new Segment();
    const rootPointer = segment.allocate(1);
    const root = segment.initStruct(rootPointer, CLIPS_PAYLOAD);
    writeHeader(segment, root, header);
    const first = segment.initStructList(root + 1, clips.length, CLIP);
    const words = CLIP[0] + CLIP[1];
    clips.forEach((clip, index) => writeClip(segment, first + index * words, clip));
    return pack(frame(segment.content()));
}

function frame(segment: Uint8Array): Uint8Array {
    const message = new Uint8Array(WORD_BYTES + segment.length);
    const view = new DataView(message.buffer);
    view.setUint32(0, 0, true);
    view.setUint32(4, segment.length / WORD_BYTES, true);
    message.set(segment, WORD_BYTES);
    return message;
}

function zeroBytes(words: Uint8Array, at: number): number {
    let zeros = 0;
    for (let i = 0; i < WORD_BYTES; i++) {
        if (words[at + i] === 0) { zeros++; }
    }
    return zeros;
}

/** Cap'n Proto's packed encoding of an unpacked message (a whole number of words). */
export function pack(words: Uint8Array): Uint8Array {
    // At worst a word packs to a tag, its 8 bytes and a run count.
    const out = new Uint8Array(Math.ceil(words.length / WORD_BYTES) * 10);
    let length = 0;
    let at = 0;
    while (at < words.length) {
        const tagAt = length++;
        let tag = 0;
        for (let i = 0; i < WORD_BYTES; i++) {
            const byte = words[at + i];
            if (byte !== 0) {
                tag |= 1 << i;
                out[length++] = byte;
            }
        }
        out[tagAt] = tag;
        at += WORD_BYTES;
        if (tag === 0x00) {
            let run = 0;
            while (run < 255 && at < words.length && zeroBytes(words, at) === WORD_BYTES) {
                run++;
                at += WORD_BYTES;
            }
            out[length++] = run;
        } else if (tag === 0xff) {
            let run = 0;
            const start = at;
            while (run < 255 && at < words.length && zeroBytes(words, at) <= 1) {
                run++;
                at += WORD_BYTES;
            }
            out[length++] = run;
            out.set(words.subarray(start, at), length);
            length += at - start;
        }
    }
    return out.slice(0, length);
}
