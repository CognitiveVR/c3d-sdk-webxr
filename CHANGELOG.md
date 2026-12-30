# Changelog

<!-- markdownlint-disable MD013 -->

## Unreleased

### Added

- Clips: `c3d.clips.startClip`, `endClip`, `sendClip` and `sendData` mark named, tagged time ranges in a session. They show up in Session Replay once the session is processed. The SDK checks the platform's limits first and throws a `ClipValidationError` naming the argument. Ended clips are sent with the other data, and again after a server error, timeout or lost connection under the same ids. Open clips are ended and sent by `endSession()` and on `pagehide`. See "Clips" in the README.
- The `clipsBatchSize` setting (default 256): ended clips to hold before sending them.

### Fixed

- `endSession()` ends the session even when its last data can't be sent. It still rejects with the reason, but `isSessionActive()` is then `false` and `startSession()` works without reloading the page. Before, the session stayed active and a second `endSession()` call could end it; that call now rejects with `session is not active`. Events, gaze, sensor and dynamic object data that failed to send is lost, as before, now with a warning. Clips waiting to be sent again are kept and sent later.
- `endSession()` calls made while the session is already ending share one result, and send one `c3d.sessionEnd` event.
