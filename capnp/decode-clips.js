// Test-only: reads a packed ClipsPayload with capnp-es and the decoder generated from the vendored schema.
import * as $ from 'capnp-es';
import { ClipsPayload } from './generated/session_payload';

const has = (struct, index) => !$.utils.isNull($.utils.getPointer(index, struct));

const property = (entry) => {
  const which = entry.which();
  return { key: entry.key, value: which === 0 ? entry.str : which === 1 ? entry.num : entry.bool };
};

// Reading an unset struct with capnp-es initializes it, so check the pointer first.
const vec3 = (struct, index, read) => {
  if (!has(struct, index)) { return null; }
  const value = read();
  return [value.x, value.y, value.z];
};

export function decodeClips(bytes) {
  const message = new $.Message(bytes, true, false);
  const root = message.getRoot(ClipsPayload);
  const header = root.header;
  return {
    header: {
      formatVersion: header.formatVersion,
      sessionId: header.sessionId,
      userId: header.userId,
      sessionStartMs: Number(header.sessionStartMs),
      part: header.part,
      fromAndroidPlugin: header.fromAndroidPlugin,
      hmdType: has(header, 3) ? header.hmdType : null,
      lobbyId: has(header, 4) ? header.lobbyId : null,
      properties: header.properties.map(property),
    },
    clips: root.clips.map((clip) => ({
      id: clip.id,
      startMs: Number(clip.startMs),
      endMs: Number(clip.endMs),
      title: has(clip, 1) ? clip.title : null,
      tags: clip.tags.map((tag) => tag),
      start: vec3(clip, 3, () => clip.start),
      end: vec3(clip, 4, () => clip.end),
      properties: clip.properties.map(property),
    })),
  };
}
