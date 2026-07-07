import { useEffect, useState } from "preact/hooks";
import { Sets } from "./screens/Sets";
import { Upload } from "./screens/Upload";
import { Review } from "./screens/Review";
import { Results } from "./screens/Results";

type Route = { screen: string; params: string[] };

function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  return { screen: parts[0] || "sets", params: parts.slice(1) };
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));

  useEffect(() => {
    const onHashChange = () => setRoute(parseHash(location.hash));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const tab = (href: string, label: string, screen: string) => (
    <a href={href} class={route.screen === screen ? "active" : ""}>
      {label}
    </a>
  );

  return (
    <>
      <nav class="topnav">
        {tab("#/sets", "Sets", "sets")}
        {tab("#/upload", "Upload & process", "upload")}
        {tab("#/review", "Review", "review")}
        {tab("#/results", "Results", "results")}
      </nav>
      <main>
        {route.screen === "sets" && <Sets />}
        {route.screen === "upload" && <Upload setId={route.params[0]} />}
        {route.screen === "review" && (
          <Review setId={route.params[0]} sheetId={route.params[1]} />
        )}
        {route.screen === "results" && <Results setId={route.params[0]} />}
        {!["sets", "upload", "review", "results"].includes(route.screen) && (
          <p>Unknown screen "{route.screen}".</p>
        )}
      </main>
    </>
  );
}
