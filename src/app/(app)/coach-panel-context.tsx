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
export type CoachActionStatus =
  | "proposed"
  | "accepted"
  | "applied"
  | "undone"
  | "rejected";
// Mirror of the server CoachActionView (lib/coach/agent.ts) — keep in sync.
export type CoachAction = {
  id: string;
  tool: string;
  tier: number;
  status: CoachActionStatus;
  reason: string | null;
};
export type ActionVerb = "accept" | "dismiss" | "undo";
export type Msg = {
  id: string;
  role: "user" | "coach";
  content: string;
  adaptations?: Adaptation[] | null;
  action?: CoachAction | null;
};

const ADAPT_SENTINEL = "␞__ULTROPIC_ADAPT__␞";
const ACTION_SENTINEL = "␞__ULTROPIC_ACTION__␞";
const POLL_MS = 15000;

// Visible text is everything before the EARLIEST control sentinel, so neither
// the adaptation summary nor the action payload ever renders as chat.
function visibleText(acc: string): string {
  let cut = acc.length;
  const a = acc.indexOf(ADAPT_SENTINEL);
  if (a >= 0) cut = Math.min(cut, a);
  const b = acc.indexOf(ACTION_SENTINEL);
  if (b >= 0) cut = Math.min(cut, b);
  return stripCitations(acc.slice(0, cut));
}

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
  resolveCard: (actionId: string, verb: ActionVerb) => Promise<void>;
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
  const resolvingRef = useRef<Set<string>>(new Set());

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
          const visible = visibleText(acc);
          setMessages((prev) =>
            prev.map((m) => (m.id === streamId ? { ...m, content: visible } : m)),
          );
        }
        const cleaned = visibleText(acc);

        // Peel the two control sentinels (emitted in order: text, ADAPT, ACTION).
        let adaptations: Adaptation[] | null = null;
        const ai = acc.indexOf(ADAPT_SENTINEL);
        const ci = acc.indexOf(ACTION_SENTINEL);
        if (ai >= 0) {
          const end = ci > ai ? ci : acc.length;
          try {
            adaptations = JSON.parse(
              acc.slice(ai + ADAPT_SENTINEL.length, end),
            ) as Adaptation[];
          } catch {
            adaptations = null;
          }
        }
        let action: CoachAction | null = null;
        if (ci >= 0) {
          try {
            action = JSON.parse(acc.slice(ci + ACTION_SENTINEL.length)) as CoachAction;
          } catch {
            action = null;
          }
        }

        if (!cleaned && !adaptations?.length && !action) {
          throw new Error("The coach did not respond. Try again.");
        }
        setMessages((prev) =>
          prev.map((m) =>
            m.id === streamId ? { ...m, content: cleaned, adaptations, action } : m,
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

  // Accept / Dismiss / Undo a coach action card. Optimistic: flip the card's
  // status immediately, POST, reconcile with the server's verdict, revert on
  // failure. The plan edit itself runs server-side under the per-user lock.
  const resolveCard = useCallback(
    async (actionId: string, verb: ActionVerb) => {
      // Guard against a second verb firing while the first is still in flight
      // (e.g. tapping Accept then Undo before the accept's mutation commits).
      if (resolvingRef.current.has(actionId)) return;
      resolvingRef.current.add(actionId);
      const optimistic: CoachActionStatus =
        verb === "accept" ? "applied" : verb === "dismiss" ? "rejected" : "undone";
      const prior =
        messagesRef.current.find((m) => m.action?.id === actionId)?.action?.status ??
        "proposed";
      const patch = (status: CoachActionStatus, adaptations?: Adaptation[]) =>
        setMessages((prev) =>
          prev.map((m) =>
            m.action?.id === actionId
              ? {
                  ...m,
                  action: { ...m.action, status },
                  ...(adaptations?.length ? { adaptations } : {}),
                }
              : m,
          ),
        );
      patch(optimistic);
      try {
        const res = await fetch(`/api/coach/actions/${actionId}/${verb}`, {
          method: "POST",
        });
        if (!res.ok) throw new Error();
        const data = (await res.json()) as {
          status?: CoachActionStatus;
          adaptations?: Adaptation[];
          error?: "mutation_failed";
          syncError?: string;
        };
        // The mutation rolled back: the server reverted the card to 'proposed'.
        // Reflect that and tell the runner so they can tap to retry — never leave
        // a phantom "applied/Undo" for a change that didn't land.
        if (data.error === "mutation_failed") {
          patch(data.status ?? "proposed");
          setError("That didn't go through — tap to try again.");
        } else {
          patch(data.status ?? optimistic, verb === "accept" ? data.adaptations : undefined);
          if (data.syncError) {
            setError("Plan changed, but watch sync failed. Try watch sync again from the dashboard.");
          }
        }
      } catch {
        patch(prior);
      } finally {
        resolvingRef.current.delete(actionId);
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
        // Reconcile card status for actions resolved on another device. Only
        // advance a still-'proposed' card to a terminal status — never the
        // reverse — so this never fights an in-flight optimistic update.
        const ares = await fetch("/api/coach/actions");
        if (ares.ok) {
          const adata = (await ares.json()) as { actions?: CoachAction[] };
          const byId = new Map(
            (adata.actions ?? []).map((a) => [a.id, a.status] as const),
          );
          setMessages((prev) => {
            let changed = false;
            const next = prev.map((m) => {
              if (m.action?.status === "proposed") {
                const s = byId.get(m.action.id);
                if (s && s !== "proposed") {
                  changed = true;
                  return { ...m, action: { ...m.action, status: s } };
                }
              }
              return m;
            });
            return changed ? next : prev;
          });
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
    () => ({ messages, sending, error, send, resolveCard }),
    [messages, sending, error, send, resolveCard],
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
