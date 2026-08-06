import { redirect } from "next/navigation";

// The app is editor-only now — the marketing landing page was removed.
// Root redirects into the projects list.
export default function Home() {
  redirect("/projects");
}
