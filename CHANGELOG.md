# Changelog

<!-- markdownlint-disable MD013 -->

## Unreleased

### Added

- Clips: `c3d.clips.startClip`, `endClip`, `sendClip` and `sendData` mark named, tagged time ranges in a session. They show up in Session Replay once the session is processed. The SDK checks the platform's limits first and throws a `ClipValidationError` naming the argument. Ended clips are sent with the other data, and again after a server error, timeout or lost connection under the same ids. Open clips are ended and sent by `endSession()` and on `pagehide`. See "Clips" in the README.
- The `clipsBatchSize` setting (default 256): ended clips to hold before sending them.

### Changed

- `c3d.deviceid` stays the same between a headset's 2D browser window and its immersive pages. The first id computed for an origin is kept in `localStorage` and reused. A browser that reported one id keeps it; one that reported several settles on the first one computed after the update. See "Device id" in the README.
- Once an id is stored, it is ready almost immediately after construction. An app that calls `setDeviceName()` or sets `deviceId` after an asynchronous step now overrides the device id in the session id, where a slower fingerprint used to replace it. `c3d.deviceid` is not affected.
