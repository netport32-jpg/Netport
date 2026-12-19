import { ros } from '../script-generator';

/** Upload chunk size: well under the 32 KiB /file/read limit and RouterOS's ~64 KiB variable cap. */
export const DISCOVERY_CHUNK_BYTES = 16_384;
/** Refuse absurd uploads (a large ISP's export is well under 2 MB). */
export const DISCOVERY_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Read-only discovery script (MASTER_PLAN §29 step 1). It changes nothing on the router:
 * exports the configuration (with secrets, which the import needs), uploads it in chunks over
 * HTTPS with a single-use token, and deletes the temporary file. Needs RouterOS 7.13+ (/file/read).
 * URLs use path segments only: "?" is special in RouterOS input.
 */
export function generateDiscoveryScript(input: { apiUrl: string; token: string }): string {
  const base = `${input.apiUrl.replace(/\/$/, '')}/r/discovery`;
  return `# NetPort discovery: read-only. Exports this router's configuration once and uploads it to
# your NetPort dashboard so you can review what will be imported. Nothing is changed.
{
:local v [/system resource get version]
:local dot [:find $v "."]
:local major [:tonum [:pick $v 0 $dot]]
:local minor 0
:local i ($dot + 1)
:while ([:typeof [:tonum [:pick $v $i]]] = "num") do={ :set minor ($minor * 10 + [:tonum [:pick $v $i]]); :set i ($i + 1) }
:if ($major < 7 || ($major = 7 && $minor < 13)) do={ :error "NetPort: discovery needs RouterOS 7.13 or newer (this router runs $v)" }

:local base ${ros(base)}
:local auth ${ros(`Authorization: Bearer ${input.token}`)}
:local file "np-discovery"
:local name ($file . ".rsc")
/export terse show-sensitive file=$file
:delay 2s
:local size [/file get $name size]
:local chunk ${DISCOVERY_CHUNK_BYTES}
:local part 0
:for off from=0 to=($size - 1) step=$chunk do={
  :local data ([/file read file=$name offset=$off chunk-size=$chunk as-value]->"data")
  /tool fetch url=($base . "/part/" . $part . "/" . $size) http-method=post http-header-field=($auth . ",Content-Type: application/octet-stream") http-data=$data output=none
  :set part ($part + 1)
}
/tool fetch url=($base . "/finish/" . $part . "/" . $size) http-method=post http-header-field=$auth http-data="" output=none
/file remove $name
:put "NetPort: configuration uploaded. Return to your dashboard to review it."
}
`;
}
