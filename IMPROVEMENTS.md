# Improvements

## Deployment and runtime hardening

- Added a Render Blueprint with generated JWT secret, health checks, and persistent storage.
- Stopped ignoring Render deployment files and added Docker secret exclusions.
- Require a production JWT secret instead of using a predictable default.
- Restrict browser origins and rate-limit by the client IP rather than a caller-controlled ID.
- Catch rejected asynchronous API handlers and report appropriate client errors.
- Validate API/WebSocket messages and isolate session ownership.
- Preserve punctuation in chat messages and use a safe sanitizer fallback.
- Added focused API and chatbot regression tests.

## Dependency maintenance

- Updated compatible dependency versions and replaced Multer 1.x with patched Multer 2.x.
- Updated the SQLite driver for Node 22+, and locked patched `qs` and `glob` transitive versions.
- Upgraded Jest and ESLint and migrated to ESLint's flat configuration.
- CI now tests the supported Node.js 22 and 24 lines.

## Deployment notes

Render's configured persistent disk requires a paid web service. Configure provider API
keys in Render after creating the Blueprint. See [README.md](./README.md) for setup details.
