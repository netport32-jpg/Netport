/**
 * Help & guides: the ISP's manual (admin console) and NetPort's own onboarding notes (platform console).
 *
 * Write for an ISP owner or their staff, not for developers: menu paths exactly as the sidebar names them
 * (Section → Page), numbered steps for anything done in order, and a "Problems and fixes" list for what
 * goes wrong in real life. Guides with audience "owner" are for NetPort's own team and never show to ISPs.
 * Subscriber help is separate and only points at the ISP's own contacts.
 */

import { SETTINGS_DOC_GUIDES } from "./settings-docs";

export type DocAudience = "admin" | "platform";

export type DocChapter = "start" | "money" | "network" | "customers" | "support" | "growth" | "team" | "settings" | "netport" | "owner";

export const DOC_CHAPTERS: { id: DocChapter; title: string; blurb: string }[] = [
  { id: "start", title: "Getting started", blurb: "Your first week, in order." },
  { id: "money", title: "Payments and money", blurb: "M-Pesa, payments that need a person, refunds and credits." },
  { id: "network", title: "Routers and network", blurb: "Connecting MikroTiks, outages, the map and equipment." },
  { id: "customers", title: "Customers and packages", blurb: "Importing, the customer app, home locations and your data." },
  { id: "support", title: "Support", blurb: "Tickets, field jobs, the inbox, WhatsApp and the assistant." },
  { id: "growth", title: "Selling more", blurb: "Hotspot, agents, referrals, campaigns and messages." },
  { id: "team", title: "Your team", blurb: "Roles, permissions, reports and reviews." },
  { id: "settings", title: "Settings, one by one", blurb: "What each setting does, how to test it and who can change it." },
  { id: "netport", title: "Your NetPort account", blurb: "Your plan, paying NetPort, credits and asking us for help." },
  { id: "owner", title: "For the NetPort team", blurb: "Onboarding ISPs. Not shown to ISPs." },
];

export interface DocSection {
  heading: string;
  /** One or two sentences before the list. */
  intro?: string;
  /** Things to do in order. Shown numbered. */
  steps?: string[];
  /** Facts and rules, in no particular order. */
  points?: string[];
  tip?: string;
  /** Something that costs money, cuts customers off or can't be undone. */
  warn?: string;
}

export interface DocGuide {
  slug: string;
  title: string;
  summary: string;
  chapter: DocChapter;
  /** "owner" guides show only in the NetPort platform console. */
  audience?: "isp" | "owner";
  /** Approx minutes to read and do. */
  minutes: number;
  /** Last time someone checked this guide against the product (YYYY-MM-DD). */
  updated: string;
  /** The console page the guide is about, for an "Open it" button. */
  where?: { label: string; to: string };
  sections: DocSection[];
  /** Real problems and what to do about them. */
  fixes?: { problem: string; fix: string }[];
}

const D = "2026-12-23";

