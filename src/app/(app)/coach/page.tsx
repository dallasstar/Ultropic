import CoachClient from "./coach-client";

// The coach thread lives in the shared store (CoachPanelProvider in the app
// shell), seeded by the (app) layout — so the page just renders the view.
export default function CoachPage() {
  return <CoachClient />;
}
