"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

type CoachPanelValue = {
  open: boolean;
  workoutId: string | null;
  label: string | null;
  openCoachPanel: (target?: { workoutId?: string; label?: string }) => void;
  closeCoachPanel: () => void;
  clearFocus: () => void;
};

const CoachPanelContext = createContext<CoachPanelValue | null>(null);

export function CoachPanelProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [workoutId, setWorkoutId] = useState<string | null>(null);
  const [label, setLabel] = useState<string | null>(null);

  const openCoachPanel = useCallback(
    (target?: { workoutId?: string; label?: string }) => {
      setWorkoutId(target?.workoutId ?? null);
      setLabel(target?.label ?? null);
      setOpen(true);
    },
    [],
  );
  const closeCoachPanel = useCallback(() => setOpen(false), []);
  const clearFocus = useCallback(() => {
    setWorkoutId(null);
    setLabel(null);
  }, []);

  const value = useMemo(
    () => ({
      open,
      workoutId,
      label,
      openCoachPanel,
      closeCoachPanel,
      clearFocus,
    }),
    [open, workoutId, label, openCoachPanel, closeCoachPanel, clearFocus],
  );

  return (
    <CoachPanelContext.Provider value={value}>
      {children}
    </CoachPanelContext.Provider>
  );
}

export function useCoachPanel(): CoachPanelValue {
  const ctx = useContext(CoachPanelContext);
  if (!ctx) {
    throw new Error("useCoachPanel must be used within CoachPanelProvider");
  }
  return ctx;
}
