import { QueryClient } from "@tanstack/react-query";
import { ApiError, onMeFromRefresh } from "./api.ts";
import { keepContent } from "./content-cache.ts";
import { keepLastScreen } from "./persist.ts";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
      refetchOnWindowFocus: false,
    },
  },
});

keepLastScreen(queryClient);
keepContent(queryClient);
onMeFromRefresh((me) => queryClient.setQueryData(["me"], me));
