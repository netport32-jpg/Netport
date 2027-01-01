# Releasing, and undoing a release

**[Owner]** marks what only the owner can do.

> **Today every push to `main` goes live by itself**, on Render and on Vercel, even while the checks are still running. Until the settings below are changed, a push to `main` *is* the release: do the whole checklist before it.

## Settings to change once

**[Owner]** All three are account settings, not code.

1. **GitHub** → repository → *Settings* → *Branches* → rule for `main`: require a pull request, and require the check **Release gate**. No direct pushes.
2. **Render** → `netport-api` → *Settings* → *Auto-Deploy*: **Off**. Then a release happens only when you press *Manual Deploy*. A sync of the Render blueprint can turn it on again, so look at it after every sync.
3. **Vercel** → project → *Settings* → *Git*: stop automatic production releases for `main`, and use *Promote* for a chosen build.

## Release checklist

| No. | Step | Stop if |
| --- | --- | --- |
| 1 | The change is on its own branch and somebody has read it | A test is missing |
| 2 | The GitHub check **Release gate** is green. It needs the documents, website and server checks, no leaked secret, risky code or unsafe package (`node scripts/security-check.mjs`), and that database changes can be released and undone | Anything is red |
| 3 | The change ran on staging, and its acceptance list was tried there ([STAGING.md](./STAGING.md)) | Any line fails |
| 4 | For a database change on existing data: it was tried on a restored copy in the recovery room | It is slow, or the version before no longer works |
| 5 | The undo is written down in one line: what to switch off, or which version to return to | Nobody knows how to undo it |
| 6 | Last night's backup is there, or start one now | It is missing |
| 7 | **[Owner]** says yes, knowing the result, the risk and the undo | No |
| 8 | Quiet hour, not the end of the month. Payments and routers never change on the same day | |
| 9 | Release the server first and wait until Render shows *Live*. Then the website | Render shows a failed release: the old version keeps running, read its log |
| 10 | Look: `/ready` gives 200, sign in as owner and as ISP staff, one page of an ISP, the log for new errors | Anything is wrong: undo |
| 11 | Turn new behaviour on for a test ISP, then one volunteer, then everybody | A money or isolation alert |
| 12 | Watch the alerts for a day. Write down date, version and who released | |

Render checks `/health` to accept a release. If the new server does not start, the old one stays.

## Undoing a release

Undo first, look for the cause afterwards.

| Situation | Do this |
| --- | --- |
| New behaviour is wrong and has a switch | Turn it off for that ISP, or for all |
| The server is wrong | **[Owner]** Render → `netport-api` → *Events* → last good release → *Rollback*. Takes a few minutes |
| The website is wrong | **[Owner]** Vercel → *Deployments* → last good one → *Instant Rollback* |
| Both | Website first, then server: an old website works with a new server more often than the other way round |
| Wrong data was written | Do not edit history. Correct it with new lines, from a list that somebody has checked |
| Data was destroyed | Stop writing, then [BACKUP_AND_RESTORE.md](./BACKUP_AND_RESTORE.md). Restore beside the live database and copy back what is missing. Replacing the live one is the last step |

Then:

1. Do step 10 of the checklist again.
2. Keep automatic releases off until the repair is ready. In Render, a rollback turns them off by itself; Vercel keeps the old build until somebody promotes another.
3. Do not undo the database. Its changes only add things, so the version before still runs on it. The check `scripts/release-check.mjs` guards this rule.
4. Write down what happened and which test would have caught it.

## Rules for database changes

- Only add. To remove or rename something, first release a version that no longer uses it, and remove it at least two weeks later. A line `-- release-check: <why it is safe>` in the file is needed then.
- Never change a file that was already released. Write a new one.
- Give the new entry in `_journal.json` a later `when` than the one before, or the live database skips it.

## Practise

Undo one release on staging before the first paying ISP, and after every change to this page. Write down the time it took.

## The hubs

A hub is released separately: first the test hub, then one live hub, then the others. Keep the image of the version before on the hub.
