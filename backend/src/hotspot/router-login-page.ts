/**
 * The login.html the router serves to a device that is not logged in. It hands the device to the
 * hosted portal along with the MikroTik variables it needs to log in after payment.
 *
 * RouterOS fills `$(...)` before serving. `$(chap-id)` / `$(chap-challenge)` are octal-escaped
 * byte strings meant for a JS string literal (as MikroTik's own md5.js uses them), so the page
 * hex-encodes them in sloppy-mode JS: the portal then answers the challenge without the router
 * page ever doing crypto. Without JS, the meta refresh still reaches the portal (PAP login).
 */
export function routerLoginPage(portalBase: string, nasId: string): string {
  const base = `${portalBase.replace(/\/$/, '')}/hotspot/${encodeURIComponent(nasId)}`;
  const query = 'mac=$(mac-esc)&ip=$(ip)&login=$(link-login-only-esc)&orig=$(link-orig-esc)&err=$(error-esc)';
  const plain = `${base}?${query}`;
  return [
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<meta http-equiv="refresh" content="2;url=${plain}"><title>Connecting…</title>`,
    '<script>',
    'var id="$(chap-id)",ch="$(chap-challenge)";',
    'function hx(s){var o="",i,c;for(i=0;i<s.length;i++){c=s.charCodeAt(i)&255;o+=(c<16?"0":"")+c.toString(16)}return o}',
    `var u="${plain}";`,
    'if(id&&ch){u+="&cid="+hx(id)+"&cch="+hx(ch)}',
    'location.replace(u);',
    '</script></head>',
    `<body style="font-family:system-ui,sans-serif;padding:2rem;text-align:center">Connecting… <a href="${plain}">Continue</a></body></html>`,
  ].join('\n');
}
