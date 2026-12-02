import { lazy, type ReactNode, Suspense } from "react";
import { AUTH_MODE } from "./store";

// Privy is only loaded when configured, so the simulated build stays small.
const PrivyAuth = lazy(() => import("./PrivyAuth").then((m) => ({ default: m.PrivyAuth })));

export function AuthRoot({ children }: { children: ReactNode }) {
  if (AUTH_MODE === "sim") return <>{children}</>;
  return (
    <Suspense fallback={null}>
      <PrivyAuth>{children}</PrivyAuth>
    </Suspense>
  );
}
