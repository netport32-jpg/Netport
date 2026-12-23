import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Play } from "lucide-react";
import { SITE } from "@/config/site";
import { TRIAL } from "@/config/pricing";
import { FILM } from "./film-info";

/** The words shown in the film, for people who can't watch it. */
const WORDS =
  "Let me ask you something. If you switched off your phone this Sunday, would your ISP still run? Who checks the M‑Pesa message? You. Who switches " +
  "them back on? You. And at night, si it's you they call? You started this to build a business, not to become its switch. A customer who paid, but is " +
  "still offline, won't complain forever. They'll just leave. Same Sunday, with NetPort. Amina pays. She's back online. She gets an SMS with your name " +
  "on it. And you? You didn't touch a thing. Monday, one screen: what came in, who's online, what needs you. The money goes straight to your own " +
  "Paybill. We never hold it. Think about the next estate, not the next phone call. Try it on one router. 14 days free. No card. Biashara iendelee. " +
  "Wewe pumzika.";

/** Nothing but a small picture is downloaded until someone presses play: visitors pay for their data. */
export function Film() {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"idle" | "playing" | "ended">("idle");

  const play = () => {
    const v = video.current;
    if (!v) return;
    v.currentTime = 0;
    setState("playing");
    v.play().catch(() => setState("idle"));
    v.focus({ preventScroll: true });
  };

  useEffect(() => {
    const playFromTop = () => {
      play();
      // After the link's own jump, so the whole picture is on screen.
      setTimeout(() => video.current?.parentElement?.scrollIntoView({ block: "center" }), 50);
    };
    window.addEventListener(FILM.playEvent, playFromTop);
    return () => window.removeEventListener(FILM.playEvent, playFromTop);
  }, []);

  return (
    <section id="film" aria-labelledby="film-title" className="mk-dark scroll-mt-16 py-10 md:py-14">
      <div className="mk-wrap">
        <div className="mk-film-fit">
          <h2 id="film-title" className="mk-film-title">
            If you switched off your phone this Sunday, would your ISP still run?
          </h2>
          <div className="mk-film mt-6">
            <video
              ref={video}
              preload="none"
              playsInline
              controls={state === "playing"}
              aria-label="The NetPort film"
              aria-describedby="film-words"
              tabIndex={state === "playing" ? 0 : -1}
              onEnded={() => {
                if (document.fullscreenElement) void document.exitFullscreen();
                setState("ended");
              }}
            >
              <source src="/site/netport-film-720.mp4" type="video/mp4" media="(max-width: 900px)" />
              <source src="/site/netport-film-1080.mp4" type="video/mp4" />
            </video>
            {state === "idle" && (
              <button type="button" className="mk-film-start" onClick={play}>
                <img src="/site/film-poster.webp" alt="" width={1600} height={900} loading="lazy" />
                <span className="mk-btn mk-btn-go">
                  <Play className="h-5 w-5 fill-current" aria-hidden="true" /> Watch the film <span className="font-medium">{FILM.length}</span>
                </span>
              </button>
            )}
            {state === "ended" && (
              <div className="mk-film-end">
                <p className="mk-h2">Try it on one router.</p>
                <p>{TRIAL.days} days free. No card.</p>
                <div className="flex flex-wrap justify-center gap-3">
                  <Link to={SITE.routes.signup} className="mk-btn mk-btn-go">
                    Start your free trial <span aria-hidden="true">→</span>
                  </Link>
                  <button type="button" className="mk-btn mk-film-again" onClick={play}>
                    Watch again
                  </button>
                </div>
              </div>
            )}
          </div>
          <details className="mk-film-words mt-5">
            <summary>Read it instead</summary>
            <p id="film-words">{WORDS}</p>
          </details>
        </div>
      </div>
    </section>
  );
}
