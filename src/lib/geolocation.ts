/** One high-accuracy GPS fix from the browser, with plain-English errors. */
export function currentPosition(timeoutMs = 20_000): Promise<{ lat: number; lng: number; accuracyM: number }> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject(new Error("This browser can't share a location."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: round(p.coords.latitude), lng: round(p.coords.longitude), accuracyM: Math.round(p.coords.accuracy) }),
      (err) =>
        reject(
          new Error(
            err.code === err.PERMISSION_DENIED
              ? "Location is blocked. Allow it for this site in your browser settings and try again."
              : err.code === err.TIMEOUT
                ? "Getting your location took too long. Step outside or turn on GPS and try again."
                : "Couldn't get your location. Turn on GPS and try again.",
          ),
        ),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
    );
  });
}

/** ~10 cm: more digits only add noise. */
const round = (v: number) => Math.round(v * 1e6) / 1e6;
