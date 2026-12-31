# Security incident runbook

Use this when somebody may have entered an account, a server, a router or a hub, or when data may have left NetPort. **[Owner]** marks what only the owner can do. Stay calm and write down the time of every step.

## 1. Contain (first 15 minutes)

Do the line that fits. If unsure, do more rather than less.

| What happened | Do this |
| --- | --- |
| An ISP employee's account | *Staff* → the person → suspend. This ends their sessions. Then a new password and two-step sign-in |
| A NetPort owner's account | **[Owner]** Another owner disables it under *Platform → Team & roles*. Then change its email password |
| A whole ISP | *Platform → Tenants (ISPs)* → suspend. Tell the ISP by phone, not by email |
| A router | Archive it or make new credentials on its page. Close remote access to it from the internet |
| A hub | **[Owner]** Turn the server off at the network level in the hosting dashboard. Do not delete it |
| A payment key | **[Owner]** Change it at the provider first (Safaricom, Paystack…), then save the new one in NetPort |
| A server key | **[Owner]** See *Changing a key* below |
| GitHub, Render, Vercel, domain or email account | **[Owner]** Change the password, end all sessions, check two-step sign-in, members and access keys |

If money or customer data is still leaving and nothing else helps: **[Owner]** suspend `netport-api` in Render. Customers who are online stay online; payments are delayed and must be checked afterwards.

## 2. Keep the evidence

1. Do not delete or rebuild a server, database, account or router.
2. **[Owner]** In Render, download the logs of the affected hours now. They are kept for a limited time.
3. Copy the lines of *Platform → Security* and of the ISP's audit log for the period.
4. **[Owner]** Start one extra backup, and keep it apart from the normal ones ([BACKUP_AND_RESTORE.md](./BACKUP_AND_RESTORE.md)).
5. Keep all of this in a private folder. Never put it in GitHub, a ticket or a chat: the repository is public.

## 3. Measure

Answer in writing: which ISPs, which data, how many people, from when to when, and is it over? "We do not know yet" is a valid answer. Do not guess.

## 4. Decide who must be told

**[Owner]** This is a decision for the owner with a lawyer. Data protection law sets short time limits, so call the lawyer on the first day, before everything is known. Have the lawyer confirm the limits and the texts **now**, before anything happens.

| Who | Prepared text |
| --- | --- |
| The affected ISPs | "On <date> we found <what>. It concerns <which data>. We have <what was done>. You should <one or two steps>. We write again on <date>." |
| The data protection authority | As the lawyer says |
| Customers of an ISP | Normally the ISP tells them. Agree on the text together |
| Payment providers | When a key or a payment is involved |

Say only what is known. Never send customer data or details of the weakness in a message.

## 5. Recover

1. Repair the cause, with a test that fails without the repair.
2. Release it with [RELEASE_AND_ROLLBACK.md](./RELEASE_AND_ROLLBACK.md).
3. Change every key that may have been seen.
4. Wrong money is corrected with new lines, never by changing history.
5. Watch *Platform → Security* and the alerts every day for 7 days.

## 6. Learn

Within a week, write one page without blame: what happened, how it was noticed, what helped, what was slow, and what changes. Name one test or alert that would have caught it earlier.

## Changing a key

**[Owner]** Values are changed in Render → *Environment*. Make each new one with `openssl rand -base64 48` (a 32-byte one for encryption, as below). Save it in the password manager first.

| Key | What happens when it changes |
| --- | --- |
| `JWT_ACCESS_SECRET` | Pages renew their access by themselves. A few people may have to load the page again |
| `TOKEN_HASH_SECRET` | **Do not change it without a developer's plan.** Every router's check-in, every unused voucher, API key and sign-in depends on it, and all stop working at once |
| `DATA_ENCRYPTION_KEY` | **Never just replace it: stored passwords and payment keys would no longer open.** Put the old one in `DATA_ENCRYPTION_KEY_PREVIOUS` first, then `openssl rand -base64 32` as the new one, and test one ISP's payment details. Keep both until every secret has been saved again |
| `HUB_API_TOKEN`, `VPN_RELAY_TOKEN` | Must change on the hubs in the same minute, or customers cannot sign in |
| `APP_DB_PASSWORD` | Takes effect with the next release, which sets it in the database |

## Practise

Twice a year, take one line of the table in step 1 and do steps 1 to 3 on staging. Write down how long it took.
