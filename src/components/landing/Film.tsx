import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Play } from "lucide-react";
import { SITE } from "@/config/site";
import { TRIAL } from "@/config/pricing";
import { FEATURES_FILM, FILM } from "./film-info";

interface FilmProps {
  id: string;
  title: string;
  /** What the player is called for screen readers. */
  label: string;
  length: string;
  /** File names in /site: `<file>-720.mp4`, `<file>-1080.mp4`. */
  file: string;
  poster: string;
  /** The film's words, for people who can't watch it. */
  words: string;
  /** Starts this film from elsewhere on the page. */
  playEvent?: string;
}

const FIRST_WORDS =
  "Let me ask you something. If you switched off your phone this Sunday, would your ISP still run? Who checks the M‑Pesa message? You. Who switches " +
  "them back on? You. And at night, si it's you they call? You started this to build a business, not to become its switch. A customer who paid, but is " +
  "still offline, won't complain forever. They'll just leave. Same Sunday, with NetPort. Amina pays. She's back online. She gets an SMS with your name " +
  "on it. And you? You didn't touch a thing. Monday, one screen: what came in, who's online, what needs you. The money goes straight to your own " +
  "Paybill. We never hold it. Think about the next estate, not the next phone call. Try it on one router. 14 days free. No card. Biashara iendelee. " +
  "Wewe pumzika.";

const FEATURES_WORDS =
  "Every billing system can collect your money. That part is easy. Then it leaves the rest to you: the messages, the staff, the customers who quietly go. " +
  "It's nine at night, and a customer says her internet is down. On your WhatsApp, the NetPort assistant replies. It checks her account, tells her what's " +
  "wrong, and helps her pay, in English, Swahili, even Sheng. And when she wants a person, it passes her to your team. Each person on your team sees only " +
  "what their job needs. Support can help a customer, but can't refund one. A technician can fix a router, but can't open your books. And you can always " +
  "see who did what, and when. Your customers get an app with your name on it. They tap renew, enter their M‑Pesa PIN, and carry on watching. After a " +
  "visit, they rate the technician. If something is bothering them, they tell you on WhatsApp, so you hear it while you can still fix it. Connecting your " +
  "MikroTik? Paste one line, and watch it come online. Already using another system? Bring your customers with you: their packages, their balances, and " +
  "the days they've already paid for. You check everything before it goes in, and for a full day, you can undo it. Any system can collect a payment. " +
  "NetPort helps you run everything that comes after. Try it on one router. Free for 14 days, and you don't need a card. The WhatsApp assistant is part of " +
  "the Pro plan and the free trial.";

export function Film() {
  return (
    <FilmSection
      id="film"
      title="If you switched off your phone this Sunday, would your ISP still run?"
      label="The NetPort film"
      length={FILM.length}
      file="netport-film"
      poster="film-poster.webp"
      words={FIRST_WORDS}
      playEvent={FILM.playEvent}
    />
  );
}

export function FeaturesFilm() {
  return (
    <FilmSection
      id="features-film"
      title="Any system can collect the money. See what NetPort does next."
      label="The NetPort features film"
      length={FEATURES_FILM.length}
      file="netport-features"
      poster="features-poster.webp"
      words={FEATURES_WORDS}
    />
  );
}

/** Nothing but a small picture is downloaded until someone presses play: visitors pay for their data. */
function FilmSection({ id, title, label, length, file, poster, words, playEvent }: FilmProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"idle" | "playing" | "ended">("idle");

  const play = () => {
    const v = video.current;
    if (!v) return;
    // Two films on one page must never talk over each other.
    document.querySelectorAll<HTMLVideoElement>(".mk-film video").forEach((other) => other !== v && other.pause());
    v.currentTime = 0;
    setState("playing");
    v.play().catch(() => setState("idle"));
    v.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!playEvent) return;
    const playFromTop = () => {
      play();
      // After the link's own jump, so the whole picture is on screen.
      setTimeout(() => video.current?.parentElement?.scrollIntoView({ block: "center" }), 50);
    };
    window.addEventListener(playEvent, playFromTop);
    return () => window.removeEventListener(playEvent, playFromTop);
  }, [playEvent]);

  return (
    <section id={id} aria-labelledby={`${id}-title`} className="mk-dark scroll-mt-16 py-10 md:py-14">
      <div className="mk-wrap">
        <div className="mk-film-fit">
          <h2 id={`${id}-title`} className="mk-film-title">
            {title}
          </h2>
          <div className="mk-film mt-6">
            <video
              ref={video}
              preload="none"
              playsInline
              controls={state === "playing"}
              aria-label={label}
              aria-describedby={`${id}-words`}
              tabIndex={state === "playing" ? 0 : -1}
              onEnded={() => {
                if (document.fullscreenElement) void document.exitFullscreen();
                setState("ended");
              }}
            >
              <source src={`/site/${file}-720.mp4`} type="video/mp4" media="(max-width: 900px)" />
              <source src={`/site/${file}-1080.mp4`} type="video/mp4" />
            </video>
            {state === "idle" && (
              <button type="button" className="mk-film-start" onClick={play}>
                <img src={`/site/${poster}`} alt="" width={1600} height={900} loading="lazy" />
                <span className="mk-btn mk-btn-go">
                  <Play className="h-5 w-5 fill-current" aria-hidden="true" /> Watch the film <span className="font-medium">{length}</span>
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
            <p id={`${id}-words`}>{words}</p>
          </details>
        </div>
      </div>
    </section>
  );
}
