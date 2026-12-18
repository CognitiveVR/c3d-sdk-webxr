import { v4 as uuidv4 } from 'uuid';
import Network from './network';
import { CognitiveVRAnalyticsCore } from './core';
import { isBrowser } from './utils/environment';
import { encodeClipsPayload, ClipRecord, PayloadProperty, PropertyValue } from './utils/capnp';

/** Thrown when a clip breaks one of the platform's rules. The message names the argument. */
export class ClipValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ClipValidationError';
        Object.setPrototypeOf(this, ClipValidationError.prototype);
    }
}

export interface ClipDetails {
    /** At most 120 characters, not blank. */
    title?: string;
    /** Tag titles: at most 20, each 1 to 40 characters, not starting or ending with whitespace. */
    tags?: string[];
    /** At most 50: keys up to 128 bytes, text values up to 256 bytes. */
    properties?: Record<string, PropertyValue>;
}

export interface StartClipOptions extends ClipDetails {
    /** Your id for the clip, unique within the session: 1 to 64 of A-Z a-z 0-9 . _ : - (default: a UUID). */
    clipId?: string;
    /** [x, y, z] in meters, in the coordinates you give customEvent.send. */
    startPosition?: number[];
}

export interface EndClipOptions extends ClipDetails {
    /** [x, y, z] in meters, in the coordinates you give customEvent.send. */
    endPosition?: number[];
}

export interface SendClipOptions extends ClipDetails {
    clipId?: string;
    /** Epoch seconds, as getSessionTimestamp() gives. */
    startTimeSeconds: number;
    /** Epoch seconds; at least 0.5 seconds after startTimeSeconds. */
    endTimeSeconds: number;
    startPosition?: number[];
    endPosition?: number[];
}

interface OpenClip {
    id: string;
    startMilliseconds: number;
    title?: string;
    tags: string[];
    startPosition?: number[];
    properties: Record<string, PropertyValue>;
}

interface Part {
    part: number;
    body: Uint8Array;
    sceneId: string;
    versionNumber: string;
    session: number;
    attempts: number;
    notBeforeMilliseconds: number;
}

type Outcome = { stored: true } | { stored: false; reason: unknown };

const MOST_CLIPS_PER_PART = 10_000;
const MOST_CLIPS_PER_SESSION = 10_000;
const SHORTEST_CLIP_MILLISECONDS = 500;
const LONGEST_ID_CHARACTERS = 64;
const LONGEST_TITLE_CHARACTERS = 120;
const MOST_TAGS = 20;
const LONGEST_TAG_CHARACTERS = 40;
const MOST_PROPERTIES = 50;
const LONGEST_KEY_BYTES = 128;
const LONGEST_TEXT_BYTES = 256;
const EARLIEST_SECONDS = 1_500_000_000;
const LATEST_AHEAD_SECONDS = 24 * 60 * 60;
// Epoch seconds near 1.8e9 carry about 2.4e-7 s of binary rounding.
const ROUNDING_SECONDS = 1e-6;
const MOST_BODY_BYTES = 16 * 1024 * 1024;
const KEEPALIVE_MOST_BYTES = 60_000;
const MOST_SEND_ATTEMPTS = 5;
const RETRY_AFTER_MILLISECONDS = 5_000;
const RETRIED_STATUSES = [408, 429, 500, 502, 503, 504];
const ID_PATTERN = /^[A-Za-z0-9._:-]+$/;
const WHITESPACE = /^[\s\u200b\u0000-\u001f\u007f-\u009f]$/;
const ALL_WHITESPACE = /^[\s\u200b\u0000-\u001f\u007f-\u009f]*$/;

function shown(text: string): string {
    const characters = Array.from(text).length;
    return characters <= 32 ? `'${text}'` : `a ${characters}-character value`;
}

function hasUnpairedSurrogate(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) { i++; continue; }
            return true;
        }
        if (unit >= 0xdc00 && unit <= 0xdfff) { return true; }
    }
    return false;
}

function utf8Bytes(text: string): number {
    return new TextEncoder().encode(text).length;
}

function checkText(value: unknown, name: string): string {
    if (typeof value !== 'string') {
        throw new ClipValidationError(`${name}: ${String(value)} is not text`);
    }
    if (hasUnpairedSurrogate(value)) {
        throw new ClipValidationError(`${name}: not valid UTF-8 (it has an unpaired surrogate)`);
    }
    return value;
}

