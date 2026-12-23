# CLI release comparison

After a successful release branch publication, the default branch independently
verifies the release tag, publish intent, first parent and deployment archive
digest. A back-merge to main cannot start this workflow. It builds the frozen
candidate with three Node versions on public Linux runners. The comparison job
never runs either tarball. It checks the registry SHA-512 and compares the
packaged files and executable bits, ignoring tar timestamps and only the known
CLI version fields. Dependencies and runtime code remain significant.

The summary includes the version, source SHA and preview SHA-256.
ALREADY_PUBLISHED and SKIP_UNCHANGED require no publication. A conflicting
same-version package fails closed. NEEDS_PROTECTED_PUBLISH requires the existing
owner-controlled publication path after the official release has been verified.

This read-only workflow cannot mint a protected tag or attest a private
publication receipt. Its preview is diagnostic only. A workflow_run record
belongs to the default branch, so it cannot stand in for a cli-package.yml
run on the exact candidate. Retain the protected publisher and its original
candidate manifest, source, artifact and OIDC checks. Do not use a moving branch
if its head no longer matches the candidate. Never retry a published version.
