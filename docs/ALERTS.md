# Alerts: what is watched and who does what

One fault sends one alert, then one message when it is over. **[Owner]** marks what only the owner can do.

## Who is told

| Alert | First person | Second person |
| --- | --- | --- |
| **Critical** (act now) | At once, by email and SMS | After 15 minutes without a confirmation, or on the first try after nobody could be reached |
| **Warning** (look today) | At once | Not told |
| **Solved** / **No longer happening** | Told | Told, if they heard of the fault |

- A critical alert ends with a link. Open it and press **I am on it**; the second person is then not called. Opening the page alone confirms nothing.
- *Solved* means the check is good again. *No longer happening* means only that nothing new came for an hour: cases already reported may still need a person.
- A lost payment is reported each time and is never called solved. A person must deal with it.
- An alert that reached nobody is tried again every five minutes.
- Phone numbers, payment codes, email addresses, passwords and keys are removed before anything is sent or logged.

## What sends an alert

| Alert | Level | First step |
| --- | --- | --- |
| The database does not answer | Critical | Render → database: status, storage, connections |
| Redis does not answer | Critical | Render → Key Value service |
| The background worker has stopped (silent for about 3 minutes) | Critical | Render → logs of the service, then restart it |
| A hub does not answer, or cannot reach NetPort: 1 minute / 2 minutes | Warning / Critical | The hosting company's dashboard of that server |
| A timed job missed one run / two runs | Warning / Critical | Look for the job's name in the worker's logs |
| A background job was given up | Critical for payments and billing, else warning | Look for the job id in the worker's logs |
| Several SMS or emails failed within an hour | Warning | Check the SMS and email providers |
| A payment message could not be processed | Critical | Follow the text of the alert |
| A customer could not be reconnected | Critical | The ISP's Network page, failed commands |
| Many failed M-Pesa prompts | Critical | Safaricom status, then the ISP's M-Pesa details |
| Many failed sign-ins | Critical | [SECURITY_INCIDENT.md](./SECURITY_INCIDENT.md) |
| An ISP's message balance is low | Warning | The ISP tops up |
| SMS stock below what ISPs paid for | Warning | Buy SMS at the cheapest provider |
| SMS stock at one provider below the level you set | Warning | Top up at that provider |
| A provider has not said how many SMS are left for a day | Warning | Look on its website; check its key |
| M-Pesa payment messages not processed for 5 / 10 minutes | Warning / Critical | The job `payments:sweep`, then the worker's logs |
| An ISP has no payments in its busy time for 30 / 60 minutes | Warning / Critical | The M-Pesa status page, then the ISP's failed payments |
| Many routers silent together | Critical | The hubs, then ask an affected ISP about power and internet |
| 10 / 50 in 100 SMS, emails or WhatsApp messages fail | Warning / Critical | The provider's status page and credit |
| More than 1 in 100 requests fail | Critical | The logs. If it began with a release, undo it |
| Database storage or connections at 70% / 85% | Warning / Critical | Render → database |
| NetPort cannot watch everything | Warning | "A check could not run" in the logs |

A timed job gets 5 minutes of patience, a daily one an hour. After a start or an outage the jobs first get 5 minutes to catch up.

### The rules in detail

The last seven lines are checked every 5 minutes, so an alert can come up to 5 minutes later than its limit, and routers up to 10. The checks only read, and a slow one is stopped after 3 seconds. A fault is called solved after two good checks in a row.

- **Payment messages.** A message that NetPort has tried 12 times is reported on its own, as a payment that could not be processed. It then no longer counts here. If this alert was already open, it does not say *Solved*: it closes silently after a day.
- **Busy time of an ISP.** The same half hour (or hour) of the day had at least 10 payments on at least 26 of the last 28 days. Only payments that arrive by themselves count (M-Pesa and card), not cash or imported ones. So a small ISP, a new one in its first four weeks, or one that closes on Sundays never causes this alert, and is not protected by it either. Only a new payment ends it; the end of the busy time does not. More than three ISPs at once are one alert.
- **Routers.** At least three, and a quarter of all (no check-in for 5 minutes) or a quarter of one hub's (no connection for 10 minutes). One silent router is a matter for its ISP, which sees it on its own pages. After 7 days of silence a router counts as gone.
- **Messages.** The last 30 minutes, at least 10 failed. Counted per message, not per try. When nothing was sent, the alert stays open.
- **Requests.** The last 5 minutes, at least 10 server errors, all servers together.