function checkId(value: unknown): string {
    const id = checkText(value, 'clipId');
    if (id.length === 0) {
        throw new ClipValidationError('clipId: must not be empty');
    }
    if (id.length > LONGEST_ID_CHARACTERS) {
        throw new ClipValidationError(`clipId: a ${id.length}-character value is longer than ${LONGEST_ID_CHARACTERS} characters`);
    }
    if (!ID_PATTERN.test(id)) {
        throw new ClipValidationError(`clipId: ${shown(id)} has a character outside A-Z a-z 0-9 . _ : -`);
    }
    return id;
}

function checkTitle(value: unknown): string | undefined {
    if (value === undefined) { return undefined; }
    const title = checkText(value, 'title');
    if (title.length === 0) {
        throw new ClipValidationError('title: must not be empty; leave it out when there is none');
    }
    if (ALL_WHITESPACE.test(title)) {
        throw new ClipValidationError('title: must not be blank; leave it out when there is none');
    }
    const characters = Array.from(title).length;
    if (characters > LONGEST_TITLE_CHARACTERS) {
        throw new ClipValidationError(`title: a ${characters}-character value is longer than ${LONGEST_TITLE_CHARACTERS} characters`);
    }
    return title;
}

function checkTags(value: unknown): string[] {
    if (value === undefined) { return []; }
    if (!Array.isArray(value)) {
        throw new ClipValidationError('tags: is not a list of tag titles');
    }
    if (value.length > MOST_TAGS) {
        throw new ClipValidationError(`tags: ${value.length} entries, more than ${MOST_TAGS}`);
    }
    return Array.from(value, (item, index) => {
        const name = `tags[${index}]`;
        const tag = checkText(item, name);
        if (tag.length === 0) {
            throw new ClipValidationError(`${name}: must not be empty`);
        }
        if (ALL_WHITESPACE.test(tag)) {
            throw new ClipValidationError(`${name}: must not be blank`);
        }
        const characters = Array.from(tag);
        if (characters.length > LONGEST_TAG_CHARACTERS) {
            throw new ClipValidationError(`${name}: a ${characters.length}-character value is longer than ${LONGEST_TAG_CHARACTERS} characters`);
        }
        if (WHITESPACE.test(characters[0]) || WHITESPACE.test(characters[characters.length - 1])) {
            throw new ClipValidationError(`${name}: must not start or end with whitespace`);
        }
        return tag;
    });
}

function checkFloat32(value: unknown, name: string): number {
    if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
        throw new ClipValidationError(`${name}: ${String(value)} must be a finite 32-bit number`);
    }
    return value;
}

function checkPosition(value: unknown, name: string): number[] | undefined {
    if (value === undefined) { return undefined; }
    if (!Array.isArray(value) || value.length !== 3) {
        throw new ClipValidationError(`${name}: is not [x, y, z] in meters`);
    }
    return Array.from(value, (item, index) => checkFloat32(item, `${name}[${index}]`));
}

function checkProperties(value: unknown): Record<string, PropertyValue> {
    if (value === undefined) { return {}; }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new ClipValidationError('properties: is not an object of names to values');
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > MOST_PROPERTIES) {
        throw new ClipValidationError(`properties: ${entries.length} entries, more than ${MOST_PROPERTIES}`);
    }
    const checked: Record<string, PropertyValue> = Object.create(null);
    for (const [key, item] of entries) {
        checkText(key, 'properties key');
        const name = `properties[${shown(key)}]`;
        if (key.length === 0) {
            throw new ClipValidationError('properties key: must not be empty');
        }
        const keyBytes = utf8Bytes(key);
        if (keyBytes > LONGEST_KEY_BYTES) {
            throw new ClipValidationError(`properties key: a ${keyBytes}-byte name is longer than ${LONGEST_KEY_BYTES} bytes`);
        }
        if (typeof item === 'boolean') {
            checked[key] = item;
        } else if (typeof item === 'number') {
            checked[key] = checkFloat32(item, name);
        } else if (typeof item === 'string') {
            checkText(item, name);
            const bytes = utf8Bytes(item);
            if (bytes > LONGEST_TEXT_BYTES) {
                throw new ClipValidationError(`${name}: a ${bytes}-byte value is longer than ${LONGEST_TEXT_BYTES} bytes`);
            }
            checked[key] = item;
        } else {
            throw new ClipValidationError(`${name}: ${String(item)} is not text, a number, or true or false`);
        }
    }
    return checked;
}

