# Cap'n Proto: the clips route

<!-- markdownlint-disable MD013 -->

Clips go to the gateway's binary-only route, `POST /v0/capnp/clips/{sceneId}`, as a packed Cap'n Proto `ClipsPayload`. The contract is `SESSION_ROUTES.md` in `cvr-se-upload/capnproto/`, under "Clips".

- `session_payload.capnp`, `java.capnp`: the gateway's schema, vendored unchanged from `cvr-se-upload/capnproto/` at commit `f292f85`. Never edit them; copy them again when the schema changes.
- `conformance/clips/`: the gateway's conformance fixtures for the clips route, from the same commit.
- `generated/session_payload.js`: a decoder generated from the schema by `capnp-es`. Tests use it to read what the SDK writes. It is never part of the SDK.
- `decode-clips.js`: the tests' reader of a ClipsPayload, built on that decoder.

The SDK itself writes the payload with its own small encoder, [src/utils/capnp.ts](../src/utils/capnp.ts), and ships no Cap'n Proto library. `capnp-es` is a devDependency only.

## Regenerating the decoder

Run from this folder after copying a new schema. It needs Docker and nothing installed locally:

```sh
docker run --rm --init -v "$PWD":/work -w /tmp node:22-bookworm-slim bash -c '
apt-get update -qq && apt-get install -y -qq capnproto libcapnp-dev
npm init -y && npm i capnp-es@0.0.17 typescript@5.9.3
cp /work/session_payload.capnp /work/java.capnp /tmp/
npx capnp-es /tmp/session_payload.capnp -ojs
cp /tmp/session_payload.js /work/generated/'
```

Keep the `capnp-es` version the same as the devDependency in `package.json`.
