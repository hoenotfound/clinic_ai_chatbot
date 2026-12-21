import { useLayoutEffect, useRef } from "react";
import { portalReloadGuards } from "./portalRefreshPolicy.js";

export function usePortalReloadGuard(name, safe) {
  const latest = useRef(safe);
  // A layout effect updates the live guard before a timer can observe the
  // newly rendered composer. The callback may inspect current draft/queue refs.
  useLayoutEffect(() => { latest.current = safe; });
  useLayoutEffect(() => portalReloadGuards.register(name, () => latest.current()), [name]);
}