function checkSeconds(value: unknown, name: string, nowMilliseconds: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new ClipValidationError(`${name}: ${String(value)} is not a number of epoch seconds`);
    }
    if (value < EARLIEST_SECONDS) {
        throw new ClipValidationError(`${name}: ${value} is before 2017-07-14 UTC in epoch seconds`);
    }
    if (value > nowMilliseconds / 1000 + LATEST_AHEAD_SECONDS) {
        throw new ClipValidationError(`${name}: ${value} is more than 24 hours from now in epoch seconds (milliseconds instead of seconds?)`);
    }
    return value;
}

function toProperties(properties: Record<string, PropertyValue>): PayloadProperty[] {
    return Object.keys(properties).map(key => ({ key, value: properties[key] }));
}

class Clips {
    private core: CognitiveVRAnalyticsCore;
    private network: Network;
    private open: Map<string, OpenClip> = new Map();
    private usedIds: Set<string> = new Set();
    private pending: Part[] = [];
    private inFlight: Set<Promise<Outcome>> = new Set();
    private keepaliveBytesInFlight = 0;
    private endedAtPageHide: Map<string, boolean> = new Map();
    private session = 0;
    private part = 1;
    public batchedClips: ClipRecord[] = [];

    constructor(core: CognitiveVRAnalyticsCore) {
        this.core = core;
        // @ts-ignore: Network expects the default export type, but they are compatible at runtime
        this.network = new Network(core);
        if (isBrowser) {
            window.addEventListener('pagehide', this.onPageHide);
            document.addEventListener('visibilitychange', this.onVisibilityChange);
        }
    }

    /** Starts a clip now; end it with endClip. Returns its id. Throws ClipValidationError. */
    startClip(options?: StartClipOptions | null): string {
        options = options || {};
        const title = checkTitle(options.title);
        const tags = checkTags(options.tags);
        const properties = checkProperties(options.properties);
        const startPosition = checkPosition(options.startPosition, 'startPosition');
        const id = this.takeId(options.clipId);
        this.open.set(id, { id, startMilliseconds: Date.now(), title, tags, startPosition, properties });
        return id;
    }

    /**
     * Ends a started clip now and queues it to send. Title and tags given here replace those given
     * to startClip; properties are merged into them. Throws ClipValidationError.
     */
    endClip(clipId: string, options?: EndClipOptions | null): void {
        options = options || {};
        const begun = typeof clipId === 'string' ? this.open.get(clipId) : undefined;
        if (!begun && this.endedAtPageHide.has(clipId)) {
            console.warn(this.endedAtPageHide.get(clipId)
                ? `C3D: clip ${clipId} was already ended and sent when the page was hidden`
                : `C3D: clip ${clipId} was left out when the page was hidden: it was open less than ${SHORTEST_CLIP_MILLISECONDS} ms`);
            return;
        }
        if (!begun) {
            throw new ClipValidationError(`clipId: ${String(clipId)} names no clip that was started and not ended`);
        }
        const title = options.title === undefined ? begun.title : checkTitle(options.title);
        const tags = options.tags === undefined ? begun.tags : checkTags(options.tags);
        const properties = checkProperties({ ...begun.properties, ...checkProperties(options.properties) });
        const endPosition = checkPosition(options.endPosition, 'endPosition');
        const endMilliseconds = Date.now();
        if (endMilliseconds - begun.startMilliseconds < SHORTEST_CLIP_MILLISECONDS) {
            throw new ClipValidationError(`endClip: ${endMilliseconds - begun.startMilliseconds} ms after the clip's start; a clip lasts at least ${SHORTEST_CLIP_MILLISECONDS} ms`);
        }
        this.open.delete(begun.id);
        this.queue({
            id: begun.id,
            startMilliseconds: begun.startMilliseconds,
            endMilliseconds,
            title,
            tags,
            startPosition: begun.startPosition,
            endPosition,
            properties: toProperties(properties),
        });
    }

