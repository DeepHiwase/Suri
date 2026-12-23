import { adminClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

export const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

export const authClient = createAuthClient({
  baseURL: apiUrl,
  fetchOptions: { credentials: "include" },
  plugins: [adminClient()],
});
