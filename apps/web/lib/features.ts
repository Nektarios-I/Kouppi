/** Features the server can switch on (docs/LATER_FEATURES.md). Everything is off until it says otherwise. */
import { useEffect } from "react";
import { create } from "zustand";
import { accountApi } from "@/lib/accountApi";

type Features = {
  tables: boolean;
  seasons: boolean;
  tournaments: boolean;
  notifications: boolean;
  pushKey: string | null;
  loaded: boolean;
};

export const useFeatures = create<Features>(() => ({
  tables: false,
  seasons: false,
  tournaments: false,
  notifications: false,
  pushKey: null,
  loaded: false,
}));

export async function loadFeatures(): Promise<void> {
  if (useFeatures.getState().loaded) return;
  const reply = await accountApi<Partial<Features>>("features");
  if (!reply.ok) return; // asked again on the next page
  const { tables, seasons, tournaments, notifications, pushKey } = reply.data;
  useFeatures.setState({
    tables: tables === true,
    seasons: seasons === true,
    tournaments: tournaments === true,
    notifications: notifications === true && !!pushKey,
    pushKey: pushKey ?? null,
    loaded: true,
  });
}

/** What is on, for components that show it. */
export function useServerFeatures(): Features {
  useEffect(() => {
    void loadFeatures();
  }, []);
  return useFeatures();
}
