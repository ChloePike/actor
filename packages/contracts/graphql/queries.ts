/** Persisted GraphQL documents. Clients send only the ID; the server never parses ad-hoc queries. */
export const PERSISTED_QUERIES = {
  ProfileScreen: /* GraphQL */ `
    query ProfileScreen($username: String!) {
      profile(username: $username) {
        id kind username displayName avatar verified bio
        creator { id username }
        followers following posts viewerFollows
        characters { id username displayName }
        recentPosts(first: 20) { id text nsfw createdAt likes replies reposts liked media { url kind width height } }
      }
    }
  `,
} as const;

export type PersistedQueryId = keyof typeof PERSISTED_QUERIES;
