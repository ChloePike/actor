import { QueryClient } from "@tanstack/react-query";

// Staff act on what they see, so data is refetched on focus rather than cached for long.
export const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: 1 } } });
