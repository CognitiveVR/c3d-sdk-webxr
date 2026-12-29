# Changelog

<!-- markdownlint-disable MD013 -->

## Unreleased

### Added

- Clips: `c3d.clips.startClip`, `endClip`, `sendClip` and `sendData` mark named, tagged time ranges in a session. They show up in Session Replay once the session is processed. The SDK checks the platform's limits first and throws a `ClipValidationError` naming the argument. Ended clips are sent with the other data, and again after a server error, timeout or lost connection under the same ids. Open clips are ended and sent by `endSession()` and on `pagehide`. See "Clips" in the README.
- The `clipsBatchSize` setting (default 256): ended clips to hold before sending them.
