/**
 * Removes personal data and secrets from text that leaves the app: logs, alerts, error reports.
 * It is a second net, not a licence: code still must not put a password in a message.
 */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const SECRET_NAME = '[\\w-]*(?:password|passwd|passkey|secret|api_?key|access_?key|consumer_?key|private_?key|token|authorization)';

const RULES: [RegExp, string | ((...m: string[]) => string)][] = [
  // Values of a failed database query: names, phones and amounts of real customers. A log line is JSON, so stop at its closing quote.
  [/(params: ?)(?:\\.|[^"\\])+/g, '$1[removed]'],
  [/(Key \([^)]*\)=\()[^)]*\)/g, '$1[removed])'],
  [/(\w+:\/\/)[^\s/"@]+@/g, '$1[removed]@'],
  [/\b(Bearer|Basic) [\w.~+/=-]+/g, '$1 [removed]'],
  [new RegExp(`("${SECRET_NAME}\\\\?"\\s*:\\s*\\\\?")(?:\\\\.|[^"\\\\])*`, 'gi'), '$1[removed]'],
  [new RegExp(`\\b(${SECRET_NAME}=)[^\\s&"',;]+`, 'gi'), '$1[removed]'],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  // A number on its own in a log line must stay valid JSON.
  [/(":)(?:254|0)[17]\d{8}(?=[,}\]])/g, '$1"[phone]"'],
  [/(?<![\w.-])(?:\+?254[ -]?|0)[17]\d{2}[ -]?\d{3}[ -]?\d{3}(?!\w)/g, '[phone]'],
  // M-Pesa receipt: ten capitals and digits, always both.
  [/\b(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z0-9]{10}\b/g, '[code]'],
  // Any long part with a digit in it is treated as a key; record ids stay, they are needed to find the fault.
  [new RegExp(`${UUID.source}|[A-Za-z0-9_-]{20,}`, 'gi'), (part) => (UUID.test(part) || !/\d/.test(part) ? part : '[token]')],
];

export function scrubText(text: string): string {
  return RULES.reduce((t, [pattern, by]) => t.replace(pattern, by as string), text);
}
