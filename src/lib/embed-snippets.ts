/**
 * Copy-paste code that puts an ISP's "get our app" banner or button on their own website, for the
 * language the site is built with. Everything loads one script (backend/src/tenancy/public-embed.ts):
 * the banner shows itself; the button fills any <div data-netport-install></div>.
 */
export type EmbedKind = "banner" | "button";

export interface EmbedTarget {
  scriptUrl: string;
  installUrl: string;
  kind: EmbedKind;
  /** Button words. Empty = "Get the app" / "Pakua programu" by the page's language. */
  label?: string;
}

export interface EmbedPlatform {
  id: string;
  name: string;
  /** Where the code goes, in the order to do it. */
  steps: (kind: EmbedKind) => string[];
  files: (t: EmbedTarget) => { name: string; code: string }[];
}

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** A string literal that is safe in JavaScript, also inside an HTML <script>. */
const js = (s: string) => JSON.stringify(s).replace(/</g, "\\u003c");
const php = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

const tag = (t: EmbedTarget) => `<script src="${attr(t.scriptUrl)}"${t.kind === "button" ? ' data-mode="button"' : ""} async></script>`;
const spot = (t: EmbedTarget, close = "></div>") =>
  `<div data-netport-install${t.label?.trim() ? ` data-label="${attr(t.label.trim())}"` : ""}${close}`;
const buttonFile = (t: EmbedTarget, close?: string) => (t.kind === "button" ? [{ name: "Where the button goes", code: spot(t, close) }] : []);

/** One shared layout file holds the tag; the button spot goes on any page. Most server-side languages work like this. */
function layout(id: string, name: string, file: string, note?: string): EmbedPlatform {
  return {
    id,
    name,
    steps: (k) => [
      `Open ${file}, the file every page shares${note ? ` (${note})` : ""}.`,
      "Paste the script line just before </body>.",
      ...(k === "button" ? ["Paste the button line on the page where you want the button."] : []),
      "Publish your site.",
    ],
    files: (t) => [{ name: file, code: `  ${tag(t)}\n</body>` }, ...buttonFile(t)],
  };
}

/** Adds the script from code, for tools that drop extra attributes from a <script> tag. */
const loader = (t: EmbedTarget) =>
  `(function () {
  var s = document.createElement("script");
  s.src = ${js(t.scriptUrl)};
  s.async = true;${t.kind === "button" ? '\n  s.setAttribute("data-mode", "button");' : ""}
  document.body.appendChild(s);
})();`;

/** Builders where pages are put together on screen, not in files. */
function builder(id: string, name: string, where: string, button: string): EmbedPlatform {
  return {
    id,
    name,
    steps: (k) => [where, "Paste the code for all pages, at the end of the body, then save.", ...(k === "button" ? [button] : []), "Publish your site."],
    files: (t) => [{ name: "Code for all pages", code: tag(t) }, ...buttonFile(t)],
  };
}

const effect = (t: EmbedTarget) => `  const src = ${js(t.scriptUrl)};
  if (document.querySelector(\`script[src="\${src}"]\`)) return;
  const s = document.createElement("script");
  s.src = src;
  s.async = true;${t.kind === "button" ? '\n  s.dataset.mode = "button";' : ""}
  document.body.appendChild(s);`;
const indent = (s: string, by = "  ") => s.replace(/^(?=.)/gm, by);