    /** Queues a finished clip to send. Returns its id. Throws ClipValidationError. */
    sendClip(options: SendClipOptions): string {
        if (!options || typeof options !== 'object') {
            throw new ClipValidationError('sendClip: needs startTimeSeconds and endTimeSeconds');
        }
        const now = Date.now();
        const start = checkSeconds(options.startTimeSeconds, 'startTimeSeconds', now);
        const end = checkSeconds(options.endTimeSeconds, 'endTimeSeconds', now);
        if (end - start < SHORTEST_CLIP_MILLISECONDS / 1000 - ROUNDING_SECONDS) {
            throw new ClipValidationError(`endTimeSeconds: ${end} is less than 0.5 seconds after startTimeSeconds ${start}`);
        }
        const title = checkTitle(options.title);
        const tags = checkTags(options.tags);
        const properties = checkProperties(options.properties);
        const startPosition = checkPosition(options.startPosition, 'startPosition');
        const endPosition = checkPosition(options.endPosition, 'endPosition');
        const id = this.takeId(options.clipId);
        const startMilliseconds = Math.round(start * 1000);
        const endMilliseconds = Math.max(Math.round(end * 1000), startMilliseconds + SHORTEST_CLIP_MILLISECONDS);
        this.queue({ id, startMilliseconds, endMilliseconds, title, tags, startPosition, endPosition, properties: toProperties(properties) });
        return id;
    }

    /**
     * Ends every open clip now and returns the ids it ended. One that started less than 500 ms ago
     * is left out, with a warning.
     */
    endOpenClips(): string[] {
        const now = Date.now();
        const ended: string[] = [];
        this.open.forEach(begun => {
            if (now - begun.startMilliseconds < SHORTEST_CLIP_MILLISECONDS) {
                console.warn(`C3D: clip ${begun.id} was left out: it was still open less than ${SHORTEST_CLIP_MILLISECONDS} ms after its start when the session ended`);
                return;
            }
            this.batchedClips.push({
                id: begun.id,
                startMilliseconds: begun.startMilliseconds,
                endMilliseconds: now,
                title: begun.title,
                tags: begun.tags,
                startPosition: begun.startPosition,
                properties: toProperties(begun.properties),
            });
            ended.push(begun.id);
        });
        this.open.clear();
        return ended;
    }

    /**
     * Sends the queued clips, and any part a server error, timeout or lost connection left unsent,
     * and waits for parts already on their way. Rejects while a part is not stored yet; it is
     * sent again later. A part the server refuses is dropped with a warning.
     * keepalive (the page is going away) sends waiting parts now; final (the session is ending)
     * waits out their retry delay and sends them.
     */
    sendData(keepalive = false, final = false): Promise<number | string> {
        if (!this.core.isSessionActive) {
            return Promise.resolve('Clips.sendData failed: no session active');
        }
        if (this.batchedClips.length > 0 && (!this.core.sceneData.sceneId || !this.core.sceneData.versionNumber)) {
            return Promise.reject('no scene selected');
        }
        try {
            while (this.batchedClips.length > 0) {
                const clips = this.batchedClips.splice(0, Math.min(this.batchSize(), MOST_CLIPS_PER_PART));
                this.encodeParts(clips);
            }
        } catch (err) {
            this.batchedClips = [];
            console.warn('C3D: clips were dropped', err);
        }
        const now = Date.now();
        const due = this.pending.filter(part => keepalive || part.notBeforeMilliseconds <= now);
        let waiting = this.pending.filter(part => !keepalive && part.notBeforeMilliseconds > now);
        const earlier = Array.from(this.inFlight);
        const sends = due.map(part => this.track(part, keepalive));
        if (final) {
            waiting.forEach(part => sends.push(this.track(part, false, part.notBeforeMilliseconds - now)));
            waiting = [];
        }
        this.pending = waiting;
        return Promise.all(sends.concat(earlier))
            .then(outcomes => {
                const failed = outcomes.find(outcome => !outcome.stored) as { reason: unknown } | undefined;
                if (failed) { throw failed.reason; }
                if (waiting.length > 0) {
                    throw `Clips: ${waiting.length} part(s) not stored yet; they will be sent again`;
                }
                return sends.length + earlier.length > 0 ? 200 : 'No data to send';
            });
    }

    endSession(): void {
        this.session++;
        this.open.clear();
        this.usedIds.clear();
        this.endedAtPageHide.clear();
        this.pending = [];
        this.batchedClips = [];
        this.part = 1;
    }

    private batchSize(): number {
        const size = Math.floor(Number(this.core.config.clipsBatchSize));
        return size > 0 ? size : 256;
    }

    private takeId(value: unknown): string {
        const id = value === undefined ? uuidv4() : checkId(value);
        if (this.usedIds.has(id)) {
            throw new ClipValidationError(`clipId: ${shown(id)} names a clip of this session already`);
        }
        if (this.usedIds.size >= MOST_CLIPS_PER_SESSION) {
            throw new ClipValidationError(`this session has ${MOST_CLIPS_PER_SESSION} clips, the most the platform makes of one session`);
        }
        this.usedIds.add(id);
        return id;
    }

