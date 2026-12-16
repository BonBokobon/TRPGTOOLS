# M0 Acceptance Record — 2026-12-16

## Scope and result

This record captures the manual staging acceptance test performed on 2026-12-16. It records **0-3 invitation authentication as passed** and the tested portions of **0-4 realtime synchronization as passed**. It does not mark the whole M0 milestone complete.

## Test environment

- Pages QA harness: `https://trpgtools-a5j.pages.dev/qa.html`
- Staging Worker: `https://trpgtools-api-staging.patapon2nd.workers.dev`
- Staging D1: `trpgtools-staging` (`c956f897-8fc5-4de5-bd45-8e767688b6ed`)
- Staging R2 bucket: `trpgtools-assets-staging`
- Migrations `0001` through `0007`: applied to staging D1
- Staging Worker health endpoint: HTTP 200, `{"ok":true,"data":{"status":"ok"}}`

The QA page was served from Pages, but its Worker API URL was explicitly set to the staging Worker. The bootstrap and all test records were created in staging only.

## Manual acceptance results

| Area | Procedure | Result |
|---|---|---|
| Initial KP setup | Bootstrap a KP and room on the empty staging D1 | Passed |
| Invite authentication | KP creates a PL invite; a separate browser consumes it | Passed |
| Two-browser presence | KP and PL connect to the same room; presence event reports both players | Passed |
| WebSocket connection | Both browsers receive the room snapshot and establish WebSocket connections | Passed |
| Bidirectional log delivery | KP sends a public log; PL receives it. PL sends a public log; KP receives it | Passed |
| Revision progression | First and second log events are received as revisions 1 and 2 by both browsers | Passed |
| Reconnect recovery | PL disconnects and reconnects; snapshot returns revision 2 and both saved logs | Passed |
| Invite revocation | KP revokes the latest invite while the PL is connected; the active PL WebSocket is disconnected | Passed (confirmed in PL browser) |
| Revoked invite reuse | PL attempts to consume the revoked invite; API rejects it with `This invite link is invalid or expired.` | Passed |

## Still not verified

- **Conflicting simultaneous writes / stale revision rejection:** the two-browser test covered simultaneous presence and bidirectional sequential writes, but did not intentionally send competing commands against the same revision. This remains open under 0-4.
- **Real image upload lifecycle:** no actual upload, list, read, reuse, or delete was performed against the staging R2 bucket. The 0-5 implementation and automated tests are not a substitute for this manual check.
- **Other 0-5 edge cases:** ownership isolation, visibility transitions, cleanup after deletion, and R2/D1 orphan recovery were not exercised in this session.
- **Full M0 completion:** 0-5, 0-6 export/import, and 0-7 UI review remain separate outstanding work. This record does not mark them complete.

## Related production rollout (separate from staging acceptance)

During the same rollout:

- Production D1 migrations `0006_player_assets.sql` and `0007_character_log_speaker.sql` were applied after reviewing the remote pending list.
- Production Worker `trpgtools-api` was deployed with D1, Durable Object, and R2 `ASSETS` bindings. Version ID: `85b768e1-13a3-49be-bd08-3af705b9dc73`.
- Production Worker health endpoint returned HTTP 200.
- Pages was built and deployed to the `trpgtools` project; deployment URL: `https://654a8b80.trpgtools-a5j.pages.dev`. The production alias `https://trpgtools-a5j.pages.dev` served the same visible version.
- Staging was then provisioned independently with its own D1, R2 bucket, Worker, and separate Worker secrets.

Production rollout status is included as deployment context only; the manual invitation and realtime acceptance tests above were carried out against staging.

## Security and data handling

- No secret values, session tokens, or invite tokens are recorded in this document.
- The production bootstrap was not rerun.
- The production database was not used for the staging acceptance tests.
