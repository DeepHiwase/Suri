import { ConsoleShell } from "@/components/console-shell";
import { AdminOverview } from "./overview";

export default function AdminPage() {
  return (
    <ConsoleShell admin>
      <AdminOverview />
    </ConsoleShell>
  );
}