    private queue(clip: ClipRecord): void {
        this.batchedClips.push(clip);
        if (this.core.isSessionActive && this.batchedClips.length >= this.batchSize()) {
            this.sendData().catch(err => console.warn('Clips.sendData failed', err));
        }
    }

    private encodeParts(clips: ClipRecord[]): void {
        const userId = this.core.userId || this.core.deviceId;
        if (!userId) {
            throw new Error(`Clips: ${clips.length} clips were dropped: the session has no user id or device id (set c3d.userId or c3d.deviceId)`);
        }
        const header = {
            sessionId: this.core.getSessionId(),
            userId,
            sessionStartMilliseconds: this.core.getSessionTimestamp() * 1000,
            part: this.part,
            lobbyId: this.core.lobbyId || undefined,
        };
        const body = encodeClipsPayload(header, clips);
        if (body.length > MOST_BODY_BYTES && clips.length > 1) {
            const half = Math.ceil(clips.length / 2);
            this.encodeParts(clips.slice(0, half));
            this.encodeParts(clips.slice(half));
            return;
        }
        this.part++;
        this.pending.push({
            part: header.part,
            body,
            sceneId: this.core.sceneData.sceneId,
            versionNumber: this.core.sceneData.versionNumber,
            session: this.session,
            attempts: 0,
            notBeforeMilliseconds: 0,
        });
    }

    private track(part: Part, keepalive: boolean, delayMilliseconds = 0): Promise<Outcome> {
        const useKeepalive = keepalive && this.keepaliveBytesInFlight + part.body.length <= KEEPALIVE_MOST_BYTES;
        if (useKeepalive) { this.keepaliveBytesInFlight += part.body.length; }
        const sent = delayMilliseconds > 0
            ? new Promise<void>(resolve => setTimeout(resolve, delayMilliseconds)).then(() => this.sendPart(part, useKeepalive))
            : this.sendPart(part, useKeepalive);
        const send = sent.then(outcome => {
            this.inFlight.delete(send);
            if (useKeepalive) { this.keepaliveBytesInFlight -= part.body.length; }
            return outcome;
        });
        this.inFlight.add(send);
        return send;
    }

    private retry(part: Part, reason: unknown, counted = true): Outcome {
        if (part.session !== this.session) {
            console.warn(`C3D: clips part ${part.part} of an ended session was not stored`, reason);
            return { stored: true };
        }
        if (counted) {
            part.attempts++;
            part.notBeforeMilliseconds = Date.now() + RETRY_AFTER_MILLISECONDS;
        }
        if (part.attempts < MOST_SEND_ATTEMPTS) {
            this.pending.push(part);
            return { stored: false, reason };
        }
        console.warn(`C3D: clips part ${part.part} was dropped after ${part.attempts} attempts`, reason);
        return { stored: true };
    }

    private sendPart(part: Part, keepalive: boolean): Promise<Outcome> {
        return this.network.networkCallBinary('capnp/clips', part.sceneId, part.versionNumber, part.body, keepalive)
            .then(({ status, text }): Outcome => {
                if (status === 200) { return { stored: true }; }
                if (status === 0) {
                    return this.retry(part, `Clips: part ${part.part} not sent (${text}); it will be sent again`, false);
                }
                if (RETRIED_STATUSES.indexOf(status) !== -1) {
                    return this.retry(part, `Clips: part ${part.part} not stored yet (${status}); it will be sent again`);
                }
                console.warn(`C3D: clips part ${part.part} was refused with ${status}${text ? `: ${text}` : ''}`);
                return { stored: true };
            }, err => this.retry(part, err));
    }

    private onPageHide = (): void => {
        if (!this.core.isSessionActive) { return; }
        const open = Array.from(this.open.keys());
        const ended = this.endOpenClips();
        open.forEach(id => this.endedAtPageHide.set(id, ended.indexOf(id) !== -1));
        this.sendData(true).catch(err => console.warn('Clips.sendData failed', err));
    };

    private onVisibilityChange = (): void => {
        if (!this.core.isSessionActive || document.visibilityState !== 'hidden') { return; }
        this.sendData(true).catch(err => console.warn('Clips.sendData failed', err));
    };
}

export default Clips;
