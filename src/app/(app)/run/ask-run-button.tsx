"use client";

import CoachChatIcon from "../coach-chat-icon";
import { useCoachPanel } from "../coach-panel-context";

// Opens the coach panel focused on this run's plan workout (matched runs only).
export default function AskRunButton({
  workoutId,
  label,
}: {
  workoutId: string;
  label: string;
}) {
  const { openCoachPanel } = useCoachPanel();
  return (
    <button
      className="coach-ask"
      type="button"
      onClick={() => openCoachPanel({ workoutId, label })}
    >
      <CoachChatIcon size={15} />
      Ask about this run
    </button>
  );
}
