import { useState } from "react";
import { InboxThreadNavigationContext } from "../context/InboxThreadNavigationContext";
import Sidebar from "./Sidebar";

export default function Layout({ children }) {
  const [mobileInboxThreadOpen, setMobileInboxThreadOpen] = useState(false);
  return (
    <InboxThreadNavigationContext.Provider value={setMobileInboxThreadOpen}>
      <div className="flex h-dvh overflow-hidden">
        <Sidebar mobileInboxThreadOpen={mobileInboxThreadOpen} />
        <main className="flex-1 min-w-0 h-dvh overflow-hidden">{children}</main>
      </div>
    </InboxThreadNavigationContext.Provider>
  );
}
