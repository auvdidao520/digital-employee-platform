# Platform SQLite volume migration (#203)

This applies only to the private, single-platform/single-Vika Compose deployment
that currently stores the platform's SQLite databases in a temporary mount. It
does not change Vika, networking, a runtime token, or the public app.

## Prepare an isolated release

1. Use a fresh, consistent snapshot of **all three** platform stores:
   `java.sqlite`, `owners.sqlite`, `uploads.sqlite`. Quiesce the platform
   writers until the final snapshot is complete; use the SQLite backup API
   or equivalent and verify each file. Do not copy running databases or use a
   set of WAL/SHM files as the backup. Do not check snapshots into Git.
2. In the platform image, include `state.mjs`. Before Java or the attachment
   process starts, call `checkPlatformState("/state")` and use its paths:
   `javaDb` for the existing JDBC URL, `ownerDb` for the current owner
   lookup and Node upload configuration, and `uploadDb` for attachments.
   Keep the existing bridge settings and authenticated owner mapping. Remove
   the old per-boot seed copy and account creation. A missing restored
   directory or database, corrupted SQLite header, or a mismatched database
   schema must prevent startup instead of silently creating an empty database.
3. Create one new, dedicated **external** volume for this platform and set
   `DEP_PLATFORM_STATE_VOLUME` to its name. Before starting the service,
   mount that volume at `/state` and the backup read-only in an isolated,
   network-disabled initialization container using the same platform UID.
   Run `node state.mjs restore /state /snapshot` exactly once. It verifies the
   complete set before publishing `/state/sqlite`; it refuses to replace an
   existing store. Keep the original backup separate.
4. Append `compose.state.yaml` as the final Compose override. Check the rendered
   platform mounts and compare the Vika configuration before and after. Use
   [Compose 2.24.4 or newer for the override tag](https://docs.docker.com/reference/compose-file/merge/#replace-value).
   The platform must have a writable external volume at `/state` and only
   `/run` in its temporary mounts. Keep the current loopback-only port and no
   boot restart, do not duplicate a published service, and do not bring down
   the entire project or use `down -v`.

## Acceptance and rollback

- In an isolated test, create an account, add a conversation and attach a
  small file; rebuild **only** the platform service. Log in again, verify the
  original owner, conversation and byte-identical file, and ensure another
  account cannot read it. Run one more restart to check no re-seeding.
- Check out the previous app candidate with the same persistent-path wiring for
  rollback. Do not replace the new live state with stale seed data. Rehearse
  recovery from the separate backup and leave the existing installation and
  Vika alone until the backup and rollback are ready.
- Local preflight tests: `node --test tools/dep-local-state/state.test.mjs`.
  The CI preflight also enables an isolated real Docker named-volume test with
  separate restore, write, and read containers. This still does not replace
  the full platform-plus-attachment acceptance above.
