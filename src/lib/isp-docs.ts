/**
 * In-app ISP documentation hub content (admin + platform consoles).
 * Subscriber Help is separate and must only point at the ISP's WhatsApp.
 */

export type DocAudience = "admin" | "platform";

export interface DocGuide {
  slug: string;
  title: string;
  summary: string;
  /** Approx minutes to complete. */
  minutes: number;
  /** Last time someone checked this guide against the product (YYYY-MM-DD). */
  updated: string;
  sections: { heading: string; body: string[] }[];
}

export const ISP_DOC_GUIDES: DocGuide[] = [
  {
    slug: "getting-started",
    title: "Getting started checklist",
    summary: "First-week setup so your team can collect on Paybill and manage subscribers.",
    minutes: 20,
    updated: "2026-12-16",
    sections: [
      {
        heading: "Before you invite staff",
        body: [
          "Confirm your company name, support phone, and WhatsApp number under Settings → Branding.",
          "Upload a logo and set brand colours so the subscriber portal matches your ISP.",
          "Create at least one internet plan (price in KES, cycle days, speed notes).",
        ],
      },
      {
        heading: "Money path (Paybill first)",
        body: [
          "Prefer M-Pesa Paybill for estates and multi-building networks; Till works for single-site shops.",
          "Enter your shortcode and account reference rules. Subscriber payments settle to your Paybill — NetPort never holds those funds.",
          "Run one test STK or C2B payment from a staff phone before going live.",
        ],
      },
      {
        heading: "Access control",
        body: [
          "Add your MikroTik / NAS and finish the VPN or WireGuard tunnel guide.",
          "Import a small CSV of customers (or create 2–3 manually) and verify suspend/restore.",
          "Invite staff with the least privilege they need (see Staff roles).",
        ],
      },
    ],
  },
  {
    slug: "custom-domain-branding",
    title: "Portal link, PWA & branding",
    summary: "Share your subdomain, install the app, optional custom domain, embed on your website.",
    minutes: 15,
    updated: "2026-12-16",
    sections: [
      {
        heading: "Primary path (no DNS required)",
        body: [
          "Settings → Share portal: copy https://{slug}.your-base-domain and send it to subscribers and staff.",
          "That host is installable as a PWA with your app name, theme colour, and logo.",
          "Staff invite emails use a magic accept-invite link on the tenant host (or /auth/staff?tenant=slug).",
        ],
      },
      {
        heading: "Branding & landing",
        body: [
          "Upload a logo file (or paste a URL), set primary colour, and optional landing headline/CTA (plain text only — no HTML/JS upload).",
          "Paste the embed snippet on your existing website; branding updates live from the API. Snippet URLs follow your deployment env (Vercel/Render VITE_API_URL / API_PUBLIC_URL).",
        ],
      },
      {
        heading: "Custom domain (optional)",
        body: [
          "Only needed for portal.yourisp.co.ke white-label. Expand Settings → Custom domain, add the CNAME and the TXT record shown there at your domain company, then press Verify. The TXT record proves the domain is yours.",
          "Keep the NetPort subdomain as the everyday share link until DNS is verified.",
          "See docs/PWA_EMBED.md and docs/WHITELABEL.md.",
        ],
      },
    ],
  },
  {
    slug: "mpesa-paybill",
    title: "M-Pesa Paybill setup",
    summary: "Connect Daraja so STK and C2B confirmations land in your Paybill.",
    minutes: 30,
    updated: "2026-12-16",
    sections: [
      {
        heading: "Safaricom Daraja",
        body: [
          "Create or use your ISP's Daraja app (sandbox first, then production).",
          "Store Consumer Key / Secret and Passkey in NetPort Settings → Payments. Prefer platform-assisted go-live only when you do not yet have production keys.",
          "Register C2B validation/confirmation URLs exactly as shown in the payments settings screen.",
        ],
      },
      {
        heading: "Paybill behaviour",
        body: [
          "Account reference should map to the subscriber account number printed in the portal.",
          "Successful payments credit the subscriber and extend their plan; money settles to your Paybill organisation.",
          "NetPort SaaS fees (if percent-of-collections) are invoiced separately — they are not deducted from Paybill receipts.",
        ],
      },
    ],
  },
  {
    slug: "mikrotik-nas-vpn",
    title: "MikroTik / NAS VPN setup",
    summary: "Reach your routers securely so NetPort can suspend and restore PPPoE or hotspot users.",
    minutes: 45,
    updated: "2026-12-16",
    sections: [
      {
        heading: "Recommended path",
        body: [
          "Run a WireGuard peer on a small VPS or the NetPort edge, and on each MikroTik CHR / router.",
          "Allow API (or API-SSL) only over the VPN subnet — never expose winbox/API to the public internet.",
          "Create a dedicated NetPort API user with write access limited to PPP / hotspot profiles you manage here.",
        ],
      },
      {
        heading: "Verify",
        body: [
          "In Routers, add the device with its VPN IP and credentials, then run a connectivity check.",
          "Suspend a test account and confirm the PPP secret or hotspot user is disabled on the NAS.",
          "Restore and confirm the user comes back online within a minute.",
        ],
      },
      {
        heading: "Keep the router safe",
        body: [
          "Update RouterOS to 7.24.3 or newer (7.23.6 on the long-term channel). Attackers are breaking into older ones. Router updates shows which of yours need it.",
          "Close SSH, Winbox, the web page and the bandwidth test to the internet. NetPort doesn't need any of them open.",
          "Set up before 20 December 2026? Run the setup line again: the newer script also protects the page expired customers see.",
        ],
      },
    ],
  },
  {
    slug: "routers-when-offline",
    title: "When a router can't reach NetPort",
    summary: "What keeps working during an outage, and how to switch it on for older routers.",
    minutes: 5,
    updated: "2026-12-17",
    sections: [
      {
        heading: "What happens",
        body: [
          "Customers who are online stay online.",
          "If nothing answers for 3 minutes, the router lets in paid-up customers from a list it saved earlier. It goes back to normal by itself.",
          "Vouchers and packages with fixed hours wait until NetPort is back. So do new customers and anyone who pays during the outage.",
          "Someone you suspend during the outage may stay connected until it ends.",
        ],
      },
      {
        heading: "Switch it on",
        body: [
          "Open Routers. Each router's line says how many customers would stay online and when the list was saved.",
          "If it says new logins wait, choose Re-run setup command from the router's menu and paste the command in the router's terminal once. Customers stay connected.",
          "The list is saved within a few minutes, then every 6 hours.",
        ],
      },
      {
        heading: "Keep it safe",
        body: [
          "The router holds the usernames and passwords of its own customers. Give its admin password only to people you trust.",
          "If a router is stolen, remove it under Routers, then change the passwords of the customers who used it.",
        ],
      },
    ],
  },
  {
    slug: "import-customers-csv",
    title: "Import customers CSV",
    summary: "Bulk-load existing subscribers from spreadsheets.",
    minutes: 15,
    updated: "2026-12-16",
    sections: [
      {
        heading: "Columns",
        body: [
          "Use the fixed template headers only: phone, name, email, account_number, plan.",
          "Required: phone (Kenyan 07… or 254…) and name. Optional: email, account_number (blank = auto-generate), plan (plan name or UUID).",
          "Download Customers → Download template (public/templates/customers-import.csv). Unknown columns are rejected with a clear error.",
        ],
      },
      {
        heading: "Tips",
        body: [
          "Import in batches under 500 rows for the first run so you can spot phone format issues.",
          "Duplicates on phone or account number are listed in the import report.",
          "After import, send a broadcast or WhatsApp telling customers how to log in (OTP to their phone).",
        ],
      },
    ],
  },
  {
    slug: "staff-roles",
    title: "Staff roles",
    summary: "Least-privilege access for owners, cashiers, and field techs.",
    minutes: 10,
    updated: "2026-12-16",
    sections: [
      {
        heading: "Defaults",
        body: [
          "Owner: full access including payments credentials and staff invites.",
          "Support: tickets, customers, limited payments view — no role editing.",
          "Cashier / field: record payments and restore accounts; no settings or audit export.",
        ],
      },
      {
        heading: "Practice",
        body: [
          "Create named roles under Roles, then assign them when inviting staff.",
          "Suspend leavers immediately; their sessions are revoked.",
          "Use the audit log when investigating who changed a plan or voided a payment.",
        ],
      },
    ],
  },
  {
    slug: "campaigns-templates",
    title: "Campaigns & templates",
    summary: "Promote plans and keep SMS / in-app messages consistent.",
    minutes: 15,
    updated: "2026-12-16",
    sections: [
      {
        heading: "Campaigns",
        body: [
          "Create a campaign with start/end dates, target plans, and a landing CTA in the subscriber app.",
          "Track clicks and attributed renewals from the Campaigns dashboard.",
        ],
      },
      {
        heading: "Templates",
        body: [
          "Keep expiry reminders short (GSM-7, no emoji) so one SMS part stays under 160 characters.",
          "Promotional SMS needs opt-out language and should send only in daytime hours.",
          "WhatsApp templates (if enabled) must be approved in Meta Business Manager before send.",
        ],
      },
    ],
  },
  {
    slug: "support-assistant-whatsapp",
    title: "Support assistant, WhatsApp & inbox",
    summary: "Let the assistant answer common questions, and take over any chat yourself.",
    minutes: 15,
    updated: "2026-12-18",
    sections: [
      {
        heading: "Turn it on",
        body: [
          "Open Settings → AI assistant & WhatsApp, choose where it answers (app chat, WhatsApp or both) and the languages it may use.",
          "Add your opening hours and house rules, such as your shop address or installation fee. Never put passwords there.",
          "Pay with assistant credit from NetPort, or use your own account with an AI company: Claude (Anthropic), ChatGPT (OpenAI), Gemini (Google), Grok (xAI), DeepSeek, Mistral or OpenRouter. Pick the company, paste its key, press Load my models and choose one.",
        ],
      },
      {
        heading: "Teach it about your business",
        body: [
          "Under What your assistant knows, add a page from your website (for example your packages page), upload a document (PDF, Word or text, up to 5 MB) or type the answers in.",
          "The assistant answers general questions only from what you gave it. If it can't find the answer, it says so and passes the chat to your team.",
          "When your prices change, press Read again on the page, or upload the new document and remove the old one. Use Try a question to check.",
        ],
      },
      {
        heading: "Connect WhatsApp",
        body: [
          "Choose Connect WhatsApp and sign in with the Facebook account that manages your business. Meta asks you to verify the number.",
          "You can answer within 24 hours of the customer's last message. After that, WhatsApp only allows approved templates, so call or send an SMS instead.",
        ],
      },
      {
        heading: "The inbox",
        body: [
          "Chats the assistant can't finish appear under Waiting, with the reason. The number beside Inbox shows how many are waiting.",
          "Take a chat over to reply yourself: the assistant stays silent until you hand it back or close the chat.",
        ],
      },
    ],
  },
  {
    slug: "reports-team",
    title: "Reports, team performance and reviews",
    summary: "See money, customers and support for any dates, and who on your team does the best work.",
    minutes: 10,
    updated: "2026-12-18",
    sections: [
      {
        heading: "Business report",
        body: [
          "Reports → Business. Pick Today, Last 7 days, This month or your own dates. Every number is compared with the same length of time before it.",
          "Filter by site, package or home/hotspot. Press Show as a table to see the exact numbers, or Download CSV to open them in Excel.",
          "Ask AI writes a short summary with suggestions. It only sees totals, never customer names or phone numbers, and uses assistant credit.",
        ],
      },
      {
        heading: "Team performance and employee of the month",
        body: [
          "Reports → Team performance shows, for each staff member: tickets resolved, how fast, installations and repairs done, and their average customer rating.",
          "The standout card picks the person with the best mix of work done and ratings for the dates you chose.",
        ],
      },
      {
        heading: "How customers rate your staff",
        body: [
          "Every staff member has a six-character review code (Team → Staff). Print it on their ID or job card.",
          "Customers rate a person in the app under Support → Rate someone who helped you, by entering the code. After a ticket is resolved or a technician finishes a job, the app also asks the customer to rate that visit, and the rating goes to the person who did it.",
        ],
      },
    ],
  },
  {
    slug: "billing-netport",
    title: "Paying NetPort: your plan and SMS credits",
    summary: "Choose a plan, pay for it, top up SMS, and what to do if a payment doesn't show.",
    minutes: 5,
    updated: "2026-12-18",
    sections: [
      {
        heading: "Start a plan",
        body: [
          "Billing → Plan & payments. During your free trial, pick a plan and press Pay and start. You pay the first month in advance: the plan's minimum, or your home customers × the plan's price if that is more.",
          "Choose how to pay: an M-Pesa prompt on your phone, card/M-Pesa/bank on Paystack's page, or our Paybill, Till or bank account. With the first two there is no code to type: the page waits and confirms by itself.",
          "Your trial days are kept. What you paid is taken off your first monthly bills, so you never pay twice.",
        ],
      },
      {
        heading: "Monthly bills",
        body: [
          "On the 1st, NetPort bills last month: home customers × your plan's price, plus the hotspot share, at least the plan's minimum. Any advance left is taken off first.",
          "Pay it from the same page with the same three choices.",
        ],
      },
      {
        heading: "SMS credits",
        body: [
          "Billing → SMS credits. Type how much you want to spend (at least KES 50), see how many messages that buys, and pay.",
          "If you added your own SMS gateway in Settings → Messages, your messages go through it and NetPort credits are only used as a backup when you allow that.",
        ],
      },
      {
        heading: "Paid but it isn't showing",
        body: [
          "Wait two minutes: M-Pesa can be slow. If it still says waiting, press I paid but it isn't showing and type the M-Pesa or bank code from your receipt. NetPort checks it and confirms it, usually the same day.",
          "If you paid by Paybill, Till or bank transfer, choose that option, then type the code. Each code can be used once.",
        ],
      },
    ],
  },
  {
    slug: "network-map-equipment",
    title: "Network map, devices and equipment",
    summary: "Draw your fibre, see where customers are, and keep track of every router and ONU.",
    minutes: 15,
    updated: "2026-12-18",
    sections: [
      {
        heading: "Network & fibre map",
        body: [
          "Network → Network & fibre map. Use Add a point for OLTs, cabinets, splitters, closures, poles and towers, and Draw a fibre run to trace cable by clicking along the route.",
          "Sites show how many routers are down. Customer pins come from technicians' check-ins on jobs. Mark a run as cut to show it in red until it's fixed.",
        ],
      },
      {
        heading: "Customer devices",
        body: [
          "Network → Customer devices lists every router and ONU with its status. Search by name, account or serial number, and restart managed devices from the list.",
          "Remote management of customers' routers uses TR-069. Ask NetPort support to connect your ACS.",
        ],
      },
      {
        heading: "Equipment",
        body: [
          "Network → Equipment is your stock book: what is in the store, with which technician, installed at which customer, faulty or retired. Serial numbers must be unique.",
        ],
      },
    ],
  },
  {
    slug: "agents-vouchers",
    title: "Agents, voucher batches and agent sales",
    summary: "Sell hotspot vouchers through shops and agents and see exactly what each one sold.",
    minutes: 10,
    updated: "2026-12-18",
    sections: [
      {
        heading: "Set up",
        body: [
          "Hotspot → Agents: add each shop or agent. Hotspot → Voucher batches: create a batch of codes for a package and give it to an agent.",
        ],
      },
      {
        heading: "Agent sales",
        body: [
          "Hotspot → Agent sales shows, for any dates, how many vouchers each agent was given, how many customers used, their value, what is still unsold and what the agent has paid you, with a breakdown by package.",
        ],
      },
      {
        heading: "When a customer buys on the Wi-Fi page",
        body: [
          "Paying with M-Pesa only needs their phone number. To spend credit or reuse an account, NetPort first sends a code to that number, so nobody can spend someone else's credit by typing their number.",
        ],
      },
    ],
  },
  {
    slug: "android-app",
    title: "Your own Android app",
    summary: "Your portal as an Android app with your name, colour and logo.",
    minutes: 10,
    updated: "2026-12-16",
    sections: [
      {
        heading: "Before the build",
        body: [
          "Set your app name, colour and logo in Settings first: the app uses them.",
          "In Settings → Android app, save a package name. It can't change once the app is published.",
        ],
      },
      {
        heading: "After the build",
        body: [
          "NetPort support sends you the signing fingerprint and the download link. Paste both into the same card.",
          "If you publish on Google Play, add the app signing key fingerprint shown in Play Console too, or the app shows an address bar.",
        ],
      },
    ],
  },
  {
    slug: "going-live",
    title: "Going live checklist",
    summary: "Flip from pilot to production without surprising subscribers.",
    minutes: 25,
    updated: "2026-12-16",
    sections: [
      {
        heading: "Payments",
        body: [
          "Daraja production credentials live; sandbox shortcode removed.",
          "Paybill account reference tested with a real KES 1–10 payment.",
          "Support WhatsApp answers within your published SLA.",
        ],
      },
      {
        heading: "Network & ops",
        body: [
          "All production NAS devices online over VPN; quiet hours for mass suspend understood.",
          "Staff trained on tickets, manual restore, and recording bank/cash payments.",
          "Backup export of customers scheduled; ODPC / CA licence numbers recorded for your compliance file.",
        ],
      },
    ],
  },
];

export function docGuideBySlug(slug: string): DocGuide | undefined {
  return ISP_DOC_GUIDES.find((g) => g.slug === slug);
}
