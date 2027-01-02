import { Link } from "react-router-dom";
import { docGuideBySlug } from "@/lib/isp-docs";
import { PUBLIC_GUIDES } from "./pages";
import { Part, SitePage, Words } from "./SitePage";

const guides = () => PUBLIC_GUIDES.map((slug) => docGuideBySlug(slug)!);

export function GuidesPage() {
  return (
    <SitePage
      path="/guides"
      heading="Guides for internet providers"
      intro={<p>Taken from the manual our ISPs use. Read them before you sign up, to see exactly what the work is.</p>}
    >
      <Words>
        {guides().map((g) => (
          <Part key={g.slug} title={g.title}>
            <p>{g.summary}</p>
            <p>
              <Link className="mk-link" to={`/guides/${g.slug}`}>
                Read “{g.title}”
              </Link>{" "}
              <span className="mk-muted">About {g.minutes} minutes</span>
            </p>
          </Part>
        ))}
        <p>The other guides, for refunds, outages, staff roles, WhatsApp and every setting, are inside NetPort under Help &amp; guides.</p>
      </Words>
    </SitePage>
  );
}

/** The same words as the guide inside the console, so the two can never disagree. */
export function GuidePage({ slug }: { slug: string }) {
  const g = docGuideBySlug(slug)!;
  const others = guides().filter((o) => o.slug !== slug);
  return (
    <SitePage path={`/guides/${slug}`} heading={g.title} intro={<p>{g.summary}</p>}>
      <Words>
        {g.sections.map((s) => (
          <Part key={s.heading} title={s.heading}>
            {s.intro && <p>{s.intro}</p>}
            {s.steps && (
              <ol>
                {s.steps.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ol>
            )}
            {s.points && (
              <ul>
                {s.points.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            )}
            {s.warn && (
              <p>
                <b>Take care:</b> {s.warn}
              </p>
            )}
            {s.tip && <p>{s.tip}</p>}
          </Part>
        ))}
        {g.fixes && (
          <Part title="Problems and fixes">
            <dl>
              {g.fixes.map((f) => (
                <div key={f.problem} className="mt-5">
                  <dt className="font-semibold">{f.problem}</dt>
                  <dd>{f.fix}</dd>
                </div>
              ))}
            </dl>
          </Part>
        )}
        <Part title="Read next">
          <ul>
            {others.map((o) => (
              <li key={o.slug}>
                <Link className="mk-link" to={`/guides/${o.slug}`}>
                  {o.title}
                </Link>
              </li>
            ))}
            <li>
              <Link className="mk-link" to="/pricing">
                What NetPort costs
              </Link>
            </li>
          </ul>
        </Part>
      </Words>
    </SitePage>
  );
}
