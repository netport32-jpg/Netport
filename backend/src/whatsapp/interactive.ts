/**
 * WhatsApp interactive messages (reply buttons and lists), built for the Cloud API shape that
 * Meta and 360dialog share. Limits from Meta: up to 3 buttons with titles up to 20 characters;
 * a list of up to 10 rows with titles up to 24 characters; body up to 1024 characters.
 */
export interface InteractiveChoice {
  id: string;
  title: string;
}

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

export function interactivePayload(body: string, choices: InteractiveChoice[], listButton = 'Choose'): Record<string, unknown> | null {
  const items = choices.slice(0, 10);
  if (!items.length) return null;
  const text = cut(body || 'Choose an option', 1024);
  if (items.length <= 3 && items.every((c) => c.title.length <= 20)) {
    return { type: 'button', body: { text }, action: { buttons: items.map((c) => ({ type: 'reply', reply: { id: c.id.slice(0, 256), title: c.title } })) } };
  }
  return {
    type: 'list',
    body: { text },
    action: { button: cut(listButton, 20), sections: [{ title: 'Options', rows: items.map((c) => ({ id: c.id.slice(0, 200), title: cut(c.title, 24) })) }] },
  };
}

/** The same choices as plain text, for Twilio and anywhere buttons can't be sent. */
export function choicesAsText(body: string, choices: InteractiveChoice[]): string {
  return [body, '', ...choices.slice(0, 10).map((c, i) => `${i + 1}. ${c.title}`), '', 'Reply with a number.'].join('\n').trim();
}
