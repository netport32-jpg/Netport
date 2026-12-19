import type { Lang, PortalPackage } from "./types";

/** Portal UI strings. ISP-written copy (headline, promo…) comes from the theme instead. */
const STRINGS = {
  en: {
    loading: "Loading…",
    offline: "You seem to be offline. We'll retry automatically.",
    retry: "Try again",
    packages: "Packages",
    buy: "Buy",
    popular: "Popular",
    yourPackage: "Your package",
    phoneLabel: "M-Pesa phone number",
    phoneHint: "e.g. 0712 345 678",
    phoneInvalid: "Enter a valid Safaricom number, e.g. 0712 345 678.",
    offersOptIn: "Send me offers by SMS (optional). Reply STOP any time.",
    outageTitle: "Known problem in this area",
    pay: (amount: string) => `Pay ${amount} with M-Pesa`,
    payNoStk: "Online payment is not available here yet. Please ask staff for help.",
    back: "Back",
    waitingTitle: "Check your phone",
    waitingBody: (amount: string) => `Enter your M-Pesa PIN to pay ${amount}. Keep this page open.`,
    waitingSlow: "Still waiting for M-Pesa. If you already paid, you'll connect as soon as it confirms.",
    failedTitle: "Payment not completed",
    failedBody: "The M-Pesa request was cancelled or timed out. You were not charged.",
    expiredBody: "We didn't hear back from M-Pesa in time. If money left your account, use “Already paid?”.",
    tryAgain: "Try again",
    connecting: "Connecting you…",
    paidNoDevice: "Payment received. Your Wi-Fi login has been sent to you by SMS.",
    welcomeBack: "Welcome back",
    activeUntil: (when: string) => `Active until ${when}`,
    expired: "Your package has ended. Pick a package to continue.",
    connect: "Connect",
    haveVoucher: "Have a Wi-Fi voucher?",
    useVoucher: "Use a voucher",
    voucherTitle: "Enter your voucher",
    voucherCode: "Voucher code",
    voucherCodeHint: "e.g. KAS-7K3M-9PQR",
    voucherPin: "PIN (only if your card has one)",
    voucherSubmit: "Connect",
    voucherOffline: "We can't reach the server, but your router may still accept the voucher.",
    voucherInvalid: "Enter the code exactly as printed on the card.",
    promoLabel: "Promo code",
    promoPlaceholder: "Enter code",
    promoApplied: "Code will be applied at checkout",
    alreadyPaid: "Already paid or bought on another phone?",
    alreadyPaidCta: "Log in with your phone number",
    sendCode: "Send code",
    codeLabel: "Code sent by SMS",
    codeSent: (phone: string) => `We sent a 6-digit code to ${phone}. It can take a minute.`,
    verify: "Verify",
    codeInvalid: "That code didn't work. Check the SMS and try again.",
    devicesTitle: "Device limit reached",
    devicesBody: "Your package allows a limited number of devices. Remove one to use this device.",
    remove: "Remove",
    lastSeen: (when: string) => `Last seen ${when}`,
    never: "not yet",
    support: "Support",
    call: "Call",
    whatsapp: "WhatsApp",
    terms: "Terms of service",
    poweredBy: "Powered by NetPort",
    language: "Kiswahili",
    unknownError: "Something went wrong. Please try again.",
    validity: { minutes: ["minute", "minutes"], hours: ["hour", "hours"], days: ["day", "days"], months: ["month", "months"] },
    upTo: "up to",
    devices: (n: number) => (n === 1 ? "1 device" : `${n} devices`),
  },
  sw: {
    loading: "Inapakia…",
    offline: "Inaonekana huna mtandao. Tutajaribu tena.",
    retry: "Jaribu tena",
    packages: "Vifurushi",
    buy: "Nunua",
    popular: "Maarufu",
    yourPackage: "Kifurushi chako",
    phoneLabel: "Nambari ya M-Pesa",
    phoneHint: "mf. 0712 345 678",
    phoneInvalid: "Weka nambari sahihi ya Safaricom, mf. 0712 345 678.",
    offersOptIn: "Nitumie ofa kwa SMS (si lazima). Jibu STOP wakati wowote.",
    outageTitle: "Tatizo linalojulikana eneo hili",
    pay: (amount: string) => `Lipa ${amount} kwa M-Pesa`,
    payNoStk: "Malipo ya mtandaoni hayapatikani hapa bado. Tafadhali omba msaada kwa mhudumu.",
    back: "Rudi",
    waitingTitle: "Angalia simu yako",
    waitingBody: (amount: string) => `Weka PIN yako ya M-Pesa kulipa ${amount}. Usifunge ukurasa huu.`,
    waitingSlow: "Bado tunasubiri M-Pesa. Kama umeshalipa, utaunganishwa mara itakapothibitisha.",
    failedTitle: "Malipo hayakukamilika",
    failedBody: "Ombi la M-Pesa lilisitishwa au muda uliisha. Hukutozwa pesa.",
    expiredBody: "Hatukupata jibu la M-Pesa kwa wakati. Kama pesa imetoka, tumia “Umeshalipa?”.",
    tryAgain: "Jaribu tena",
    connecting: "Tunakuunganisha…",
    paidNoDevice: "Malipo yamepokelewa. Maelezo ya kuingia yametumwa kwa SMS.",
    welcomeBack: "Karibu tena",
    activeUntil: (when: string) => `Inatumika hadi ${when}`,
    expired: "Kifurushi chako kimeisha. Chagua kifurushi kuendelea.",
    connect: "Unganisha",
    haveVoucher: "Una vocha ya Wi-Fi?",
    useVoucher: "Tumia vocha",
    voucherTitle: "Weka vocha yako",
    voucherCode: "Nambari ya vocha",
    voucherCodeHint: "mfano KAS-7K3M-9PQR",
    voucherPin: "PIN (ikiwa kadi yako ina PIN)",
    voucherSubmit: "Unganisha",
    voucherOffline: "Hatuwezi kufikia seva, lakini ruta yako bado inaweza kukubali vocha.",
    voucherInvalid: "Andika nambari kama ilivyochapishwa kwenye kadi.",
    promoLabel: "Msimbo wa ofa",
    promoPlaceholder: "Weka msimbo",
    promoApplied: "Msimbo utatumika wakati wa kulipa",
    alreadyPaid: "Umeshalipa au ulinunua kwa simu nyingine?",
    alreadyPaidCta: "Ingia kwa nambari yako ya simu",
    sendCode: "Tuma msimbo",
    codeLabel: "Msimbo uliotumwa kwa SMS",
    codeSent: (phone: string) => `Tumetuma msimbo wa tarakimu 6 kwa ${phone}. Unaweza kuchukua dakika moja.`,
    verify: "Thibitisha",
    codeInvalid: "Msimbo huo haukufanya kazi. Angalia SMS ujaribu tena.",
    devicesTitle: "Idadi ya vifaa imefikiwa",
    devicesBody: "Kifurushi chako kina kikomo cha vifaa. Ondoa kimoja ili kutumia kifaa hiki.",
    remove: "Ondoa",
    lastSeen: (when: string) => `Mara ya mwisho ${when}`,
    never: "bado",
    support: "Msaada",
    call: "Piga simu",
    whatsapp: "WhatsApp",
    terms: "Masharti ya huduma",
    poweredBy: "Inaendeshwa na NetPort",
    language: "English",
    unknownError: "Kuna hitilafu. Tafadhali jaribu tena.",
    validity: { minutes: ["dakika", "dakika"], hours: ["saa", "saa"], days: ["siku", "siku"], months: ["mwezi", "miezi"] },
    upTo: "hadi",
    devices: (n: number) => (n === 1 ? "kifaa 1" : `vifaa ${n}`),
  },
} as const;