export const ISP_DOC_GUIDES: DocGuide[] = [
  ...SETTINGS_DOC_GUIDES,
  // ------------------------------------------------------------------ getting started
  {
    slug: "getting-started",
    title: "Your first week on NetPort",
    summary: "The order that gets you from a new account to customers paying and coming back online by themselves.",
    chapter: "start",
    minutes: 15,
    updated: D,
    where: { label: "Open Business settings", to: "/admin/settings" },
    sections: [
      {
        heading: "Day 1: make it yours",
        steps: [
          "Settings → Business settings → Brand identity: add your logo (PNG, JPEG or WebP, up to 2 MB; we resize it for you), colour and the name customers know you by.",
          "In Support contacts, add the phone and WhatsApp number your customers should use. They appear in the customer app.",
          "Finance → Packages: create your packages (for example Home 10 Mbps, KES 2,000 for 30 days). Add hotspot packages too if you sell Wi-Fi time.",
        ],
      },
      {
        heading: "Day 1–2: connect one router",
        steps: [
          "Network → Routers & sites → Set up a router. Give it a name and a site, and say whether it serves home lines (PPPoE), hotspot, or both.",
          "Open the router in Winbox or WebFig, click New Terminal, paste the line NetPort gives you and press Enter.",
          "Stay on the NetPort page: the checks turn green as the router connects. It takes a few minutes.",
        ],
        tip: "Start with one router. Your other routers keep working exactly as before until you're ready to move them.",
      },
      {
        heading: "Day 2–3: bring your customers",
        steps: [
          "Customers → Import customers. Drop in your Excel or CSV file, match its columns to NetPort's fields once, check the preview and import.",
          "Or let NetPort read the PPPoE and hotspot users already on your router (see “Moving from another system”).",
          "Open two or three customers and check their package and paid-until date look right.",
        ],
      },
      {
        heading: "Day 3–5: switch on payments",
        steps: [
          "Settings → Business settings → M-Pesa collection accounts: add your Paybill or Till and its Daraja keys.",
          "Pay KES 10 into your Paybill from a staff phone using a test customer's account number.",
          "Within a minute the payment appears under Finance → Payments, the customer's date moves forward and they get the SMS.",
        ],
        warn: "Customers' money always goes to your own Paybill or Till. NetPort never holds it, and never asks for your M-Pesa PIN.",
      },
      {
        heading: "Day 5–7: invite your team and tell customers",
        steps: [
          "Team → Staff → Invite staff member. Give each person the role that matches their job (see “Staff, roles and permissions”).",
          "Settings → Business settings → Your app and your website: copy your app link to share, and an install button for your own website.",
          "Messages → Send a message: tell customers about the app and how to pay.",
        ],
      },
    ],
    fixes: [
      { problem: "The router checks stay grey.", fix: "Make sure the router has internet, that you pasted the whole line, and that the command hadn't expired (each one works once, for a limited time). Press Re-run setup command to get a fresh one." },
      { problem: "The test payment didn't show up.", fix: "Wait two minutes. Then check the Unmatched payments tab under Finance → Payments: if the account number didn't match a customer, it waits there for you to match it." },
    ],
  },
  {
    slug: "moving-from-another-system",
    title: "Moving from another system",
    summary: "Bring customers, balances and past payments across without cutting anyone off.",
    chapter: "start",
    minutes: 15,
    updated: D,
    where: { label: "Open Import customers", to: "/admin/customers/import" },
    sections: [
      {
        heading: "Import from a spreadsheet",
        steps: [
          "Customers → Import customers. Choose what you are importing: customers first, then past payments if you want them.",
          "Drop in an Excel (.xlsx) or CSV file, up to 10,000 rows, with column names in the first row. The file is read in your browser.",
          "Match each NetPort field to a column in your file, or choose Not in my file. Pick how your dates are written (31/12/2026 or 12/31/2026).",
          "Check the first rows and the Problems list. Rows with problems are left out; fix them in your file and import it again. Rows already imported are skipped.",
        ],
        points: [
          "Phone numbers are read the way Kenyans write them: 07…, 01…, 254… or +254….",
          "Your column matching is saved and used automatically the next time a file has the same columns.",
          "Past payments are kept as a read-only record on each customer. Import customers before payments.",
        ],
      },
      {
        heading: "Move one area at a time",
        points: [
          "Connect one router to NetPort and move the customers behind it. Leave the rest on your old system.",
          "When that area has run smoothly for a billing cycle, move the next one.",
        ],
      },
    ],
    fixes: [
      { problem: "Some rows say “Already in NetPort (skipped)”.", fix: "A customer with the same phone or account number exists. That's expected when you import the same file twice; nothing is duplicated." },
      { problem: "Paid-until dates came in wrong (months and days swapped).", fix: "Import again with the other date format selected. Rows already imported are skipped, so delete the wrong customers first under Customers → All customers, then import." },
    ],
  },

  // ------------------------------------------------------------------ money
  {
    slug: "mpesa-paybill",
    title: "M-Pesa: Paybill or Till",
    summary: "Connect your own Paybill or Till so payments switch customers on by themselves.",
    chapter: "money",
    minutes: 20,
    updated: D,
    where: { label: "Open Business settings", to: "/admin/settings" },
    sections: [
      {
        heading: "What you need from Safaricom",
        points: [
          "A Paybill or Till in your business's name.",
          "Daraja API keys for it (Consumer Key, Consumer Secret and Passkey). If you don't have them yet, apply on Safaricom's Daraja portal. Everything else in NetPort works while you wait.",
        ],
      },
      {
        heading: "Connect it",
        steps: [
          "Settings → Business settings → M-Pesa collection accounts → add your Paybill or Till.",
          "Paste the Daraja keys and save. They are encrypted before they're stored.",
          "Make a KES 10 test payment and watch it appear under Finance → Payments.",
        ],
      },
      {
        heading: "How payments find customers",
        points: [
          "The account number the customer types is matched to their NetPort account number. If that fails, NetPort tries the paying phone number.",
          "A matched payment extends their package and sends the receipt SMS. If they were cut off, they come back online.",
          "Anything that can't be matched waits in Finance → Payments → Unmatched payments, so nothing is lost.",
        ],
      },
      {
        heading: "Turning payment methods on or off",
        intro: "Settings → Business settings → Ways customers can pay switches a whole method on or off for every customer, for example if you don't take card payments.",
      },
      {
        heading: "See what customers see",
        intro: "Settings → Business settings → Payments opens with What customers see: every way to pay that shows now, and the reason beside each one that does not.",
        points: [
          "A method shows when it is connected, switched on and its last check passed. The same list is in your app, on the page for new requests and when someone pays to reconnect. Hotspot pages use the M-Pesa prompt only.",
          "Paystack is set up once, under Online payments. It has two switches: the M-Pesa prompt on the phone, and the card and mobile money page.",
          "You can keep your Paybill and use Paystack for prompts. Customers then get both.",
          "Customers are never asked for an email to pay. When a provider needs one and you have none for them, NetPort fills in a stand-in address.",
          "If a provider stops working, customers see your other ways to pay and you get an email.",
        ],
      },
    ],
    fixes: [
      { problem: "Payments arrive in M-Pesa but not in NetPort.", fix: "Check the keys under M-Pesa collection accounts, and that you used production keys, not sandbox ones. Then look at the Unmatched payments tab: payments with a wrong account number wait there. If they are not there either, import your M-Pesa statement with Finance → Payments → Import statement." },
      { problem: "A customer paid to the wrong account number.", fix: "Finance → Payments → Unmatched payments: find the payment and choose the right customer. It's recorded in the activity log with your name." },
    ],
  },
  {
    slug: "payments-refunds-approvals",
    title: "Payments that need a person: unmatched, statements, cash, refunds and approvals",
    summary: "Matching stray payments, recording cash and bank transfers, refunds and the second-person check.",
    chapter: "money",
    minutes: 10,
    updated: D,
    where: { label: "Open Payments", to: "/admin/payments" },
    sections: [
      {
        heading: "Unmatched payments: no customer yet",
        steps: [
          "Finance → Payments → Unmatched payments lists payments that didn't match anyone.",
          "Choose the right customer for the payment. They're credited and reconnected if they were due.",
        ],
      },
      {
        heading: "Import a statement",
        intro: "Use it when payments are missing, for example after your internet or NetPort was down.",
        steps: [
          "Download the statement from the M-Pesa portal or your bank, as Excel or CSV.",
          "Finance → Payments → Import statement. Choose the file, or drop it there.",
          "Look at what each line will do. Nothing changes until you press Import.",
          "Open it again later under Statements. Differences shows payments that are only in NetPort or only in the statement.",
          "Wrong file? Open it under Statements and choose Undo this import. A second person approves it under Refunds to approve.",
        ],
      },
      {
        heading: "Give or take off credit by hand",
        steps: [
          "Open the customer and choose Adjust credit. Write the amount and why.",
          "One person can add up to KES 5,000 a day alone, and take off as much. More waits under Customers → Approvals until someone else approves it.",
          "The owner changes the daily amount on the Approvals page. 0 means every credit needs a second person.",
        ],
        points: ["Press Steps next to a payment to see where it is: received, matched, credited, internet on.", "Money records are never changed. Correct a mistake with a new line."],
      },
      {
        heading: "Cash and bank transfers",
        steps: [
          "Finance → Payments → Record manual payment. Find the customer, enter the amount, choose M-Pesa (manual entry) or Bank transfer, and add the reference.",
          "If your settings require it, the payment waits for a second staff member to approve it before it counts.",
        ],
      },
      {
        heading: "Refunds",
        steps: [
          "Open the payment and choose Request a refund, with the reason.",
          "Send the money back yourself on the M-Pesa Org portal (NetPort can't move money).",
          "Mark the refund complete in Refunds to approve and paste the M-Pesa reference.",
        ],
        warn: "Large refunds wait for a second person, above the limit set for the role. That protects you if a staff account is misused.",
      },
      {
        heading: "Approvals for extra time",
        intro: "When a staff member gives a customer more days than their role allows, the request goes to Customers → Approvals. Approve or decline it there; requests end after 3 days.",
      },
    ],
  },
  {
    slug: "credits-after-outages",
    title: "Credits and compensation after an outage",
    summary: "Give customers back the time they lost, automatically or by hand, once per outage.",
    chapter: "money",
    minutes: 8,
    updated: D,
    where: { label: "Open Credits & compensation", to: "/admin/compensation" },
    sections: [
      {
        heading: "Automatic proposals",
        steps: [
          "Finance → Credits & compensation → Outage credit rules: turn on Propose outage credits and choose how long an outage must last before customers get something.",
          "When an outage is resolved, NetPort proposes a credit for the customers it affected. It waits under Waiting for approval until someone approves it.",
        ],
        points: ["Each customer is compensated once per outage.", "Outages marked force majeure (for example a county-wide power cut) don't get automatic proposals."],
      },
      {
        heading: "Compensate by hand",
        steps: [
          "Choose Compensate customers. Pick what to give (extra days, extra hours, the outage length, or account credit in KES) and who gets it (by package, how long they've been customers, and whether only people who were online).",
          "Check the preview. Within your role's limit it's applied straight away; above it, choose Send for approval.",
        ],
      },
    ],
  },

  // ------------------------------------------------------------------ network
  {
    slug: "mikrotik-setup",
    title: "Connecting a MikroTik",
    summary: "One line in the router's terminal sets up the secure link, PPPoE and hotspot.",
    chapter: "network",
    minutes: 15,
    updated: D,
    where: { label: "Open Routers & sites", to: "/admin/routers" },
    sections: [
      {
        heading: "Set up a router",
        steps: [
          "Network → Routers & sites → Set up a router.",
          "Name it, choose or create its site (for example “Roysambu POP”), and choose what it serves: home lines (PPPoE), hotspot, or both.",
          "Check the network step: the internet (WAN) port, the port or bridge for customers, and the address pools. NetPort warns you about clashes with your other ranges.",
          "Press Create & get command. Open the router in Winbox or WebFig, click New Terminal, paste the line and press Enter. Keep the internet cable plugged in.",
          "Watch Setup progress in NetPort until every check is green.",
        ],
        points: [
          "RouterOS 7 works with the one-line setup. Older RouterOS 6 routers connect through an L2TP link instead: ask NetPort before relying on one.",
          "Everything the script adds is labelled, and NetPort gives you a script to remove it again.",
          "Nothing changes on the router until you paste the command.",
        ],
      },
      {
        heading: "Keep the router safe",
        points: [
          "Update RouterOS to 7.24.3 or newer (7.23.6 on the long-term channel). Network → Router updates shows which of yours need it.",
          "Close SSH, Winbox, the web page and the bandwidth test to the internet. NetPort doesn't need any of them open.",
          "Set up before 20 December 2026? Re-run the setup command: the newer script also protects the page expired customers see.",
        ],
      },
    ],
    fixes: [
      { problem: "The command says it has expired.", fix: "Each command works once and expires. Choose Re-run setup command from the router's menu for a new one." },
      { problem: "“Router downloaded the setup script” turns green but nothing after it.", fix: "The router reached NetPort but the secure tunnel didn't come up. Check that UDP traffic isn't blocked by your upstream provider, then re-run the command." },
      { problem: "Customers on this router can't log in after setup.", fix: "Check their package has a speed profile and that they're paid up. Expired customers see the payment page instead of the internet, which is expected." },
    ],
  },
  {
    slug: "routers-when-offline",
    title: "When a router can't reach NetPort",
    summary: "What keeps working during an outage, and how to switch it on for older setups.",
    chapter: "network",
    minutes: 5,
    updated: "2026-12-17",
    where: { label: "Open Routers & sites", to: "/admin/routers" },
    sections: [
      {
        heading: "What happens",
        points: [
          "Customers who are online stay online.",
          "If nothing answers for 3 minutes, the router lets in paid-up customers from a list it saved earlier. It goes back to normal by itself.",
          "Vouchers and packages with fixed hours wait until NetPort is back. So do new customers and anyone who pays during the outage.",
          "Someone you suspend during the outage may stay connected until it ends.",
        ],
      },
      {
        heading: "Switch it on",
        steps: [
          "Open Network → Routers & sites. Each router's line says how many customers would stay online and when the list was saved.",
          "If it says new logins wait, choose Re-run setup command from the router's menu and paste the command in the router's terminal once. Customers stay connected.",
          "The list is saved within a few minutes, then every 6 hours.",
        ],
      },
      {
        heading: "Keep it safe",
        points: [
          "The router holds the usernames and passwords of its own customers. Give its admin password only to people you trust.",
          "If a router is stolen, choose Block this router from its menu under Routers & sites, then change the passwords of the customers who used it.",
        ],
      },
    ],
  },
  {
    slug: "outages",
    title: "Outages",
    summary: "How NetPort spots an outage, tells the customers affected, and what your team does.",
    chapter: "network",
    minutes: 6,
    updated: D,
    where: { label: "Open Outages", to: "/admin/incidents" },
    sections: [
      {
        heading: "Found automatically",
        points: [
          "Routers are checked every minute. When one goes quiet, an uplink fails or many customers drop at once, an outage opens under Support → Outages.",
          "The customers behind it get one SMS from you, so fewer of them call. A field job can be created for the technician on call.",
          "Customers get one message when it starts and one when it is fixed, also when two outages hit them at once. To send an update, save a new expected fix time and press Tell affected customers: you see how many people get it and the cost first.",
          "Nobody in an outage is asked to pay until it is over.",
          "The Outages menu shows a count while any are open.",
        ],
      },
      {
        heading: "Declare one yourself",
        steps: [
          "Support → Outages → Declare an outage, for planned work or a problem NetPort can't see (such as a cut fibre).",
          "Write what's wrong (only staff see this), then choose the site, or one router if it isn't a whole site.",
          "Add a message for customers, or leave it blank to send the standard one with the area and start time. Press Declare outage.",
          "Resolve it when service is back. If outage credits are on, a credit is proposed (see “Credits and compensation”).",
        ],
      },
    ],
  },
  {
    slug: "network-map-equipment",
    title: "Network map, customer devices and equipment",
    summary: "Draw your fibre, see where customers are, and keep track of every router and ONU.",
    chapter: "network",
    minutes: 10,
    updated: D,
    where: { label: "Open the map", to: "/admin/network-map" },
    sections: [
      {
        heading: "Network & fibre map",
        points: [
          "Network → Network & fibre map. Add a point for OLTs, cabinets, splitters, closures, poles and towers, and Draw a fibre run by clicking along the route.",
          "Mark a run as cut to show it in red until it's fixed. Sites show how many routers are down.",
          "Customers show as dots: green online, red offline, grey not active. Click one for their page and directions.",
          "Homes appear once a technician checks in there on a job, staff place them, or the customer shares their location from the app.",
          "Staff without “See home locations” see dots rounded to about 100 m, without names.",
        ],
        tip: "Something missing? The Ask NetPort button on the map sends us your idea with the page filled in.",
      },
      {
        heading: "Customer devices",
        points: [
          "Network → Customer devices lists every customer router and ONU with its status. Search by name, account or serial number, and restart managed devices from the list.",
          "Remote management of customers' routers uses TR-069. Ask NetPort to connect it for you.",
        ],
      },
      {
        heading: "Equipment",
        points: [
          "To collect lists your equipment at customers who left: the plan was cancelled, the customer was removed, or nothing was paid for 30 days. Book a visit, then mark the item collected, lost or written off.",
          "When the customer is active again, the line closes by itself. Customers are never charged from this list.",
        ],
        intro: "Network → Equipment is your stock book: what's in the store, with which technician, installed at which customer, faulty or retired. Serial numbers must be unique.",
      },
    ],
  },

  // ------------------------------------------------------------------ customers
  {
    slug: "customer-app",
    title: "The customer app and what customers can do themselves",
    summary: "Your branded app, and switching self-service features on or off.",
    chapter: "customers",
    minutes: 8,
    updated: D,
    where: { label: "Open Business settings", to: "/admin/settings" },
    sections: [
      {
        heading: "The app",
        points: [
          "Customers open your portal link in any phone browser and sign in with a code sent to their phone. They can add it to the home screen like an app.",
          "It shows your name, logo and colour. They can renew, change package, see days left and data used, report a problem and follow it, and chat with you.",
        ],
      },
      {
        heading: "Choose what customers can do",
        intro: "Settings → Business settings → What customers can do in the app. Each switch is off until you turn it on.",
        points: [
          "Change their Wi-Fi password: on supported routers they change the home Wi-Fi name and password themselves.",
          "Pause their plan: for holidays or travel. Internet stops and the days left are added back when they resume. Set the longest pause and how many pauses a year. Staff can always pause from the customer's page.",
          "Restart their router: saves a call when the router hangs (managed routers only).",
          "Speed test link: shows a “Test my speed” button on Home and on My router. Use your own speed test server or a public one.",
          "Refer a friend, and Offers in the app (your running campaigns as banners).",
        ],
      },
      {
        heading: "Your own address and Android app",
        points: [
          "Settings → Business settings → Custom domain (optional): only if you want portal.yourisp.co.ke. Add the records shown at your domain company, then press Verify. Keep sharing your NetPort link until it's verified.",
          "Settings → Business settings → Android app: save a package name (it can't change once published). NetPort builds the app and sends you the download link.",
        ],
      },
    ],
  },
  {
    slug: "new-requests",
    title: "New requests: people who want to be connected",
    summary: "From the first call to the first payment, without losing anyone on the way.",
    chapter: "customers",
    minutes: 5,
    updated: "2027-01-02",
    where: { label: "Open New requests", to: "/admin/requests" },
    sections: [
      {
        heading: "Where they come from",
        points: [
          "A friend opens an invite from one of your customers and sends their details.",
          "Someone uses your own request form. Copy its link, or turn it off, in Settings → Business settings → Service rules → New requests.",
          "Someone calls or walks in: press Add request.",
        ],
      },
      {
        heading: "Work the queue",
        steps: [
          "Customers → New requests. People still waiting for a call come first, oldest at the top. A Too long label means call now.",
          "Open the request, call them, then press I called them. Check their area and directions.",
          "Can't reach them? Press No coverage. Areas without coverage at the bottom of the page counts where people are asking for you.",
          "Ready to go? Press Book visit and choose the package, time and technician. This makes the customer, the first invoice and the installation job.",
          "The technician finishes the job from Field jobs with the customer's confirmation.",
        ],
        points: ["To work on requests you need Manage new requests and moves. Booking also needs Plan field jobs."],
      },
      {
        heading: "How they pay",
        points: [
          "After installation (the usual way): when the customer confirms the finished job, an M-Pesa prompt for the full price goes to their phone.",
          "Before the visit: they get an SMS with a link to pay when you book.",
          "Internet starts only when the full price is paid. A part payment is kept as credit.",
          "Prompt missed? Open the request and press Send M-Pesa prompt.",
        ],
      },
      {
        heading: "Your rules for new requests and moves",
        intro: "Settings → Business settings → Service rules → New requests.",
        points: [
          "Choose when new customers pay, after how many hours a waiting request is marked Too long, and if your request form is open.",
          "When a customer cancels a move they paid for: the share of the fee that goes back to their NetPort credit, from 0 to 100%. Customers see this rule before they agree to a fee.",
        ],
      },
    ],
    fixes: [
      { problem: "Booking says the customer already exists.", fix: "That phone number already belongs to a customer. Find them under All customers and create a field job from their page, then cancel the request." },
      { problem: "Finished the job but no prompt went out.", fix: "A prompt is sent only when the customer confirmed the job. If it was closed without them, they got an SMS with a link instead. You can still press Send M-Pesa prompt." },
    ],
  },
  {
    slug: "many-customers",
    title: "Changing many customers at once",
    summary: "Move a whole area to a new package, give days after an outage, or message a group. Up to 500 at a time.",
    chapter: "customers",
    minutes: 5,
    updated: "2027-01-02",
    where: { label: "Open Change many customers", to: "/admin/customers/changes" },
    sections: [
      {
        heading: "Make a change",
        steps: [
          "Customers → All customers. Tick the people you want, or use the filters, then press Change them. You can also open Change many customers → Start a change.",
          "Choose what should happen: package, area, expiry date, suspend, reactivate or a message.",
          "Press See what will change. Each customer is listed with now and after. People who can't be changed are left out, with the reason.",
          "Write why, then confirm.",
        ],
        points: [
          "More than 50 customers, or giving away free days, needs a yes from someone else. If you are the only person here who may do it, you can approve it yourself. That is written in the activity log.",
          "A request nobody answers in 3 days ends by itself.",
          "The work goes on if you close the page. Nobody is changed twice.",
        ],
      },
      {
        heading: "What each change does",
        points: [
          "New package at the next renewal: paid days stay, and they pay the new price when they renew. Now: the new speed starts today for the days left. Nobody is charged either way.",
          "Expiry date: only adds time. Nobody's date moves earlier.",
          "Suspend for not paying: a payment reconnects them. For abuse or another reason, only staff can.",
          "Message: for service news only. Each SMS uses your message balance, and you see the cost first.",
        ],
      },
      {
        heading: "Undo",
        points: [
          "Open the change and press Undo within 24 hours. Customers who paid, or were changed again since, keep what they have now.",
          "A message can't be taken back.",
        ],
      },
    ],
    fixes: [
      { problem: "It says someone changed and shows the list again.", fix: "A customer paid or was edited after you looked. Check the new list and confirm again." },
      { problem: "It says that is more than 500 customers.", fix: "Add a filter, for example one area or one package, and do it in parts." },
      { problem: "You don't see Change many customers.", fix: "Your role needs Change many customers at once, and the permission for the change itself. Ask your owner." },
    ],
  },
  {
    slug: "moving-house",
    title: "When a customer moves house",
    summary: "They ask in the app, you say if you cover the new place and for what fee, and the address changes when the technician is done.",
    chapter: "customers",
    minutes: 5,
    updated: "2027-01-02",
    where: { label: "Open Moving house", to: "/admin/requests?stage=moves" },
    sections: [
      {
        heading: "How it goes",
        steps: [
          "In their app the customer opens Account → Moving house, and gives the new area, the day, a phone number and, if they like, a pin on the map.",
          "You find it in Customers → New requests → Moving house. Check the new place.",
          "Press We cover it and write your fee. Write 0 if it is free. Or press Not covered: they stay where they are.",
          "With a fee, the customer must agree to it in the app first. Free moves go straight on.",
          "Press Book visit and choose the time and technician. This makes a field job.",
          "When the technician finishes the job, the address, area and map pin change by themselves.",
        ],
        points: [
          "Until the job is finished nothing changes: the old address stays and their internet keeps working there.",
          "Their paid days stay. If the line is down between the two homes, press Pause the plan: the days left are added back.",
          "One open move per customer.",
        ],
      },
      {
        heading: "The fee, and money back",
        points: [
          "The fee is an ordinary invoice, due in 14 days. Credit on their account pays it first. You can book before it is paid; the page warns you.",
          "If the customer cancels, they get back the share you set in Settings → Service rules → New requests. At the start that is all of it.",
          "If you cancel, they get all of it. Money goes to their NetPort credit and pays their next bill.",
          "The customer sees your refund rule before they agree. Changing the rule later doesn't change moves you already priced.",
          "Once the technician is on the way, a move can't be cancelled.",
        ],
      },
    ],
    fixes: [
      { problem: "The technician finished but the address is still the old one.", fix: "Wait five minutes: NetPort checks again by itself. If the job was closed as not done, the move goes back and you can book a new visit." },
      { problem: "The customer calls and has no app.", fix: "They can sign in on any phone's browser with your portal link. They don't need to install anything." },
    ],
  },
  {
    slug: "home-locations",
    title: "Home locations: asking customers, and who can see them",
    summary: "Get a customer's exact home so technicians can find it, without showing everyone where people live.",
    chapter: "customers",
    minutes: 6,
    updated: D,
    where: { label: "Open Roles & permissions", to: "/admin/roles" },
    sections: [
      {
        heading: "Where a home location comes from",
        points: [
          "The customer shares it from the app (it shows how accurate their phone was).",
          "A technician checks in at the home on a field job, or staff place it on the customer's page.",
        ],
      },
      {
        heading: "Ask a customer to share it",
        steps: [
          "On a ticket, a field job or the customer's page, press Ask for home location (or Ask the customer).",
          "They get a notice in the app and an SMS with a link that opens the sharing card.",
          "When they share it, the ticket is marked again so your team sees it, and the technician's job shows Directions to the home.",
        ],
        points: ["You can ask again after 10 minutes. Homes placed by staff or at installation aren't replaced by a request."],
      },
      {
        heading: "Who sees the exact spot",
        points: [
          "Roles with the permission “See home locations”. Owners, Customer Service and Technical Support have it by default; you can give it to, or take it from, any role in Team → Roles & permissions.",
          "A technician also sees the home, with directions, while they're assigned an open job or ticket for that customer, even without the permission.",
          "Everyone else sees the area only, and map dots rounded to about 100 m.",
        ],
        warn: "A home location is personal data. Ask for it only for a service reason, and tell customers why you keep it.",
      },
    ],
  },
  {
    slug: "your-data",
    title: "Your data: downloads and restoring deleted items",
    summary: "Download everything at any time, and bring back what was deleted by mistake.",
    chapter: "customers",
    minutes: 4,
    updated: D,
    where: { label: "Open Data & recovery", to: "/admin/data" },
    sections: [
      {
        heading: "Download your data",
        intro: "Settings → Data & recovery → Download zip: everything in your account (customers, payments, tickets and more) as spreadsheets in one file, whenever you like.",
      },
      {
        heading: "Recently deleted",
        points: [
          "Anything your team deletes shows here first. Press Restore to bring it back.",
          "Deleted customers can be restored for 30 days. After that their personal details are erased; their payment records stay, as the law requires.",
          "If you close your NetPort account, download your data within 30 days. We promise to keep it for those 30 days, not longer. A legal hold on a customer stops their records from being erased.",
        ],
      },
    ],
  },

  // ------------------------------------------------------------------ support
  {
    slug: "tickets",
    title: "Tickets",
    summary: "Customers' problems, from the first report to fixed, and what the counts in the menu mean.",
    chapter: "support",
    minutes: 6,
    updated: D,
    where: { label: "Open Tickets", to: "/admin/tickets" },
    sections: [
      {
        heading: "What the counts mean",
        points: [
          "The number beside Support (and beside Tickets) is tickets waiting for your team: new ones nobody has picked up, and ones the customer has written on since.",
          "In the list they're marked New or Customer updated it. Press Waiting for us to see only those.",
          "The mark goes away as soon as someone assigns the ticket, replies, or changes its status or priority. It comes back if the customer writes again.",
          "The console updates by itself: no need to refresh to see new tickets.",
        ],
      },
      {
        heading: "Working a ticket",
        steps: [
          "Open it, set the priority and assign it to someone.",
          "Reply to the customer: they're notified in the app.",
          "If someone needs to visit, create a field job from the ticket. Customer, address and router are filled in for you.",
          "Resolve it when it's fixed. The customer is asked to rate the help they got.",
        ],
      },
    ],
  },
  {
    slug: "field-jobs",
    title: "Field jobs for technicians",
    summary: "Installs, repairs and outage tasks, with directions, photos and the customer's sign-off.",
    chapter: "support",
    minutes: 6,
    updated: D,
    where: { label: "Open Field jobs", to: "/admin/jobs" },
    sections: [
      {
        heading: "Create and assign",
        steps: [
          "Support → Field jobs → New field job, or create one from a ticket or customer.",
          "Choose the priority (Normal 3 days, High 24 hours, Urgent 4 hours), the technician, and add notes.",
          "The technician gets an SMS. New jobs also show under their name in the console.",
        ],
      },
      {
        heading: "Plan visits in the calendar",
        steps: [
          "Support → Field jobs → Calendar shows a day or a week for each technician. On a phone it is a list by day. All times are Nairobi times.",
          "Press Move to choose another time or technician. The customer is told the new time. A red note warns when a technician has two visits at the same time.",
          "When a visit did not happen, press Missed, say why, and book a new time.",
        ],
        points: [
          "Customers can ask for another time in their app. Nothing changes until you press Accept or Decline, and then they are told.",
          "Technicians without the wider permission see only their own visits.",
        ],
      },
      {
        heading: "On the day",
        steps: [
          "The technician presses On my way: the customer gets an SMS. Directions to the home open in Google Maps. No pin yet? Press Ask the customer to share their location.",
          "At the door they press I've arrived, which records where they checked in.",
          "They add materials used and photos, then finish the job. The customer confirms with a code or in the app.",
        ],
      },
    ],
  },
  {
    slug: "support-assistant-whatsapp",
    title: "Inbox, WhatsApp and the AI assistant",
    summary: "Answer customers on WhatsApp and in the app, let the assistant handle the simple questions, and take over any chat.",
    chapter: "support",
    minutes: 15,
    updated: D,
    where: { label: "Open AI assistant & WhatsApp", to: "/admin/assistant" },
    sections: [
      {
        heading: "Connect WhatsApp",
        steps: [
          "Settings → AI assistant & WhatsApp → Connect WhatsApp, and sign in with the Facebook account that manages your business.",
          "Meta asks you to verify the number. You need a WhatsApp Business account approved by Meta.",
        ],
        points: ["You can reply freely within 24 hours of the customer's last message. After that WhatsApp only allows approved notice templates, so call or SMS instead."],
      },
      {
        heading: "The welcome menu (no AI needed)",
        intro: "When a customer says “hi”, “habari” or “menu”, they get buttons. Fixed replies and “pass to a person” use no AI credit.",
        steps: [
          "In WhatsApp welcome menu, write the greeting and up to a few options (for example Pay my bill, Internet not working, Talk to a person).",
          "For each option choose what happens: Send a fixed reply (free), Let the AI assistant answer, or Pass to a person.",
          "Turn Welcome menu on and save.",
        ],
      },
      {
        heading: "Notices on WhatsApp first",
        steps: [
          "In WhatsApp notices, send the notice templates (receipts, reminders, outages) to Meta for approval.",
          "Press Check approvals after a while. Approved notices go out on WhatsApp; anything not approved stays on SMS.",
          "Turn on Send notices on WhatsApp first. If WhatsApp fails, the customer still gets the SMS.",
        ],
      },
      {
        heading: "The AI assistant",
        steps: [
          "Choose where it answers (app chat, WhatsApp or both) and the languages: English, Swahili or Sheng.",
          "Under What your assistant knows, add your packages page, upload a document (PDF, Word or text, up to 5 MB) or type the answers in. Use Try a question to check it.",
          "Pay with assistant credit from NetPort, or connect your own account with an AI company and choose a model.",
        ],
        points: [
          "It answers only from what you gave it, and can offer customers buttons to tap.",
          "It can't give refunds, credits or account changes. Hard cases go to your team.",
          "When prices change, update what it knows the same day.",
        ],
      },
      {
        heading: "The inbox",
        points: [
          "Messages → Inbox. Chats the assistant can't finish appear under Waiting, with the reason. The count beside Messages and Inbox is how many are waiting.",
          "Take a chat over to reply yourself; the assistant stays silent until you hand it back or close the chat.",
        ],
      },
    ],
    fixes: [
      { problem: "Customers say the assistant gave an old price.", fix: "Update What your assistant knows: press Read again on the web page, or upload the new document and remove the old one." },
      { problem: "A notice template is “Paused by Meta”.", fix: "Meta paused it after complaints or low quality. Notices fall back to SMS. Edit the wording to be plainer and send it for approval again." },
    ],
  },

  // ------------------------------------------------------------------ growth
  {
    slug: "agents-vouchers",
    title: "Hotspot, agents and vouchers",
    summary: "Sell Wi-Fi time on your login page and through shops, and see exactly what each agent sold.",
    chapter: "growth",
    minutes: 10,
    updated: D,
    where: { label: "Open Agents", to: "/admin/resellers" },
    sections: [
      {
        heading: "Set up",
        steps: [
          "Hotspot → Login page design: design the Wi-Fi login page customers see, and choose which design each site or router uses.",
          "Hotspot → Agents: add each shop or agent.",
          "Hotspot → Voucher batches: create a batch of codes for a package and give it to an agent.",
        ],
      },
      {
        heading: "Agent sales",
        intro: "Hotspot → Agent sales shows, for any dates, how many vouchers each agent was given and how many were used, their value, what's still unsold and what the agent has paid you.",
      },
      {
        heading: "Buying on the Wi-Fi page",
        points: ["Paying with M-Pesa only needs a phone number. To spend credit or reuse an account, NetPort first sends a code to that number, so nobody can spend someone else's credit."],
      },
    ],
  },
  {
    slug: "referrals",
    title: "Referrals",
    summary: "Reward customers who bring friends, with rules that stop fake referrals.",
    chapter: "growth",
    minutes: 6,
    updated: D,
    where: { label: "Open Referrals", to: "/admin/referrals" },
    sections: [
      {
        heading: "Set it up",
        steps: [
          "Marketing → Referrals → Program configuration. Name it and choose the reward: a discount on the next renewal, free days, account credit in KES, or a voucher.",
          "Set Days as a customer before inviting friends. 0 lets new customers invite straight away.",
          "Set Qualifying payments before reward (how many times the friend must pay the full price) and Max referrals per month.",
          "Settings → Business settings → What customers can do in the app: turn on Refer a friend.",
        ],
      },
      {
        heading: "Built-in protection",
        points: [
          "The reward is given 14 days after the friend's first full payment. Until then you and the customer see \"Waiting until\" with the date. A sign-up, a part payment or a repeated payment earns nothing.",
          "If the friend's payment is fully returned, the reward is cancelled. What wasn't used is taken back. What was already used is shown to you as \"to recover\": NetPort never stops the customer's internet for it. A part refund changes nothing.",
          "Only the customer who invites gets a reward, once per friend. Their own plan must be active when the friend pays.",
          "Credit goes to their balance and free days to their plan. A discount or voucher becomes a personal code that works once, shown under Refer a friend in the app.",
          "A friend whose phone or email already belongs to a customer can't be referred, and nobody can refer themselves.",
        ],
      },
    ],
  },
  {
    slug: "campaigns-templates",
    title: "Messages, templates and campaigns",
    summary: "Send SMS to groups of customers, keep standard wording, and run offers.",
    chapter: "growth",
    minutes: 8,
    updated: D,
    where: { label: "Open Send a message", to: "/admin/broadcasts" },
    sections: [
      {
        heading: "Send a message",
        steps: [
          "Messages → Send a message → New broadcast. Choose Offer (sales and discounts) or Service notice (outages, payments, account news).",
          "Choose who gets it: all customers, active only, expiring in 7 days, or suspended.",
          "Choose in-app only, in-app + SMS, or SMS only, then write it or start from a template. Recent broadcasts shows what went out.",
        ],
        points: [
          "An offer goes only to customers who agreed to offers, and each customer gets at most one offer a day. Offers from your campaigns count too. Before you send, you see how many are left out and why.",
          "A service notice reaches everyone you choose and has no daily limit. Don't use it for sales.",
        ],
        tip: "Keep SMS under 160 characters and avoid emoji, so each message costs the price of one SMS. Before you send, the page shows what it costs in shillings.",
      },
      {
        heading: "See what was sent and send again",
        steps: [
          "Messages → Sent messages: find a customer by name or phone and see whether each message arrived. Download the list for your records.",
          "The Not delivered tab says why in plain words. Press Send again, or choose many. You see the cost first.",
          "\"Not sure\" means the SMS company did not answer. The message may have arrived, so sending it again can reach the customer twice.",
        ],
        points: ["Sign-in codes, passwords and private links are never kept or sent again. Other texts are kept for 90 days."],
      },
      {
        heading: "Templates and campaigns",
        points: [
          "Messages → Message templates: the wording of receipts, reminders and notices. Change them to sound like you.",
          "Settings → Messages → Payment reminders: the days customers are reminded, the quiet hours when reminders and offers wait, and about how many go out in the next 24 hours.",
          "Marketing → Campaigns: offers with start and end dates, shown in the app and tracked to renewals. Marketing → Promo codes for discount codes.",
          "Offers go only to customers who agreed to receive them. Receipts, reminders and outage notices always go out.",
        ],
      },
    ],
  },

  // ------------------------------------------------------------------ team
  {
    slug: "staff-roles",
    title: "Staff, roles and permissions",
    summary: "Give each person exactly what their job needs, and see who did what.",
    chapter: "team",
    minutes: 8,
    updated: D,
    where: { label: "Open Roles & permissions", to: "/admin/roles" },
    sections: [
      {
        heading: "Ready-made roles",
        points: [
          "Super Admin: everything. Keep it for owners.",
          "Customer Service: customers, new requests and moves, tickets, chats, short goodwill extensions and home locations.",
          "Accounting: payments, refunds, invoices, expenses, reports and paying NetPort. Finds customers by search only.",
          "Marketing: campaigns, promo codes, referrals, messages, agents and the hotspot login page.",
          "Technical Support: routers, outages, equipment, field jobs and home locations. Finds customers by search only.",
        ],
        tip: "Copy a ready-made role and adjust it, rather than starting from nothing.",
      },
      {
        heading: "Settings, in five parts",
        points: [
          "Business and brand, Payment accounts, Customer app, Automatic messages and Service rules are separate permissions. Someone who changes your logo no longer needs to reach your payment accounts.",
          "Roles that could change settings before keep all five.",
          "People see only the settings their role may change.",
          "Changing many customers at once, and working on new requests, are permissions of their own too.",
        ],
      },
      {
        heading: "Invite and remove people",
        steps: [
          "Team → Staff → Invite staff member. They get an email with a link to set their password. Technicians who don't need to sign in can be added as field members.",
          "When someone leaves, press Suspend straight away: their sessions end at once. The owner can't be suspended.",
        ],
        points: ["The owner sets up two-step sign-in the first time they sign in. Anyone who can move money, export data, see saved passwords or control routers has 3 days.", "Team → Activity log shows who changed a package, approved a payment or gave a credit.", "Passwords need 15 characters, or 12 with two-step sign-in. Three or four plain words work well.", "After 5 wrong passwords, sign-in from that place stops for 15 minutes. Forgot password opens it at once."],
      },
    ],
  },
  {
    slug: "reports-team",
    title: "Reports, team performance and reviews",
    summary: "Money, customers and support for any dates, and who on your team does the best work.",
    chapter: "team",
    minutes: 8,
    updated: D,
    where: { label: "Open Reports", to: "/admin/analytics" },
    sections: [
      {
        heading: "Business report",
        points: [
          "Reports → Business. Pick Today, Last 7 days, This month or your own dates. Every number is compared with the same length of time before it.",
          "Filter by site, package or home/hotspot. Show as a table for exact numbers, or Download CSV for Excel.",
          "Ask AI writes a short summary with suggestions. It only sees totals, never names or phone numbers.",
        ],
      },
      {
        heading: "Team performance and reviews",
        points: [
          "Reports → Team performance shows tickets resolved and how fast, jobs done and the average customer rating for each person.",
          "Each staff member has a six-character review code (Team → Staff). Customers rate them in the app; after a resolved ticket or finished job the app asks automatically.",
        ],
      },
      {
        heading: "Regulator report",
        intro: "Reports → Regulator report: pick a month for the outage, complaint and resolution figures you report to the Communications Authority.",
      },
    ],
  },

  // ------------------------------------------------------------------ your NetPort account
  {
    slug: "billing-netport",
    title: "Your price, paying NetPort, and SMS & AI credits",
    summary: "What happens after the free trial, what a month costs, how bills work, and topping up credits.",
    chapter: "netport",
    minutes: 6,
    updated: D,
    where: { label: "Open Plan & billing", to: "/admin/billing" },
    sections: [
      {
        heading: "After the free trial",
        points: [
          "Your trial is 14 days with every feature and no customer limit.",
          "When it ends everything keeps working and there is nothing to pay that day. No card is needed at any point.",
          "Your billing months start on the day the trial ends. Join on 1 January: free until 15 January, first bill on 15 February, then on the 15th of every month.",
        ],
      },
      {
        heading: "What a month costs",
        points: [
          "3% of your hotspot sales, plus KES 25 for each active PPPoE customer. If you sell both, it is one bill and each customer counts only once. Your own price is always shown in Plan & billing.",
          "The least a month costs is KES 500. A month with no active customers and no sales isn't billed at all.",
          "Active means the customer had a paid package at any time in that month. Hotspot sales are online payments; cash, vouchers and reseller sales don't count.",
          "Every feature is included, with no limit on customers, routers or staff. More than 10,000 customers? Write to us for a price of your own.",
        ],
      },
      {
        heading: "Your monthly bill",
        steps: [
          "When your month ends we email you the bill and show it at the top of the console.",
          "Open Your NetPort account → Plan & billing and pay by M-Pesa prompt, on Paystack's page (card, M-Pesa or bank), or to our Paybill, Till or bank account.",
          "You have 7 days. We remind you 2 days before and on the day.",
        ],
        points: [
          "If a bill is still unpaid 3 days after its due date, the console is limited to billing until it's paid. Customers who are online stay online.",
          "After 30 more days unpaid, the workspace and its data may be deleted. We warn you at least twice before that. Paying brings everything back at once.",
        ],
      },
      {
        heading: "SMS & AI credits",
        points: [
          "Your NetPort account → SMS & AI credits. The message balance is money: each SMS of up to 160 characters takes its price from it. Type how much to add (at least KES 50) and pay; bigger amounts get extra money.",
          "If you added your own SMS gateway, messages go through it and cost you nothing here; the NetPort balance is only a backup if you allow that.",
          "Sign-in codes still go out when the balance is empty, up to KES 20 below zero. The next top-up pays that back.",
          "Messages → Settings → Warn us before messages stop: choose at which balance you are told, and who gets the email besides the owner. You hear once at each level and once when messages have stopped.",
        ],
      },
    ],
    fixes: [
      { problem: "I paid but it still says waiting.", fix: "Wait two minutes. Then press I paid but it isn't showing and type the M-Pesa or bank code from your receipt. Each code can be used once." },
    ],
  },
  {
    slug: "asking-netport",
    title: "Getting help from NetPort",
    summary: "Where to report a problem, suggest an idea, or let us look at your account.",
    chapter: "netport",
    minutes: 3,
    updated: D,
    where: { label: "Open Ideas for NetPort", to: "/admin/feedback-to-netport" },
    sections: [
      {
        heading: "Ideas and problems",
        points: [
          "Your NetPort account → Ideas for NetPort: tell us what's missing, what doesn't work, or what works well. Choose which part of NetPort it's about. You get an email when we reply or plan it.",
          "The Ask NetPort button on some pages (such as the network map) opens the same form with the page filled in.",
        ],
      },
      {
        heading: "Letting NetPort look at your account",
        intro: "NetPort staff can't open your console on their own. When we ask, you approve or decline it; access is time-limited, you can switch it off at any time, and every visit is recorded in your activity log.",
      },
    ],
  },

  // ------------------------------------------------------------------ NetPort team only
  {
    slug: "owner-onboarding",
    title: "Onboarding a new ISP",
    summary: "What to check and offer in an ISP's first two weeks, so the trial turns into a paying customer.",
    chapter: "owner",
    audience: "owner",
    minutes: 10,
    updated: D,
    sections: [
      {
        heading: "The trial they're on",
        points: [
          "14 days, every feature, no customer limit (TRIAL_DAYS on the API; no TRIAL_SUBSCRIBER_CAP set). Trials started before 23 Dec 2026 keep their end date.",
          "When it ends they carry on by themselves with nothing to pay. The first bill is made a month later, on their own date. Above 10,000 customers, agree a price and set it on the ISP's page (Agreed price for this ISP).",
        ],
      },
      {
        heading: "Days 1–3",
        steps: [
          "Check the ISP has connected a router (Platform → the ISP's page). If not, offer a call to walk through the one-line setup.",
          "If they have no Daraja production keys, explain how to apply and that everything else works meanwhile.",
        ],
      },
      {
        heading: "Days 7–14",
        steps: [
          "Look for a first matched M-Pesa payment. An ISP that has seen one is far more likely to stay.",
          "Remind them that nothing stops when the trial ends, and tell them the date of the first bill.",
        ],
      },
      {
        heading: "Things only NetPort can do",
        points: [
          "Build and sign their Android app, then send the fingerprint and download link.",
          "Connect TR-069 for customer router management.",
          "Help with a RouterOS 6 router over L2TP.",
        ],
      },
    ],
  },
];

/** Guides an audience may see: ISPs never see the NetPort team's notes. */
export function guidesFor(audience: DocAudience): DocGuide[] {
  return audience === "platform" ? ISP_DOC_GUIDES : ISP_DOC_GUIDES.filter((g) => g.audience !== "owner");
}

export function docGuideBySlug(slug: string, audience: DocAudience = "admin"): DocGuide | undefined {
  return guidesFor(audience).find((g) => g.slug === slug);
}
