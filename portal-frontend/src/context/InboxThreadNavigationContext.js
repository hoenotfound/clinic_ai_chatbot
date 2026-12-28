import { createContext, useContext } from "react";

// Inbox reports whether its mobile conversation thread is actually visible.
export const InboxThreadNavigationContext = createContext(() => {});

export function useSetInboxThreadOpen() {
  return useContext(InboxThreadNavigationContext);
}