## Settings

Set these on the API **and** on the worker, if it runs separately. **[Owner]** In Render: the service → *Environment*. Never write a name, number or address into the code or these documents.

| Setting | Meaning |
| --- | --- |
| `ALERT_EMAIL_TO` | First person. Several addresses: separate with commas. Empty = alerts are only written to the log |
| `ALERT_SMS_TO` | First person's phone, for example `2547…` |
| `ALERT_SECOND_EMAIL_TO`, `ALERT_SECOND_SMS_TO` | Second person |
| `ALERT_ESCALATE_AFTER_MINUTES` | 15. `0` tells both at once |
| `ALERT_COOLDOWN_SECONDS` | 3600. How long without a new case before a fault without a clear end is over |
| `ALERT_SECURITY_BURST_*`, `ALERT_STK_FAILURE_*` | How many cases, in how many seconds, count as a fault |
| `DATABASE_STORAGE_GB` | Storage of the database plan in GB. Empty = storage is not watched. Change it together with the plan |
| `ERROR_REPORT_URL` | Empty = off. Address that receives error reports as JSON: kind of error, place in the code, ISP id, request id, time. Nothing else is ever sent. Which service receives them, and that ISP ids may go there, is the owner's decision |

What was already told is kept in Redis, so a restart does not repeat it. Without Redis, each server remembers for itself.

## The outside monitor

NetPort cannot report its own end. A monitor at another company must do that, and must alert **by a way that does not use NetPort, Render or NetPort's SMS company**.

`GET /ready` answers within about 2 seconds:

- `200` when the database, Redis and the worker all work.
- `503` when one does not. The answer names only which of the three.

`/health` only says that the server runs. Render uses it to accept a release. Do not point the monitor at it.

**[Owner]** Steps:

1. Open an account with an uptime monitor and turn on two-step sign-in.
2. Add a check of `https://<API address>/ready`, every minute, time limit 10 seconds, expecting status 200.
3. Alert after two failures in a row, by phone call, SMS or app message, to both people.
4. Add the daily check-in for the backup ([BACKUP_AND_RESTORE.md](./BACKUP_AND_RESTORE.md)): alert after 26 hours without one.

## Proving that alerts arrive

On staging, never on the live service. Write down the date and who received what.

While the worker runs inside the API (`RUN_WORKERS_IN_WEB=true`, as on the live pilot), it stops only together with the API, and then only the outside monitor can tell. For the worker tests, set it to `false` on staging and add a background worker (`node scripts/app-db-role.js run dist/worker.js`, same settings).

| Do this on staging | Expected |
| --- | --- |
| Suspend the worker | `/ready` gives 503 after about 90 seconds, a critical alert after 3 to 4 minutes; the second person after 15 more |
| Start it again | One *Solved* message to each |
| Suspend the Key Value service | A critical alert after about a minute |
| Suspend the API | Only the outside monitor alerts, within 3 minutes |
| Use a wrong mail password, then suspend the worker | "Failed to send alert email" in the log; after the password is right again, the alert arrives within 5 minutes |

Staging sends only to the people in `STAGING_ALLOWED_RECIPIENTS`, so put both there.

## Every week

Look at the alerts nobody acted on. Change the limit, or remove the alert. An alert that is always ignored hides a real one.

## Not watched yet

- The database's processor load, and the days until a hosting plan ends: only the hosting company knows them. Look at the Render dashboard every week.
- Forged payment messages by number, usage records waiting on a hub, and sign-ins from new devices.
- Paystack messages that wait: NetPort does not store them before processing. When one fails, Paystack sends it again.
- Which hub a router with an older hub version uses: such a hub does not report its routers. They are still part of "a quarter of all routers".
