/**
 * RADIUS Acct-Terminate-Cause (RFC 2866 §5.10) in words a subscriber understands (§20).
 * Unknown causes fall back to a neutral phrase rather than the raw code.
 */
const PLAIN: Readonly<Record<string, string>> = {
  'User-Request': 'Disconnected from your router or device',
  'Lost-Carrier': 'Signal lost',
  'Lost-Service': 'Connection to the network was lost',
  'Idle-Timeout': 'Idle for too long',
  'Session-Timeout': 'Session time limit reached',
  'Admin-Reset': 'Disconnected by the ISP',
  'Admin-Reboot': 'Network maintenance restart',
  'Port-Error': 'Connection error',
  'NAS-Error': 'Network equipment error',
  'NAS-Request': 'Ended by the network',
  'NAS-Reboot': 'Network equipment restarted',
  'Port-Unneeded': 'Ended by the network',
  'Port-Preempted': 'Ended by the network',
  'Port-Suspended': 'Ended by the network',
  'Service-Unavailable': 'Service unavailable',
  Callback: 'Reconnected',
  'User-Error': 'Login problem',
  'Host-Request': 'Your router reconnected',
  'Supplicant-Restart': 'Your router restarted',
  'Reauthentication-Failure': 'Login check failed',
  'Port-Reinit': 'Connection reset',
  'Port-Administratively-Disabled': 'Disconnected by the ISP',
};

export function disconnectReason(cause: string | null | undefined, stopped: boolean): string | null {
  if (!stopped) return null;
  if (!cause) return 'Session ended';
  return PLAIN[cause] ?? 'Session ended';
}
