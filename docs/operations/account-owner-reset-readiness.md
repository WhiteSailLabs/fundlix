# Owner password reset: maintenance readiness only

This is a review checklist and a fail-closed evidence contract. It does not
add a reset command, a password entry form, an account route, an identity, or
a production change. The shipped account site still supports ordinary sign-in
and sign-out only; an account creation command is not a reset.

## Pin the original target

Resolve the existing deployment's canonical origin and environment; read back
the account store UUID and bind it to the one original Owner subject and
Workspace UUID in the protected site configuration. Check the exact
configuration digest and confirm from the independent account datastore that
exactly one existing credential record belongs to that subject. A reset
must preserve the original subject, email linkage, and Project. A different
subject or a newly provisioned Project is not an acceptable substitute.

Never request a password through chat, issue text, TAT command text, logs,
a command argument, shell history, or Git. Any exposed password should be
replaced with an unrelated one entered through an authorized private,
non-echoing host input. The eventual input must not be accepted until the
readiness gate and trusted operator identity have been checked.

## Why stop and prove the login writer is fenced

The account site uses Better Auth with a separate runtime login role. Stopping
new ingress is necessary, but an old in-flight password verification can
already hold the old credential state and insert a session after another
transaction changes the password. A password-row lock or a session deletion
alone does not rule out that interleaving.

Before any future reset, the existing authenticated operations controller must
prove that all login issuers for this target have been fenced and drained,
and an independent datastore observer must verify that previous sessions
capable of writing new logins cannot write or reconnect throughout this
maintenance transaction. A timeout, missing role inventory, stale proof,
mismatched configuration or unproven additional replica is a blocker, not
an instruction to stop unrelated services or change live privileges.

The two internal observations must bind the same target and maintenance
generation and remain fresh while the fence is held. The review helper
omits account fields in its result and unconditionally returns
`resetEnabled: false`. Receipt creation, authentication, a live-held fence,
permissions and a secure input mechanism are not implemented by this check.

## Verify in isolation before exposing an operator action

Use a disposable test account store and unrelated synthetic passwords, never a
copied production database. The eventual operator implementation must:

1. Use the [pinned Better Auth password APIs and format](https://better-auth.com/docs/reference/security);
   do not design a password hash, migrate credentials, or enable sign-up.
2. Start one bounded transaction under a dedicated scoped role. Recheck the
   exact original target and the still-held fence. Update only the existing
   credential and revoke all sessions for exactly that subject in the same
   transaction. No account or Project IDs may be created or updated.
3. Test success, provider/permission denial, wrong store or environment,
   zero/multiple credential rows, rollback before commit, a concurrent
   old-password login, and an ambiguous commit. Never automatically repeat an
   ambiguous attempt.
4. After the transaction, verify using existing site paths that the original
   Owner still maps to the same Project, the previous password and old
   sessions fail, and the independent new sign-in works. Redact raw secrets,
   hashes, cookies, and account details. No operation may touch another
   Owner, Project, environment, or a model provider.

Until those tests pass and the existing authorized deployment verifies the
complete fence in isolation, the published site has no supported reset entry.
This document is not authorization to stop services, alter PostgreSQL roles,
or work on production.
