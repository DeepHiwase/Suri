"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

export function ConsoleShell({
  children,
  admin = false,
}: {
  children: ReactNode;
  admin?: boolean;
}) {
  const router = useRouter();
  const { data: session, error, isPending, refetch } = authClient.useSession();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  useEffect(() => {
    if (!isPending && !error && !session) router.replace("/login");
  }, [isPending, error, session, router]);

  if (error) {
    return (
      <main className="mx-auto my-auto space-y-3 p-6 text-center">
        <p role="alert">Could not verify your session.</p>
        <Button variant="outline" onClick={() => void refetch()}>
          Try again
        </Button>
      </main>
    );
  }

  if (isPending || !session) {
    return (
      <p role="status" className="mx-auto my-auto p-6 text-muted-foreground">
        Checking session…
      </p>
    );
  }

  const isSuperAdmin = session.user.role === "super_admin";

  async function signOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      const result = await authClient.signOut();
      if (result.error) throw new Error();
      router.replace("/login");
    } catch {
      setSignOutError("Could not sign out. Try again.");
      setSigningOut(false);
    }
  }

  return (
    <div className="flex flex-1 flex-col bg-muted/30">
      <header className="border-b bg-background">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-4">
          <div className="flex items-center gap-3">
            <span className="font-semibold tracking-tight">Suri</span>
            {isSuperAdmin && <Badge variant="secondary">Super admin</Badge>}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm text-muted-foreground">{session.user.email}</span>
            <Button variant="outline" size="sm" onClick={signOut} disabled={signingOut}>
              {signingOut ? "Signing out…" : "Sign out"}
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl space-y-4 px-6 py-8">
        {signOutError && (
          <p role="alert" className="text-sm text-destructive">
            {signOutError}
          </p>
        )}
        {admin && !isSuperAdmin ? (
          <div className="space-y-3">
            <h1 className="text-xl font-semibold">Access denied</h1>
            <p className="text-muted-foreground">This page requires the super-admin role.</p>
            <Link href="/dashboard" className={buttonVariants({ variant: "outline" })}>
              Back to workspace
            </Link>
          </div>
        ) : (
          <>
            {!admin && isSuperAdmin && (
              <Link href="/admin" className={buttonVariants({ variant: "outline" })}>
                Open super-admin console
              </Link>
            )}
            {children}
          </>
        )}
      </main>
    </div>
  );
}
