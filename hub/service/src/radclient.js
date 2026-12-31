// @ts-check
/**
 * What the router replied to a disconnect or speed change. A refusal (NAK) is a reply too: usually
 * the customer has no session there. The exit code can't tell it from silence, so read the output:
 * radclient writes a "Received" line only for a reply that carries the router's own secret.
 * @param {string} stdout
 */
export function routerReply(stdout) {
  const answer = /^Received (?:Disconnect|CoA)-(ACK|NAK) Id /m.exec(stdout)?.[1];
  return { acked: answer === 'ACK', answered: answer !== undefined };
}
