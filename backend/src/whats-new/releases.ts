/**
 * Release notes shown in the product ("What's new"). Newest first. Write for ISP staff: what they
 * can do now, where to find it. `impact` puts a banner in the console until someone reads it: use
 * it only when money or routers behave differently.
 */
export interface ReleaseNote {
  id: string;
  /** When it went live, with time: anything newer than someone's last look is marked new. */
  date: string;
  title: string;
  audience: 'isp' | 'platform';
  impact?: 'money' | 'routers';
  items: { text: string; link?: string }[];
}

export const RELEASES: ReleaseNote[] = [
  {
    // For NetPort only: ISPs hear of it when the owner opens it for them.
    id: '2027-01-tax-invoices-netport',
    date: '2027-01-04T09:00:00+03:00',
    title: 'Tax invoices (eTIMS), hidden until you open them',
    audience: 'platform',
    items: [
      { text: 'KRA tax invoices for each payment are built in. No ISP or customer can see them, and nothing is sent.', link: '/platform/tax' },
      { text: 'Open them step by step: practice, NetPort itself, the ISPs you choose, then everyone. Each step shows what must be ready first.', link: '/platform/tax' },
      { text: 'You check the first real invoice of every seller yourself, and one button stops all sending.', link: '/platform/tax' },
    ],
  },
  {
    id: '2027-01-daily-work',
    date: '2027-01-03T18:00:00+03:00',
    title: 'Change many customers at once, moving house, and finer permissions',
    audience: 'isp',
    items: [
      { text: 'Change up to 500 customers in one go: package, area, expiry date, suspend, reactivate or a message. You see every change first and can undo it for 24 hours.', link: '/admin/customers/changes' },
      { text: 'Customers can ask in the app to move their internet to a new home. You say if you cover it and for what fee, then book the visit.', link: '/admin/requests?stage=moves' },
      { text: 'If a customer cancels a move, the fee goes back to their credit. You choose how much: all of it at the start.', link: '/admin/settings?tab=rules' },
      { text: 'Settings are now five permissions, so someone can change your logo without reaching your payment accounts. Your roles keep what they had.', link: '/admin/roles' },
    ],
  },
  {
    id: '2027-01-daily-work-netport',
    date: '2027-01-03T18:00:00+03:00',
    title: 'Demo ISPs, problems and the AI switch',
    audience: 'platform',
    items: [
      { text: 'Mark an ISP as a demo: it sends no real messages, gets no bills and stays out of your numbers.', link: '/platform/tenants' },
      { text: 'The Problems tab on an ISP shows what is wrong there now and what to do.', link: '/platform/tenants' },
      { text: 'One switch stops all AI for every ISP. Waiting chats go to a person.', link: '/platform/assistant' },
    ],
  },
  {
    id: '2027-01-guides-and-policies',
    date: '2027-01-03T09:00:00+03:00',
    title: 'A guide beside every setting, and ready policies',
    audience: 'isp',
    items: [
      { text: 'Press How this works beside any setting: what it does, how to set it up, how to test it and what customers see.', link: '/admin/settings' },
      { text: 'Ready drafts for your terms, privacy, refunds, complaints and outage credit. Fill in your details, then publish.', link: '/admin/settings?tab=app' },
      { text: 'Legal hold on a customer: keeps everything about them during a dispute, until you end it.', link: '/admin/docs/legal-hold' },
      { text: 'New accounts see seven steps on Overview, from your logo to a test payment.', link: '/admin' },
    ],
  },
  {
    id: '2027-01-records-and-policies-netport',
    date: '2027-01-03T09:00:00+03:00',
    title: 'Policies & records',
    audience: 'platform',
    items: [
      { text: 'Drafts for the lawyer, emails to ISPs before new wording applies, how long records are kept, and legal holds.', link: '/platform/records' },
      { text: 'Removing old tickets, sent-message records and activity logs is off until you switch it on.', link: '/platform/records' },
    ],
  },
  {
    id: '2027-01-safer-sign-in',
    date: '2027-01-02T18:00:00+03:00',
    title: 'Safer sign-in',
    audience: 'isp',
    items: [
      { text: 'Owners set up two-step sign-in when they next sign in. Staff who export data, see saved passwords or control routers need it too, within 3 days.', link: '/admin/security' },
      { text: 'New staff passwords need 15 characters, or 12 with two-step sign-in. Three or four plain words work well. Your password today keeps working.' },
      { text: 'Passwords known from data leaks are refused, for staff and customers.' },
      { text: 'Someone guessing your password can no longer lock you out. You get an email when it happens, and after every change to how you sign in.' },
    ],
  },
  {
    id: '2027-01-pay-methods',
    date: '2027-01-02T13:00:00+03:00',
    title: 'See exactly how customers can pay, and no email needed for Paystack',
    audience: 'isp',
    items: [
      { text: 'What customers see lists every way to pay that shows now, and why the others do not.', link: '/admin/settings?tab=payments' },
      { text: 'Paystack is set up once, with two switches: the M-Pesa prompt on the phone and the card page. It works beside your Paybill.', link: '/admin/settings?tab=payments' },
      { text: 'Customers without an email can pay with Paystack and every other provider. They are never asked for one.' },
      { text: 'If a provider stops working, customers see your other ways to pay and you get an email.' },
      { text: 'Your speed test link shows on Home and on My router in the customer app.', link: '/admin/settings' },
    ],
  },
  {
    id: '2027-01-money-control',
    date: '2027-01-02T12:00:00+03:00',
    title: 'Large credits need a second person, and every payment shows its steps',
    audience: 'isp',
    impact: 'money',
    items: [
      { text: 'One person can add up to KES 5,000 of credit a day alone, and take off as much. More waits under Approvals until someone else approves it. The owner can change the amount.', link: '/admin/approvals' },
      { text: 'Press Steps next to a payment to see when it was received, matched and credited, if the internet came on, and what to do when it stopped. Customers see the same in their app.', link: '/admin/payments' },
      { text: 'Customer statements now list what came in, what was paid from it and the balance after each.' },
      { text: 'Money records are never changed or deleted. A mistake is corrected with a new line.' },
      { text: 'Owners can close their NetPort account under Plan & billing. It ends with the billing month and can be cancelled until then.', link: '/admin/billing' },
    ],
  },
  {
    id: '2027-01-money-rules',
    date: '2027-01-02T11:00:00+03:00',
    title: 'Full price before internet starts, friend rewards after 14 days, one offer a day',
    audience: 'isp',
    impact: 'money',
    items: [
      { text: 'Internet starts or renews only when the full price of the package is covered. A smaller payment stays on the customer’s account, and they see and get an SMS with what is left to pay.' },
      { text: 'A friend reward is given 14 days after the friend’s first full payment. If that payment is fully returned, the reward is cancelled. Anything already used is shown to you as “to recover”.', link: '/admin/referrals' },
      { text: 'A customer gets at most one offer a day. When you write a message, choose Offer or Service notice, and see who is left out and why before you send.', link: '/admin/broadcasts' },
    ],
  },
  {
    id: '2027-01-reminders',
    date: '2027-01-02T10:30:00+03:00',
    title: 'You choose when customers are reminded, and nobody is woken at night',
    audience: 'isp',
    items: [
      { text: 'Pick the days: 7, 5, 3, 2 or 1 day before the package ends, the same day, and 1 or 3 days after. Until you change them, the days stay as they were.', link: '/admin/settings?tab=messages' },
      { text: 'Reminders and offers now wait during quiet hours, 20:00 to 07:00 unless you change them. Codes, receipts and outage news are still sent at once.', link: '/admin/settings?tab=messages' },
      { text: 'The same page shows about how many reminders go out in the next 24 hours and what they cost.', link: '/admin/settings?tab=messages' },
      { text: 'Customers in an outage are not asked to pay until it is over. They get one message when it starts and one when it is fixed. To send an update, save a new expected time and press Tell affected customers.', link: '/admin/incidents' },
      { text: 'Jobs shows a number when a customer asks for another visit time, and a technician is told when a visit is taken away.', link: '/admin/jobs' },
    ],
  },
  {
    id: '2027-01-daily-operations',
    date: '2027-01-02T10:00:00+03:00',
    title: 'Visit calendar, equipment to collect, and "Why am I offline?"',
    audience: 'isp',
    items: [
      { text: 'See the visits of every technician by day or week, with a warning when two are at the same time. Move a visit, or mark it missed and book it again.', link: '/admin/jobs' },
      { text: 'Customers can ask for another visit time in their app. You accept or decline.', link: '/admin/jobs' },
      { text: 'When a customer leaves with your router or ONU, it appears under To collect. Book a visit, or mark it collected, lost or written off. Nobody is charged by itself.', link: '/admin/equipment?tab=collect' },
      { text: 'Customers see why they are offline in their app, with one thing to do. You see the same answer on the customer page.' },
    ],
  },
  {
    id: '2027-01-business',
    date: '2027-01-02T10:00:00+03:00',
    title: 'Business page',
    audience: 'platform',
    items: [{ text: 'Monthly income split into new, grown, shrunk and lost, where new ISPs stop, income against cost, unpaid bills by age and income by month of joining.', link: '/platform/business' }],
  },
  {
    id: '2027-01-message-balance',
    date: '2027-01-02T09:00:00+03:00',
    title: 'Your message balance is now in shillings',
    audience: 'isp',
    impact: 'money',
    items: [
      { text: 'Messages through NetPort are paid from a balance in shillings. Your SMS credits became money at your own price, rounded up: 1,998 SMS at KES 0.60 are now KES 1,198.80. Each SMS of up to 160 characters takes its price from it.', link: '/admin/billing/sms' },
      { text: 'New page: Messages, Sent messages. See every SMS and email, whether it arrived and why not, and send it again to one customer or to many. The cost is shown first.', link: '/admin/messages' },
      { text: 'Sign-in codes and password resets still go out when the balance is empty, up to KES 20 below zero. Your next top-up pays that back.' },
      { text: 'Choose when we warn you that messages run low: a first level and an urgent one, in shillings, by email to the owner and the staff you pick. Before a big send you see if it would take you below a level.', link: '/admin/messages?tab=settings' },
      { text: 'When the SMS company does not answer, a message shows "Not sure" and is not sent twice by itself.' },
    ],
  },
  {
    id: '2027-01-sign-in',
    date: '2027-01-01T10:00:00+03:00',
    title: 'Private notes on tickets, and automatic sign-out',
    audience: 'isp',
    items: [
      { text: 'Write a private note on a ticket that only staff can see. Choose Private note instead of Reply to customer. Comments from before stay visible to the customer.', link: '/admin/tickets' },
      { text: 'After 30 minutes without use you are signed out, with a warning one minute before. You return to the same page when you sign in again. Everyone signs in again at least once a day.' },
      { text: 'Customers can now see the devices they are signed in on, and sign them out, in their app.' },
      { text: 'Customers you suspend for not paying can now sign in, only to see what they owe, pay and write to you. Customers suspended for any other reason cannot sign in.' },
    ],
  },
  {
    id: '2027-01-statements',
    date: '2027-01-01T09:00:00+03:00',
    title: 'Upload your M-Pesa statement, and see what is missing',
    audience: 'isp',
    impact: 'money',
    items: [
      { text: 'Choose the Excel or CSV file from the M-Pesa portal or your bank instead of pasting it. You see what every line will do before anything changes.', link: '/admin/payments?tab=statements' },
      { text: 'Every import is kept, with who did it. Differences shows payments that are only in NetPort or only in the statement, and a wrong file can be undone with a second person.', link: '/admin/payments?tab=statements' },
      { text: 'If Safaricom approves it for your Paybill or Till, NetPort can ask M-Pesa for payments it was not told about.', link: '/admin/settings?tab=payments' },
      { text: 'Importing needs the new permission "Import statements". Approving a payment or a refund now asks you to confirm it is you.', link: '/admin/roles' },
    ],
  },
  {
    id: '2026-12-new-requests',
    date: '2026-12-31T12:00:00+03:00',
    title: 'New requests: from a friend\'s invite to a paid connection',
    audience: 'isp',
    items: [
      { text: 'People who want to be connected now ask on your own page, with an invite or without one. They wait for you under Customers, New requests: call them, check coverage and book the visit. Booking adds the customer and the installation job in one step.', link: '/admin/requests' },
      { text: 'When the technician finishes and the customer confirms, the M-Pesa prompt goes to the customer\'s phone by itself, once. Their private page lets them try again, use another number or pay another way you accept. The internet package starts only when the full price is paid.' },
      { text: 'You choose: ask for payment after the visit, or before it. Paid days that pass while someone waits for the visit are given back, up to 60 days.', link: '/admin/settings' },
      { text: 'A customer\'s invite link now works for every friend they send it to, not only the first one.', link: '/admin/referrals' },
      { text: 'The first page of the console is called Overview again (it was "Today").', link: '/admin' },
    ],
  },
  {
    id: '2026-12-help-manual',
    date: '2026-12-23T18:00:00+03:00',
    title: 'Help & guides is now a full manual',
    audience: 'isp',
    items: [
      { text: 'Step-by-step guides for every part of NetPort, grouped by topic, with a search box and a "Problems and fixes" list for when something goes wrong.', link: '/admin/docs/getting-started' },
      { text: 'Each guide has a button that opens the page it is about, and a link to tell us if a guide is out of date.' },
    ],
  },
  {
    id: '2026-12-live-console-locations',
    date: '2026-12-23T16:00:00+03:00',
    title: 'Live console, clearer badges, home locations for technicians, referral wait you choose',
    audience: 'isp',
    items: [
      { text: 'The console updates by itself: new tickets, chats, payments to approve, outages and jobs appear without refreshing the page.' },
      { text: 'Menu counts are now right: a menu shows the total of its pages (Support for tickets, Messages for chats), and each ticket waiting for you is marked "New" or "Customer updated it" until someone assigns it, replies or changes its status.', link: '/admin/tickets' },
      { text: 'Ask a customer for their home location from a ticket, a field job or their page. They get a notice and an SMS with a link, and the ticket lights up again when they share it.' },
      { text: 'New permission "See home locations": give it to the roles that need exact homes. A technician also sees the home, with directions, while they are assigned a job or ticket for that customer.', link: '/admin/roles' },
      { text: 'Customers now show on the network map by default; click one for their page and directions.', link: '/admin/network-map' },
      { text: 'Referrals: you choose how many days someone must be a customer before inviting friends (0 = straight away). It no longer waits 30 days.', link: '/admin/referrals' },
      { text: 'The assistant can offer customers buttons to tap (for example "No internet" or "Pay my bill") instead of asking them to type.', link: '/admin/assistant' },
    ],
  },
  {
    id: '2026-12-netport-account-pause-ipam-whatsapp',
    date: '2026-12-23T12:00:00+03:00',
    title: 'Clearer menu, pause plans, IP addresses, WhatsApp menu and notices, your data',
    audience: 'isp',
    items: [
      { text: 'The menu now keeps your own business apart from your NetPort account. Settings is only your own setup; your NetPort bill, SMS & AI credits, ideas for NetPort and help sit together at the bottom under Your NetPort account. Overview is now called Today.' },
      { text: 'Pin the pages you use most: hover a menu link and click the star. Up to 6, and they follow you to any device.' },
      { text: 'Customers can pause their plan for a holiday and keep the days they paid for, restart their router, and test their speed. Each is off until you turn it on; staff can always pause from the customer page.', link: '/admin/settings' },
      { text: 'Network → IP addresses: your address blocks, who has which static IP, the next free one, and warnings for duplicates.', link: '/admin/ip-addresses' },
      { text: 'Record a customer\'s ID document. The number is stored encrypted, only the last 4 show, and seeing the whole number is logged.' },
      { text: 'WhatsApp welcome menu: customers who say "hi" get buttons. Fixed replies and "talk to a person" use no AI credit.', link: '/admin/assistant' },
      { text: 'Receipts and reminders on WhatsApp first, SMS only as the fallback: get each notice approved by Meta once from Message templates.', link: '/admin/templates' },
      { text: 'Download all your data as spreadsheets, and bring back customers, packages, promo codes or campaigns deleted by mistake (customers within 30 days).', link: '/admin/data' },
      { text: 'Pay NetPort 3, 6 or 12 months ahead and save (12 months for the price of 10). Send us ideas or report a problem from Ideas for NetPort; we reply there and by email.', link: '/admin/billing' },
    ],
  },
  {
    id: '2026-12-platform-roles-insights',
    date: '2026-12-23T12:00:00+03:00',
    title: 'Team roles, ISP diagnostics, money view, deals with an end date, ISP feedback',
    audience: 'platform',
    items: [
      { text: 'Invite colleagues as Finance, Support or Read-only instead of full owners; only owners change the team, prices and providers.', link: '/platform/team' },
      { text: 'Each ISP has a Diagnose button (failed SMS, payments, callbacks, router commands, assistant errors, routers offline) and an owner-only full export.', link: '/platform/tenants' },
      { text: 'The overview shows credits sold but not yet used, cash by month and sign-ups to paying.' },
      { text: 'An agreed price can end on a date, and can carry a private plan name and terms the ISP sees.', link: '/platform/tenants' },
      { text: 'Ideas and problems from ISPs land in ISP feedback; replying emails the person who wrote it.', link: '/platform/feedback' },
    ],
  },
  {
    id: '2026-12-credits-whatsapp-providers',
    date: '2026-12-23T09:00:00+03:00',
    title: 'Cheaper SMS, buy assistant credit yourself, WhatsApp through 360dialog or Twilio',
    audience: 'isp',
    impact: 'money',
    items: [
      { text: 'SMS through NetPort now cost KES 0.60 instead of KES 1. Top up KES 1,000 or more for 3% extra SMS, 5,000 for 6%, 10,000 for 10%. If one of our SMS providers is down, messages go through the next one automatically.', link: '/admin/billing/sms' },
      { text: 'Buy assistant credit yourself with M-Pesa, card or bank. It is added as soon as the payment is confirmed. KES 2,000 or more gets 2% extra, 5,000 gets 5%, 10,000 gets 8%.', link: '/admin/assistant' },
      { text: 'Connect WhatsApp through 360dialog or Twilio if your number is already there, as well as directly with Meta.', link: '/admin/assistant' },
      { text: 'When a customer says "I paid but it didn\'t reflect", the assistant checks the M-Pesa code, asks M-Pesa again about prompts still waiting, finds payments sent with a wrong account number, and files the rest for your team with a ticket. The customer gets an SMS when it is credited.' },
      { text: 'Uploaded logos now show as a picture in settings, and are no longer lost when NetPort updates.', link: '/admin/settings' },
    ],
  },
  {
    id: '2026-12-payment-methods-push',
    date: '2026-12-23T01:00:00+03:00',
    title: 'More ways to get paid, phone notifications, fairer ratings',
    audience: 'isp',
    items: [
      { text: 'Online payments: connect Paystack, Flutterwave, Pesapal, PayPal, Stripe or DPO Pay with your own keys, and customers can pay by card, mobile money, PayPal and more. Each payment is credited as soon as the provider confirms it.', link: '/admin/settings' },
      { text: 'Other ways to pay: add Airtel Money, T-Kash, bank paybills, PesaLink, Wise, Sendwave, WorldRemit, Western Union, USDT, cash at your office and more. Customers see the details and send you their transaction code to approve.', link: '/admin/settings' },
      { text: 'Customers can turn on phone notifications in the app. Payments, outages and support replies reach their phone even when the app is closed, and the bell shows how many are unread.' },
      { text: 'Team ratings are harder to fake: each customer has one vote per person, only ratings from customers that person really served count, and ratings given on the spot are marked.', link: '/admin/analytics/team' },
      { text: 'Developer API: create customers and record payments through /v1.', link: '/admin/developers' },
    ],
  },
  {
    id: '2026-12-developer-api',
    date: '2026-12-22T22:30:00+03:00',
    title: 'Developer API and webhooks',
    audience: 'isp',
    items: [
      { text: 'Connect your own systems: create API keys that can read customers, packages, payments, invoices and tickets, update customer details and open tickets. Each key gets only the permissions you tick.', link: '/admin/developers' },
      { text: 'Webhooks tell your systems the moment a payment comes in, a customer is added, changed, suspended or reactivated, or a ticket is opened or resolved. They are signed, retried for 3 days, and every delivery is logged.', link: '/admin/developers' },
    ],
  },
  {
    id: '2026-12-invoices-vat-terms',
    date: '2026-12-22T21:15:00+03:00',
    title: 'Invoices and quotes, expenses, VAT, your fonts and your terms',
    audience: 'isp',
    items: [
      { text: 'Write invoices and quotes for installations, equipment or corporate links, print or save them as PDF, and turn an accepted quote into an invoice.', link: '/admin/invoices' },
      { text: 'Expenses & VAT: what you paid NetPort for your plan and SMS, plus the costs you record, by period and category, with CSV export for your accountant.', link: '/admin/expenses' },
      { text: 'VAT-registered? Turn on VAT with your KRA PIN: invoices show it, and the page adds up VAT on sales against VAT on purchases.', link: '/admin/expenses' },
      { text: 'Choose fonts for headings and text in your customer portal and app.', link: '/admin/settings?tab=brand' },
      { text: 'Write your own terms of service and privacy policy, and ask customers to accept them before using the app.', link: '/admin/settings?tab=app' },
      { text: 'Team performance is now a table you can search, sort (top performers, best rated, most installs and more) and export, with details for each person.', link: '/admin/analytics/team' },
    ],
  },
  {
    id: '2026-12-locations-staff-numbers',
    date: '2026-12-22T20:35:00+03:00',
    title: 'Customers on the map, problem areas, staff numbers and more SMS gateways',
    audience: 'isp',
    items: [
      { text: "Customer homes on the fibre map, green when online and red when offline. The location is saved when a technician checks in at an install, or a customer shares it from the app.", link: '/admin/network-map' },
      { text: 'Problem areas: customers offline together, grouped by splitter or neighbourhood, with recent tickets, so one outage is one job.', link: '/admin/network-map' },
      { text: 'Every staff member has a staff number. Add field members by name only (no sign-in); customers find them by name or number to rate them.', link: '/admin/staff' },
      { text: 'New SMS gateways: Texin, TalkSasa, MobileSasa, SMS Leopard, Mobitech and HostPinnacle.', link: '/admin/settings?tab=messages' },
      { text: 'Activity log: filter by the last hour, today, yesterday, 7, 30 or 90 days, or your own dates.', link: '/admin/audit' },
    ],
  },
  {
    id: '2026-12-billing-menu',
    date: '2026-12-18T21:00:00+03:00',
    title: 'Billing menu: start your plan, top up SMS by amount',
    audience: 'isp',
    impact: 'money',
    items: [
      { text: 'New Billing section in the menu: Plan & payments, and SMS credits.', link: '/admin/billing' },
      { text: 'Pick a plan and pay for it on the spot by M-Pesa prompt, card or bank. The first month is paid in advance and taken off your next bills.', link: '/admin/billing' },
      { text: 'Top up SMS by typing an amount in shillings.', link: '/admin/billing/sms' },
      { text: 'Receipt codes are only asked for when a payment does not show by itself, or when you paid by Paybill, Till or bank.' },
      { text: 'Inbox, Send a message and Message templates are together under Messages. Marketing keeps campaigns, promo codes and referrals.' },
      { text: 'Removing a router now asks you to confirm by typing its name, and to move its customers to another router first.', link: '/admin/network' },
    ],
  },
  {
    id: '2026-12-reports-team',
    date: '2026-12-18T18:00:00+03:00',
    title: 'Reports for any dates, team performance and a tidier menu',
    audience: 'isp',
    items: [
      { text: 'The menu is grouped into sections: Customers, Money, Support, Network, Hotspot, Marketing, Reports, Team and Settings.' },
      { text: 'Business report: money, customers, support and outages for today, this week, this month or your own dates, compared with the period before. Filter by site or package, download CSV, or ask AI for a summary.', link: '/admin/analytics' },
      { text: 'Team performance: tickets resolved, installs and repairs, and customer ratings for each staff member, with a standout for the period.', link: '/admin/analytics/team' },
      { text: 'Every staff member now has a review code customers can use in the app to rate them. Finished field visits ask the customer for a rating too.', link: '/admin/staff' },
      { text: 'Agent sales: vouchers given, used, unsold and paid in, per agent and package.', link: '/admin/resellers/sales' },
    ],
  },
  {
    id: '2026-12-network-ai',
    date: '2026-12-18T18:00:00+03:00',
    title: 'Fibre map, equipment, and teach your assistant from your website',
    audience: 'isp',
    items: [
      { text: 'Network & fibre map: draw cable runs, splitters, poles and towers, and see sites and customers on one map.', link: '/admin/network-map' },
      { text: 'Customer devices and an equipment stock book, so you know where every router and ONU is.', link: '/admin/equipment' },
      { text: 'Give the assistant your website pages, price list documents or typed answers, and it answers from them. You can also use your own ChatGPT, Gemini, Grok, DeepSeek, Mistral or OpenRouter key.', link: '/admin/assistant' },
      { text: 'Pay your NetPort bill by card, M-Pesa or bank on Paystack, straight from Billing → Plan & payments.', link: '/admin/billing' },
    ],
  },
  {
    id: '2026-12-prices',
    date: '2026-12-18T08:00:00+03:00',
    title: 'New plan prices and an install button for your website',
    audience: 'isp',
    impact: 'money',
    items: [
      { text: 'Plans are now priced per active home customer plus a small percentage of hotspot sales, with a monthly minimum. Billing shows this month so far. A rate we agreed with you stays the same.', link: '/admin/billing' },
      { text: 'Put an install-app button or banner on your own website: pick what it is built with and copy the code.', link: '/admin/settings?tab=app' },
    ],
  },
  {
    id: '2026-12-platform-prices',
    date: '2026-12-18T08:00:00+03:00',
    title: 'Plans charge per home customer plus a share of hotspot sales',
    audience: 'platform',
    impact: 'money',
    items: [{ text: 'Starter, Growth and Pro have new prices, minimums and volume rates. Check them before the next month-end invoices.', link: '/platform/plans' }],
  },
  {
    id: '2026-12-survival',
    date: '2026-12-17T18:00:00+03:00',
    title: 'Customers stay online when NetPort can’t be reached',
    audience: 'isp',
    impact: 'routers',
    items: [
      { text: 'Routers can connect to two NetPort hubs. If one goes down, logins carry on through the other.', link: '/admin/routers' },
      { text: 'If no hub answers for 3 minutes, the router lets in paid-up customers from a list it saved earlier. It goes back to normal by itself.' },
      { text: 'To switch this on for a router you already have, open it under Routers, get a new setup command and run it once.', link: '/admin/docs/routers-when-offline' },
    ],
  },
  {
    id: '2026-12-control',
    date: '2026-12-17T18:00:00+03:00',
    title: 'Support access, status page and plan limits',
    audience: 'isp',
    items: [
      { text: 'NetPort support can only open your console when the owner allows it, for a time you choose. Everything they look at is in your audit log.', link: '/admin/security' },
      { text: 'A public status page for your customers: your sites, open outages and history. It is off until you turn it on in Settings.', link: '/admin/settings?tab=app' },
      { text: 'Billing now shows how close you are to your plan’s limits. Payments and reconnects are never blocked.', link: '/admin/billing' },
      { text: 'Using your own Anthropic key for the assistant? Your monthly and per-chat caps now apply to it too.', link: '/admin/assistant' },
    ],
  },
  {
    id: '2026-12-assistant',
    date: '2026-12-16T18:00:00+03:00',
    title: 'Support assistant, WhatsApp and data usage',
    audience: 'isp',
    items: [
      { text: 'An assistant that answers customers in the app and on WhatsApp, and hands over to your team.', link: '/admin/assistant' },
      { text: 'Customers can see their data usage and download a statement.' },
      { text: 'Your own Android app, built with your name and logo.', link: '/admin/settings?tab=app' },
    ],
  },
  {
    id: '2026-12-platform-ops',
    date: '2026-12-17T18:00:00+03:00',
    title: 'Month-end invoices, ISP health and support access',
    audience: 'platform',
    impact: 'money',
    items: [
      { text: 'Month-end invoices are created automatically and wait for your approval. You can switch to sending them straight away.', link: '/platform/billing' },
      { text: 'Each ISP has a health score, with an email when one turns red.', link: '/platform/health' },
      { text: 'Plans have real limits and features, with exceptions per ISP.', link: '/platform/plans' },
      { text: 'Post notices to the NetPort status page.', link: '/platform/status' },
    ],
  },
];

export const releasesFor = (audience: ReleaseNote['audience']) =>
  RELEASES.filter((r) => r.audience === audience).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));

export const isNew = (n: ReleaseNote, seenAt: Date) => Date.parse(n.date) > seenAt.getTime();
