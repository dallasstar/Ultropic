"use client";

import CoachThread from "./coach-thread";
import type { Msg } from "./use-coach-chat";

export default function CoachClient({
  initialMessages,
}: {
  initialMessages: Msg[];
}) {
  return (
    <div className="coach-view">
      <header className="top">
        <h1>Coach</h1>
        <p className="meta">
          Ask about your plan, how you feel, or race-day strategy. Your coach
          knows your training.
        </p>
      </header>
      <CoachThread initialMessages={initialMessages} showIntro variant="page" />
    </div>
  );
}
