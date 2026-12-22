// What NetPort is worth to an ISP, what it costs us, and what each price leaves over.
// Run: node scripts/pricing-model.mjs      Change the assumptions here, never the results in the docs.
const A = {
  homePrice: 2_000, // KES a home customer pays the ISP per month
  unpaidShare: 0.02, // customers who today stay online without paying (missed or late switch-off)
  hotspotLeak: 0.05, // hotspot sales lost today to shared codes and uncounted vouchers
  minutesPerPayment: 3, // find the payment, match it, switch on, reply
  minutesPerComplaint: 8,
  complaintsPer100: 6, // a month, that an outage SMS or the app would have answered
  ispStaffHour: 300, // KES, about 50,000 a month
  supportHour: 350, // KES, our support person, about 60,000 a month with employer contributions
  supportHours: [1.5, 2.5, 4, 8], // per month, for the four ISP sizes below
  serverPerHome: 0.6, // KES a month: database, hub, storage, backups
  paymentFee: 0.015, // Paystack on what ISPs pay us
};
const ISPS = [
  { name: "Small", home: 80, hotspot: 20_000, share: 0.4 },
  { name: "Middle", home: 300, hotspot: 40_000, share: 0.4 },
  { name: "Large", home: 800, hotspot: 60_000, share: 0.15 },
  { name: "Very large", home: 2_500, hotspot: 150_000, share: 0.05 },
];
const bands = (n, b) => b.reduce((s, [upTo, rate], i) => s + Math.max(0, Math.min(n, upTo) - (i ? b[i - 1][0] : 0)) * rate, 0);
const starter = (i) => (i.home <= 500 ? Math.max(1_000, i.home * 25 + i.hotspot * 0.025) : Infinity);
const growth = (i) => Math.max(5_000, bands(i.home, [[1_500, 20], [Infinity, 15]]) + i.hotspot * 0.02);
const PRICES = {
  "Today (ISP picks the cheaper of Starter and Growth)": (i) => Math.min(starter(i), growth(i)),
  "Recommended (one plan, rate falls with size)": (i) => Math.max(1_500, bands(i.home, [[500, 25], [2_000, 20], [Infinity, 15]]) + i.hotspot * 0.025),
};
const FIXED = {
  "Founder alone": { servers: 14_000, "accountant, licences, tools": 20_000, "transport, airtime, visits": 25_000, "founder's pay": 80_000 },
  "Founder + support person + developer": { servers: 25_000, "accountant, licences, tools": 35_000, "transport, airtime, visits": 40_000, "founder's pay": 120_000, "support person (50,000 + 7.5%)": 53_750, "developer (120,000 + 7.5%)": 129_000 },
};

const k = (n) => Math.round(n).toLocaleString("en-KE").padStart(9);
const value = (i) => {
  const leak = i.home * A.unpaidShare * A.homePrice + i.hotspot * A.hotspotLeak;
  const time = ((i.home * A.minutesPerPayment + (i.home / 100) * A.complaintsPer100 * A.minutesPerComplaint) / 60) * A.ispStaffHour;
  return leak + time;
};
const serve = (i, n, price) => A.supportHours[n] * A.supportHour + i.home * A.serverPerHome + price * A.paymentFee;

for (const [label, price] of Object.entries(PRICES)) {
  console.log(`\n${label}\n${"ISP".padEnd(12)}${["homes", "worth", "price", "cost", "left", "price/worth"].map((h) => h.padStart(12)).join("")}`);
  let avg = 0;
  ISPS.forEach((i, n) => {
    const p = price(i), c = serve(i, n, p);
    avg += i.share * (p - c);
    console.log(i.name.padEnd(12) + [k(i.home), k(value(i)), k(p), k(c), k(p - c), `${Math.round((p / value(i)) * 100)}%`].map((x) => x.padStart(12)).join(""));
  });
  const rev = ISPS.reduce((s, i) => s + i.share * price(i), 0);
  console.log(`Average ISP pays ${k(rev)}, leaves ${k(avg)}`);
  for (const [team, f] of Object.entries(FIXED)) {
    const t = Object.values(f).reduce((a, b) => a + b, 0);
    console.log(`  ${team}: ${k(t)} a month -> break-even ${Math.ceil(t / avg)} ISPs; 30% profit at ${Math.ceil(t / (avg - 0.3 * rev))} ISPs`);
  }
}
console.log("\nWhat if we are wrong? Recommended price, break-even with the team of three:");
const rec = PRICES["Recommended (one plan, rate falls with size)"], team = Object.values(FIXED["Founder + support person + developer"]).reduce((a, b) => a + b, 0);
const be = (homes, hours) => Math.ceil(team / ISPS.reduce((s, i, n) => { const j = { ...i, home: i.home * homes }; const p = rec(j); return s + i.share * (p - serve(j, n, p) - A.supportHours[n] * (hours - 1) * A.supportHour); }, 0));
console.log(`  as assumed ${be(1, 1)}; ISPs half the size ${be(0.5, 1)}; support takes twice as long ${be(1, 2)}; both ${be(0.5, 2)}`);
