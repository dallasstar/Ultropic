"use client";

import CoachThread from "./coach-thread";

export default function CoachClient() {
  return (
    <div className="coach-view" data-screenshot-target="coach">
      <header className="top">
        <h1>Coach</h1>
        <p className="meta">
          Ask about your plan, how you feel, or race-day strategy. Your coach
          knows your training.
        </p>
      </header>
      <CoachThread variant="page" showIntro />
    </div>
  );
}