export const EMBED_PLATFORMS: EmbedPlatform[] = [
  layout("html", "HTML", "index.html", "repeat for each page if you have no shared footer"),
  {
    id: "wordpress",
    name: "WordPress",
    steps: (k) => [
      "In WordPress go to Appearance → Theme File Editor → functions.php, or use the free WPCode plugin and add a PHP snippet.",
      "Paste the code at the end and save.",
      ...(k === "button" ? ["On any page or post, add a Shortcode block with [netport_app]."] : []),
    ],
    files: (t) => [
      {
        name: "functions.php",
        code: `add_action('wp_footer', function () {\n    echo ${php(tag(t))};\n});${
          t.kind === "button" ? `\n\nadd_shortcode('netport_app', function () {\n    return ${php(spot(t))};\n});` : ""
        }`,
      },
      ...(t.kind === "button" ? [{ name: "Shortcode block", code: "[netport_app]" }] : []),
    ],
  },
  layout("php", "PHP", "footer.php"),
  layout("laravel", "Laravel", "resources/views/layouts/app.blade.php"),
  {
    id: "react",
    name: "React",
    steps: (k) => [
      "Save this as src/InstallApp.jsx.",
      k === "button" ? "Put <InstallApp /> where you want the button." : "Put <InstallApp /> once, in App.jsx.",
    ],
    files: (t) => [
      {
        name: "src/InstallApp.jsx",
        code: `import { useEffect } from "react";

export default function InstallApp() {
  useEffect(() => {
${indent(effect(t))}
  }, []);
  return ${t.kind === "button" ? spot(t, " />") : "null"};
}`,
      },
    ],
  },
  {
    id: "nextjs",
    name: "Next.js",
    steps: (k) => [
      "Add the Script line to app/layout.tsx (or pages/_app.tsx), inside <body>.",
      ...(k === "button" ? ["Put the button line in the page where you want it."] : []),
    ],
    files: (t) => [
      {
        name: "app/layout.tsx",
        code: `import Script from "next/script";\n\n// inside <body>, after {children}\n<Script src=${js(t.scriptUrl)}${t.kind === "button" ? ' data-mode="button"' : ""} strategy="afterInteractive" />`,
      },
      ...buttonFile(t, " />"),
    ],
  },
  {
    id: "vue",
    name: "Vue",
    steps: (k) => [
      "Save this as src/components/InstallApp.vue.",
      k === "button" ? "Import it and put <InstallApp /> where you want the button." : "Import it and put <InstallApp /> once, in App.vue.",
    ],
    files: (t) => [
      {
        name: "src/components/InstallApp.vue",
        code: `<script setup>
import { onMounted } from "vue";

onMounted(() => {
${effect(t)}
});
</script>

<template>
  ${t.kind === "button" ? spot(t) : "<span hidden></span>"}
</template>`,
      },
    ],
  },
  {
    id: "nuxt",
    name: "Nuxt",
    steps: (k) => ["Add this to the <script setup> of app.vue.", ...(k === "button" ? ["Put the button line in the page template where you want it."] : [])],
    files: (t) => [
      {
        name: "app.vue",
        code: `useHead({\n  script: [{ src: ${js(t.scriptUrl)}, async: true, ${t.kind === "button" ? '"data-mode": "button", ' : ""}tagPosition: "bodyClose" }],\n});`,
      },
      ...buttonFile(t),
    ],
  },
  layout("angular", "Angular", "src/index.html"),
  layout("svelte", "Svelte", "src/app.html", "index.html without SvelteKit"),
  layout("django", "Python (Django)", "templates/base.html"),
  layout("flask", "Python (Flask)", "templates/base.html"),
  {
    id: "rails",
    name: "Ruby on Rails",
    steps: (k) => [
      "Open app/views/layouts/application.html.erb and paste the script line just before </body>.",
      ...(k === "button" ? ["Paste the button line in the view where you want it."] : []),
      "Deploy.",
    ],
    files: (t) => [
      {
        name: "application.html.erb",
        code: `  <%= javascript_include_tag ${js(t.scriptUrl)}, async: true${t.kind === "button" ? ', "data-mode": "button"' : ""} %>\n</body>`,
      },
      ...buttonFile(t),
    ],
  },
  layout("dotnet", "C# (ASP.NET)", "Views/Shared/_Layout.cshtml", "Pages/Shared/_Layout.cshtml in Razor Pages"),
  layout("java", "Java (Spring, JSP)", "src/main/resources/templates/layout.html", "footer.jsp in a JSP site"),
  layout("node", "Node.js (Express)", "views/footer.ejs", "or your Handlebars or Pug layout"),
  layout("go", "Go", "templates/layout.html"),
  builder("wix", "Wix", "In Wix open Settings → Custom Code → Add Custom Code (needs a connected domain).", "Wix can't hold the button line: add a normal Wix button and link it to the address under “Plain link”."),
  builder("shopify", "Shopify", "Online Store → Themes → Edit code → theme.liquid. Paste just before </body>.", "Add a Custom Liquid section and paste the button line."),
  builder("squarespace", "Squarespace", "Settings → Developer Tools → Code Injection → Footer.", "Add a Code block to the page and paste the button line."),
  builder("webflow", "Webflow", "Site settings → Custom code → Footer code.", "Add a Code Embed element and paste the button line."),
  {
    id: "gtm",
    name: "Google Tag Manager",
    steps: (k) => [
      "New tag → Custom HTML, and paste the code.",
      "Trigger: All Pages (DOM Ready). Publish the container.",
      ...(k === "button" ? ["Put the button line in the page itself: Tag Manager can't place it for you."] : []),
    ],
    files: (t) => [{ name: "Custom HTML tag", code: `<script>\n${loader(t)}\n</script>` }, ...buttonFile(t)],
  },
  {
    id: "link",
    name: "Plain link",
    steps: () => [
      "Works anywhere that takes a link: any website, Facebook, WhatsApp, an SMS, a poster.",
      "It opens a page that installs the app on the phone, or shows how.",
    ],
    files: (t) => [
      { name: "Address", code: t.installUrl },
      { name: "HTML link", code: `<a href="${attr(t.installUrl)}" target="_blank" rel="noopener">${attr(t.label?.trim() || "Get the app")}</a>` },
    ],
  },
];

/** Everything a web developer needs, as one message to paste into WhatsApp or an email. */
export function developerMessage(p: EmbedPlatform, t: EmbedTarget, isp: string): string {
  return [
    `Please add the ${isp} app ${t.kind} to our website (${p.name}).`,
    "",
    ...p.steps(t.kind).map((s, i) => `${i + 1}. ${s}`),
    ...p.files(t).flatMap((f) => ["", `${f.name}:`, f.code]),
    "",
    `If the site has a Content-Security-Policy, allow ${new URL(t.scriptUrl).origin} in script-src and img-src.`,
    `To check it: the ${t.kind} should open ${t.installUrl}`,
  ].join("\n");
}
