# Original application owner identity (#192)

The existing Java sign-in remains the sole interactive login for the original application. Node is a backend and uses its account/space rows only as private ownership records. No second browser credential, password exchange, shared session database, username matching, or frontend changes are required.

## Identity contract

- Java's `LoginController` establishes the existing servlet session. `LoginInterceptor` rechecks the status, password version, and mandatory password-change requirement on each request, and exports only the freshly checked ordinary owner's numeric subject as a request attribute. The ordinary business restrictions already enforced by the Java app remain in place.
- `GET <javaContextPath>/api/internal/original-app/session` is a trusted-process read, not a browser API. The caller must connect directly over IPv4 TCP loopback, provide the original servlet session cookie, and use one `Authorization: Bearer <token>` header. It is disabled without a dedicated, server-only 43-character base64url `DEP_ORIGINAL_SESSION_PEER_TOKEN`. Success is `{code:0,msg:"success",data:{subject:<integer>}}` with `Cache-Control: no-store`; no names or other user data are returned.
- Operational requirement: never route the internal path on the public listener or forward a browser-supplied peer header. Bind the trusted transport locally; issue a separate random secret for each Java realm. Rotate it and verify all mappings again if the Java service/database realm is replaced. A realm's numeric subjects are not transferable between databases.
- `createOriginalAppSessionVerifier({javaPort, contextPath, token, pairs, readCurrentOwner})` takes the raw Cookie header, sends only one exact `JSESSIONID` to the configured local route, and rejects unknown/duplicate credentials, redirects, outages, and unexpected identity data. Server-side, one-to-one pairs `{legacySubject, accountId, spaceId}` map that realm's legacy subject to a private Node owner. `store.ownerPrincipalForAccount` rechecks that the configured Node space still belongs to that owner. Neither an incoming username nor a browser-selected account or space can affect the result.
- Check the Java session on each operation, without caching. This verifier does not look up a leader, recipient, or dispatch capability and does not accept an attachment; the consuming Node route must independently validate same-origin requests and apply the owner scope to the operation.

## Real test

```sh
mvn -DskipTests clean package
node tools/dep-original-session-integration.mjs /path/to/apache-tomcat-9 target/digital-employee-platform.war
```

The integration tool accepts only local executable/package locations. It starts a fresh Tomcat on a loopback port, with a unique context, an isolated Java SQLite database, and a separate disposable Node SQLite database. It uses the WAR's seed users for actual Java sign-ins. The two Node owner records deliberately have unrelated names and swapped IDs, with no Node sign-ins. It verifies token failures, ops/no-pair/invalid-cookie denials, live Java role changes, logout and account disable, then stops the process. No existing database, product instance, recipient, upload or delivery claim is used in this check.

The ordinary Node login tests are separate and do not take part in the original application's flow. The extra boundary test `node --test node-platform/test/legacy-session-boundary.test.mjs` verifies that forged identity headers or a Java cookie do not bypass the standalone Node service's existing login.

When the ordinary upload service is included, the same integration command starts the actual Node service entrypoint as a child process, loads its private config file, and uses its own temporary SQLite file. GitHub Actions repeats this check after building the Java WAR. The two actual Java owners upload binary files with multipart requests and recover byte-exact downloads (exactly 5 MiB is accepted, 5 MiB + 1 byte is rejected); each is unable to see the other's file. A Node service/store restart keeps the files; logout and disabled Java accounts lose upload/read access. The test client mirrors the configured Java origin and forwards the actual issued Java cookie over local HTTP. It does not claim a browser reverse-proxy deployment, UI change, or any delivery to a digital leader.

## Optional original leader attachment API (#193)

The standalone upload service can enable the leader routes with a
`leaderApprovals` field in its existing private configuration. The value is
the absolute path to a separate private JSON file. Use the existing dispatch
approval row format (`spaceId`, `memberId`, `generation`, `bindingKey`, `port`,
`expectedBinding`, `token`) and include only approved, isolated leader bridges.
Use one row per space and a distinct bridge secret. The service rechecks the
current leader against its read-only Node owner registry. Request IDs and the
original binding are kept in the dedicated uploads database.

- `GET /api/chat/leader/attachments` returns availability for the current Java owner.
- `POST /api/chat/leader/attachments` accepts JSON `{text, requestId, attachmentId}`
  from the configured Java origin. Use a UUID for `requestId` and the ID from
  the ordinary upload API for `attachmentId`. The leader accepts a single UTF-8
  `.txt` up to 4 KiB. Retry the same payload with the same request ID.
- `GET /api/chat/leader/attachments/<requestId>` reads only that owner's
  request on the original binding. When Vika returns the verified matching
  round, the status response includes its summary and draft. A queue receipt
  only establishes queue acceptance.

Real acceptance requires a disposable, explicitly authorized Vika leader and
model. Put a randomly generated value only in the test attachment and ask the
leader to return it. Check the matching native report for that value, then
check the same request across restart and verify denial for a second account
using its own Java login.
