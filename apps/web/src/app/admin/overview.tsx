"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiUrl } from "@/lib/auth-client";

type Organization = {
  id: string;
  name: string;
  billingEmail: string | null;
  subscription: { status: string; minutesUsed: number } | null;
};

type Overview = {
  organizations: Organization[];
  phoneNumbers: number;
  healthLogs: number;
  alerts: number;
};

async function getAdminData<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${apiUrl}/api/v1/admin/${path}`, {
    credentials: "include",
    signal,
  });
  if (!response.ok)
    throw new Error(`Could not load ${path.replaceAll("-", " ")} (${response.status}).`);
  return response.json() as Promise<T>;
}

export function AdminOverview() {
  const [overview, setOverview] = useState<Overview>();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(true);
  const [request, setRequest] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function load() {
      try {
        const [{ organizations }, { phoneNumbers }, { logs }, { alerts }] = await Promise.all([
          getAdminData<{ organizations: Organization[] }>("organizations", signal),
          getAdminData<{ phoneNumbers: unknown[] }>("phone-numbers", signal),
          getAdminData<{ logs: unknown[] }>("provider-health", signal),
          getAdminData<{ alerts: unknown[] }>("alerts", signal),
        ]);
        if (!signal.aborted) {
          setOverview({
            organizations,
            phoneNumbers: phoneNumbers.length,
            healthLogs: logs.length,
            alerts: alerts.length,
          });
        }
      } catch (error) {
        if (!signal.aborted)
          setError(error instanceof Error ? error.message : "Could not load the overview.");
      } finally {
        if (!signal.aborted) setPending(false);
      }
    }

    void load();
    return () => controller.abort();
  }, [request]);

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Platform overview</h1>
          <p className="text-sm text-muted-foreground">
            Dealership groups, telephony, and voice-provider activity.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => {
            setPending(true);
            setError(null);
            setRequest((previous) => previous + 1);
          }}
        >
          {pending ? "Loading…" : "Refresh"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {overview && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              { label: "Organizations", count: overview.organizations.length },
              { label: "Phone numbers", count: overview.phoneNumbers },
              { label: "Recent provider logs", count: overview.healthLogs },
              { label: "Recent alerts", count: overview.alerts },
            ].map(({ label, count }) => (
              <Card key={label} size="sm">
                <CardHeader>
                  <CardTitle className="text-sm font-medium text-muted-foreground">
                    {label}
                  </CardTitle>
                </CardHeader>
                <CardContent className="text-2xl font-semibold tabular-nums">{count}</CardContent>
              </Card>
            ))}
          </div>
          <Card>
            <CardHeader>
              <CardTitle>Organizations</CardTitle>
            </CardHeader>
            <CardContent>
              {overview.organizations.length ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Billing email</TableHead>
                      <TableHead>Subscription</TableHead>
                      <TableHead className="text-right">Minutes used</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {overview.organizations.map((org) => (
                      <TableRow key={org.id}>
                        <TableCell className="font-medium">{org.name}</TableCell>
                        <TableCell>{org.billingEmail ?? "—"}</TableCell>
                        <TableCell>
                          <Badge variant="outline">{org.subscription?.status ?? "None"}</Badge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {org.subscription?.minutesUsed ?? "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <p className="text-sm text-muted-foreground">No organizations yet.</p>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </section>
  );
}
