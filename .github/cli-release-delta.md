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

The public comparison job has no tag or OIDC permissions. The private receipt
reader must first confirm PUBLISHED_VERIFIED and the unique decision artifact.
Only NEEDS_PROTECTED_PUBLISH may produce a candidate manifest, containing the
original fields plus publicationRun and merge. A workflow_run's own head is
the default branch. The publisher binds the immutable upstream run ID and merge
via the trusted run title, verifies its first parent and official tag, and
pins both comparison files. Review and update both pins whenever either changes.
The original preview route still requires an exact source head. The release
check remains independently deployable and cannot publish from a PR run.
