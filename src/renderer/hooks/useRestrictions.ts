import { useEffect, useState } from "react";
import { EMPTY_RESTRICTIONS, type Restrictions } from "../../shared/restrictions";

type RestrictionsApi = { getRestrictions?: () => Promise<Restrictions> };

let pending: Promise<Restrictions> | null = null;

function loadRestrictions(): Promise<Restrictions> {
  if (!pending) {
    const api = (window as unknown as { electronAPI?: RestrictionsApi }).electronAPI;
    pending = (api?.getRestrictions?.() ?? Promise.resolve(EMPTY_RESTRICTIONS)).catch(
      () => EMPTY_RESTRICTIONS,
    );
  }
  return pending;
}

/** Org restrictions from restriction plugins. Cosmetic only; the main process enforces them. */
export function useRestrictions(): Restrictions {
  const [restrictions, setRestrictions] = useState<Restrictions>(EMPTY_RESTRICTIONS);
  useEffect(() => {
    let cancelled = false;
    void loadRestrictions().then((value) => {
      if (!cancelled) setRestrictions(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return restrictions;
}
