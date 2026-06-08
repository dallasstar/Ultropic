"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { stripCitations } from "@/lib/coach/strip-citations";

export type Adaptation = { date: string; summary: string };
export type Msg = {
  id: string;
  role: "user" | "coach";
  content: string;
  adaptations?: Adaptation[] | null;
};

const ADAPT_SENTINEL = "␞__ULTROPIC_ADAPT__␞";
const POLL_MS = 15000;

function coachCount(msgs: Msg[]): number {
  return msgs.filter((m) => m.role === "coach").length;
}

// Panel/UI state — changes rarely, so consumers like Today/Week (which only
// need openCoachPanel) don't re-render while a reply streams.
export type CoachFocus = {
  workoutId?: string | null;
  activityId?: string | null;
};

type PanelValue = {
  open: boolean;
  workoutId: string | null;
  activityId: string | null;
  label: string | null;
  openCoachPanel: (
    target?: { workoutId?: string; activityId?: string; label?: string },
  ) => void;
  closeCoachPanel: () => void;
  clearFocus: () => void;
};

// Thread state — the single source of truth for the conversation; changes per
// streamed token, consumed only by <CoachThread>.
type ThreadValue = {
  messages: Msg[];
  sending: boolean;
  error: string;
  send: (text: string, focus?: CoachFocus) => Promise<void>;
};

const PanelContext = createContext<PanelValue | null>(null);
const ThreadContext = createContext<ThreadValue | null>(null);

export function CoachPanelProvider({
  initialMessages,
  children,
}: {
  initialMessages: Msg[];
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [workoutId, setWorkoutId] = useState<string | null>(null);
  const [activityId, setActivityId] = useState<string | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>(initialMessages);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  const sendingRef = useRef(false);

  const openCoachPanel = useCallback(
    (target?: { workoutId?: string; activityId?: string; label?: string }) => {
      setWorkoutId(target?.workoutId ?? null);
      setActivityId(target?.activityId ?? null);
      setLabel(target?.label ?? null);
      setOpen(true);
    },
    [],
  );
  const closeCoachPanel = useCallback(() => setOpen(false), []);
  const clearFocus = useCallback(() => {
    setWorkoutId(null);
    setActivityId(null);
    setLabel(null);
  }, []);

  const send = useCallback(
    async (text: string, focus?: CoachFocus) => {
      const message = text.trim();
      if (!message || sendingRef.current) return;
      sendingRef.current = true;
      setError("");
      setSending(true);

      const streamId = `c-${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        { id: `u-${Date.now()}`, role: "user", content: message },
        { id: streamId, role: "coach", content: "" },
      ]);

      try {
        const res = await fetch("/api/coach/message", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message,
            ...(focus?.workoutId ? { workoutId: focus.workoutId } : {}),
            ...(focus?.activityId ? { activityId: focus.activityId } : {}),
          }),
        });
        if (!res.ok || !res.body) {
          const payload = (await res.json().catch(() => null)) as
            | { error?: string }
            | null;
          throw new Error(payload?.error ?? "The coach could not respond.");
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let acc = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          acc += decoder.decode(value, { stream: true });
          const visible = stripCitations(acc.split(ADAPT_SENTINEL)[0]);
          setMessages((prev) =>
            prev.map((m) => (m.id === streamId ? { ...m, content: visible } : m)),
          );
        }
        const [textPart, jsonPart] = acc.split(ADAPT_SENTINEL);
        let adaptations: Adaptation[] | null = null;
        if (jsonPart) {
          try {
            adaptations = JSON.parse(jsonPart) as Adaptation[];
          } catch {
            adaptations = null;
          }
        }
        const cleaned = stripCitations(textPart);
        if (!cleaned && !adaptations?.length) {
          throw new Error("The coach did not respond. Try again.");
        }
        setMessages((prev) =>
          prev.map((m) =>
            m.id === streamId ? { ...m, content: cleaned, adaptations } : m,
          ),
        );
      } catch (e) {
        setMessages((prev) => prev.filter((m) => m.id !== streamId));
        setError(e instanceof Error ? e.message : "The coach could not respond.");
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [],
  );

  // Poll for coach-initiated messages (plan milestones, post-run feedback) and
  // pop the panel open when one arrives while closed. Visible-tab only; skipped
  // while sending so it never clobbers an in-flight stream. The current store
  // is the watermark: if the server has more coach messages than we hold, they
  // are new → sync and (if closed) pop.
  useEffect(() => {
    const tick = async () => {
      if (sendingRef.current) return;
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const res = await fetch("/api/coach/messages");
        if (!res.ok) return;
        const data = (await res.json()) as { messages?: Msg[] };
        const server = Array.isArray(data.messages) ? data.messages : [];
        if (coachCount(server) > coachCount(messagesRef.current)) {
          setMessages(server);
          if (!openRef.current) openCoachPanel();
        }
      } catch {
        // ignore transient poll failures
      }
    };
    const id = setInterval(tick, POLL_MS);
    return () => clearInterval(id);
  }, [openCoachPanel]);

  const panelValue = useMemo(
    () => ({
      open,
      workoutId,
      activityId,
      label,
      openCoachPanel,
      closeCoachPanel,
      clearFocus,
    }),
    [
      open,
      workoutId,
      activityId,
      label,
      openCoachPanel,
      closeCoachPanel,
      clearFocus,
    ],
  );
  const threadValue = useMemo(
    () => ({ messages, sending, error, send }),
    [messages, sending, error, send],
  );

  return (
    <PanelContext.Provider value={panelValue}>
      <ThreadContext.Provider value={threadValue}>
        {children}
      </ThreadContext.Provider>
    </PanelContext.Provider>
  );
}

export function useCoachPanel(): PanelValue {
  const ctx = useContext(PanelContext);
  if (!ctx) {
    throw new Error("useCoachPanel must be used within CoachPanelProvider");
  }
  return ctx;
}

export function useCoachThread(): ThreadValue {
  const ctx = useContext(ThreadContext);
  if (!ctx) {
    throw new Error("useCoachThread must be used within CoachPanelProvider");
  }
  return ctx;
}
