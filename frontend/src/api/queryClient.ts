import { QueryClient } from "@tanstack/react-query";

/** By default TanStack Query pauses work while offline, so the snapshot and local-save fallbacks would never run. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      mutations: { networkMode: "always" },
      queries: {
        networkMode: "always",
        refetchOnReconnect: true,
        retry: 0,
        refetchOnWindowFocus: false,
      },
    },
  });
}
