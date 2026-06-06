"use client";

import CoachChatIcon from "../coach-chat-icon";
import { useCoachPanel } from "../coach-panel-context";

// Opens the coach panel focused on this session — by plan workout (matched /
// plan days) or by activity (self-directed runs).
export default function AskRunButton({
  workoutId,
  activityId,
  label,
  text,
}: {
  workoutId?: string;
  activityId?: string;
  label: string;
  text: string;
}) {
  const { openCoachPanel } = useCoachPanel();
  return (
    <button
      className="coach-ask"
      type="button"
      onClick={() => openCoachPanel({ workoutId, activityId, label })}
    >
      <CoachChatIcon size={15} />
      {text}
    </button>
  );
}
