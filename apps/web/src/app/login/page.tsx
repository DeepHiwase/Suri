"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";

export default function LoginPage() {
  const router = useRouter();
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);

    const form = new FormData(event.currentTarget);
    const email = String(form.get("email")).trim();
    const password = String(form.get("password"));

    try {
      const result = creatingAccount
        ? await authClient.signUp.email({ email, password, name: String(form.get("name")).trim() })
        : await authClient.signIn.email({ email, password });

      if (result.error) {
        setError(result.error.message ?? "Authentication failed.");
        return;
      }

      const session = await authClient.getSession();
      if (session.error || !session.data) {
        setError("Could not verify your session. Please sign in again.");
        return;
      }

      router.replace(session.data.user.role === "super_admin" ? "/admin" : "/dashboard");
    } catch {
      setError("Could not reach the sign-in service. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="grid flex-1 place-items-center bg-muted/40 p-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-xl">Suri</CardTitle>
          <CardDescription>
            {creatingAccount ? "Create your Suri account." : "Sign in to your Suri workspace."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={submit} className="grid gap-4">
            {creatingAccount && (
              <div className="grid gap-2">
                <Label htmlFor="name">Name</Label>
                <Input id="name" name="name" autoComplete="name" required />
              </div>
            )}
            <div className="grid gap-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" name="email" type="email" autoComplete="username" required />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete={creatingAccount ? "new-password" : "current-password"}
                required
              />
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button type="submit" disabled={pending}>
              {pending ? "Please wait…" : creatingAccount ? "Create account" : "Sign in"}
            </Button>
          </form>
          <Button
            variant="ghost"
            className="w-full"
            disabled={pending}
            onClick={() => {
              setError(null);
              setCreatingAccount(!creatingAccount);
            }}
          >
            {creatingAccount ? "Back to sign in" : "Create an account"}
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
