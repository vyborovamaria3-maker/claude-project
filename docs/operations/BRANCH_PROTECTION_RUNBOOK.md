# Main branch protection runbook

This runbook records the repository-admin steps required by issue #170. It is a procedure and evidence template. Values marked `PENDING` require an administrator to verify them in GitHub.

## Scope

- Repository: `vyborovamaria3-maker/claude-project`
- Target branch: `main`
- Verification commit: `f3c20c7f0baa7caca1b2286afaafbf2931ea68dc`
- Verification date: `PENDING`
- Operator: `PENDING`

## Required rules

Configure the effective branch rule or ruleset so that:

- Direct pushes to `main` are blocked.
- Force pushes and branch deletion are blocked.
- Pull requests are required.
- At least one approving review is required.
- Stale approvals are dismissed after new commits.
- Required status checks are selected from the current workflows.
- The rule applies to repository administrators unless an emergency bypass is explicitly documented.
- Bypass actors are limited to named administrators and are audited.

Select required checks only after confirming their workflow names and whether they apply to documentation-only changes. Avoid requiring a permanently skipped or path-inapplicable workflow.

## Evidence procedure

1. Record the ruleset or branch-protection URL and its enabled state.
2. Open a disposable test branch and create a pull request that intentionally fails one required check.
3. Record the failed check URL and the blocked merge state.
4. Restore the test branch to a clean state and record a successful merge through the reviewed path.
5. Confirm that a direct push and force-push are rejected for a non-bypass actor.
6. Store sanitized URLs, timestamps, actor names and the ruleset revision in issue #170.

## Emergency bypass

Record the incident identifier, approving administrator, reason, start and end time, affected commit, checks bypassed and follow-up review. Remove the bypass as soon as the incident ends.

## Completion record

- [ ] Effective branch rule or ruleset URL recorded
- [ ] Direct push blocked
- [ ] Force-push blocked
- [ ] Review requirement verified
- [ ] Required checks verified
- [ ] Failing check demonstrated to block merge
- [ ] Emergency bypass owner and audit path documented
- [ ] Evidence linked from issue #170