export type Strings = (typeof STRINGS)["en"];
export const t = (lang: Lang): Strings => STRINGS[lang] as Strings;

export const money = (kes: number) => `KES ${kes.toLocaleString("en-KE")}`;

export function validityText(lang: Lang, v: PortalPackage["validity"]): string {
  const [one, many] = t(lang).validity[v.unit];
  // Swahili puts the number after the unit ("saa 1", "siku 7").
  return lang === "sw" ? `${v.value === 1 ? one : many} ${v.value}` : `${v.value} ${v.value === 1 ? one : many}`;
}

export function speedText(p: Pick<PortalPackage, "speedMbps" | "uploadMbps">): string {
  return p.uploadMbps && p.uploadMbps !== p.speedMbps ? `${p.speedMbps}/${p.uploadMbps} Mbps` : `${p.speedMbps} Mbps`;
}

export function dateText(lang: Lang, iso: string): string {
  return new Date(iso).toLocaleString(lang === "sw" ? "sw-KE" : "en-KE", { weekday: "short", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" });
}

/** Accepts 07…, 01…, +254…, 254… → 2547…/2541… (the API's canonical form), else null. */
export function normalizePhone(raw: string): string | null {
  const d = raw.replace(/[\s()-]/g, "").replace(/^\+/, "");
  const m = /^(?:254|0)?([17]\d{8})$/.exec(d);
  return m ? `254${m[1]}` : null;
}
