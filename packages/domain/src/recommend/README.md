# Recommendations ("For you")

Home `GET /api/v1/feed/for-you` and drama `GET /api/v1/drama/feed` rank per viewer (issue #54). Anonymous viewers
get trending (home) or the shelf order (drama), both without NSFW and, for home, without boosted posts.

## How a page is served

1. One RPC to the viewer's `UserHub` (`recommendRead`). Within the cached list (cursor = list id + offset, or a
   first page while the list is younger than `recommend.cache_minutes`) it returns the slice, marks it served and
   that is all: the API then hydrates the ids from D1 replicas as before.
2. Otherwise it returns the profile: interest vector, author affinity (decayed), items served within
   `recommend.seen_hours`, and for the home feed the follow timeline of the last `recommend.max_age_days`.
3. Candidates (`buildList`), in parallel:
   - Vectorize top-K near the interest vector (filtered by `kind`, `nsfw`, `created_at`);
   - recent items by the top `recommend.affinity_authors` authors, plus the follow timeline;
   - posts (home feed only) from the newest 100 under the topics the viewer follows (`account_interests`; topic
     follow on `/t/:tag` and onboarding interests are the same list);
   - trending (`posts.score` / `series.score`, refreshed by the 10-minute cron);
   - `recommend.explore_count` random picks from the newest items.
4. Filters: already served or marked "not interested", own items, NSFW unless the viewer is old enough (`age.min_nsfw`) and opted in,
   `graph.visibility` (private accounts, blocks, mutes), and boosted posts (organic ranking only).
5. Score (`rank.ts`, weights `recommend.weights`), then a greedy fill with a per-author penalty
   (`recommend.author_penalty`) and cap (`recommend.max_per_author`).
6. Boosted posts go into promoted slots, one per `recommend.promoted_every` items, labeled "Promoted" by the client.
7. The list (`recommend.list_size` items) is stored in the UserHub; the first page is returned.

A cursor past the end of a list ranks a new one without the served items; an empty new list ends the feed.

## Signals

The request path only dispatches a `recommend.signal` job; the job reads the item's vector from Vectorize and its
author, and calls `UserHub.recommendSignal`, which adds the unit vector to the decayed interest sum and the weight
to the author's decayed affinity. Weights are `recommend.signals`; half-lives `recommend.interest_half_life_days`
and `recommend.affinity_half_life_days`.

| Signal     | Where                                                     | Feeds                |
| ---------- | --------------------------------------------------------- | -------------------- |
| `like`     | `posts.like`                                              | interest + affinity  |
| `reply`    | `posts.afterPublish` (reply to someone else's post)       | interest + affinity  |
| `bookmark` | `posts.bookmark`                                          | interest + affinity  |
| `follow`   | `graph.follow`, approved follow requests                  | affinity             |
| `visit`    | profile `GET /accounts/u/:username` (each visit adds up)  | affinity             |
| `watched`  | `POST /drama/series/:id/watched`, sent by the player at the end of an episode | interest + affinity |
| `not_interested` | `POST /posts/:id/not-interested` (post menu)        | avoid vector, affinity down, hides the item |
| `not_interested` on subject `account` | `POST /accounts/:id/not-interested` (profile menu "stop recommending") | affinity down, hides the author |

Interactions with one's own items are ignored.

"Not interested" is the one negative signal. In the UserHub it adds the post's vector to a separate decayed `avoid`
sum (same half-life as the interest), subtracts the weight from the author's affinity (which can go below zero; the
affinity feature saturates both ways, and only positive authors feed the affinity source), keeps the item in
`rec_hidden` (the newest 500, never recommended again) and drops the feed's cached list, so the next page is ranked
with the change. On an account it skips the vector, keeps the author in `rec_hidden_authors` (newest 500), whose
items are never recommended (followed authors' posts still reach the Following feed). When ranking, a second Vectorize query near the avoid vector marks neighbours at or above
`recommend.avoid_similarity`, and their score loses `weights.avoid` times that similarity. One summed vector means
several unrelated dislikes blur into each other; the hidden item and the author penalty do not.

## Index sync

`recommend.index { subject, id }` embeds a published post (kinds `post`, `quote`, with text) or a live series
(title + synopsis) and upserts it, or deletes the vector when the item is not eligible any more. It is dispatched on
publish, edit, delete, AI moderation removal (`moderation.scan`), media takedown and series create/update. Account
deletion drops the account's vectors inside the `delete.account` job, before its posts are marked removed.
Stories are not indexed, so their expiry needs nothing. Vector ids are `p:<postId>` and `s:<seriesId>`.

Reads never trust the index: every candidate is re-read from D1 (status, author, NSFW) and hydrated again, so a stale
vector only costs a top-K slot.

## Setup (run once, by hand)

The index must exist, with its metadata indexes, before the first deploy of api and jobs. Vectors inserted before a
metadata index exists are not filterable on that property, so create the metadata indexes first.

```bash
cf vectorize create --name sp-content-vectors --index-config-dimensions 1024 --index-config-metric cosine
cf vectorize metadata-indexes create sp-content-vectors --property-name kind --index-type string
cf vectorize metadata-indexes create sp-content-vectors --property-name nsfw --index-type boolean
cf vectorize metadata-indexes create sp-content-vectors --property-name created_at --index-type number
cf vectorize metadata-indexes create sp-content-vectors --property-name lang --index-type string
```

`scripts/provision.sh` runs the same commands. 1024 dimensions match the default embedding route
(`ai.embed_models.recommend` = `@cf/baai/bge-m3`, multilingual). A model with other dimensions needs a new index.

Metadata per vector: `kind` (`post` | `series`), `nsfw` (boolean), `created_at` (epoch seconds), `lang`
(`zh` | `ja` | `ko` | `en` | empty, from the script), and `author` (not indexed; kept for inspection and future
filters). Four of the ten metadata indexes a Vectorize index allows are used.

Bindings (in `apps/api` and `apps/jobs`): `VECTORS` (Vectorize `sp-content-vectors`) and `RECOMMEND_EVENTS`
(Analytics Engine dataset `sp_recommend`, created on first write). Jobs embeds through `@app/model` with the `AI`
binding. Without the index (local dev) both feeds run on trending, affinity and the follow timeline.

Existing content is not backfilled automatically. After creating the index, call
`POST /api/v1/admin/recommend/reindex/post` and `.../reindex/series` (admin token) with `?cursor=<next>` until `next`
is null; each call queues 500 `recommend.index` jobs.

## Impression and interaction log

Analytics Engine, index = viewer id:

| Event         | blobs                                               | doubles             |
| ------------- | --------------------------------------------------- | ------------------- |
| impression    | `impression`, feed, item id, author id, source       | position, score     |
| interaction   | `interaction`, signal, item id, author id            | signal weight       |

Sources: `vector`, `follow`, `affinity`, `topic`, `trending`, `explore`, `promoted`. Joining impressions to interactions by
viewer and item gives the per-source and per-position interaction rates to tune `recommend.weights` with.

## Admin config (`recommend.*`)

| Key | Default | Meaning |
| --- | --- | --- |
| `recommend.weights` | similarity 3, affinity 2, follow 1.5, freshness 1, engagement 1.5, trending 1, priority 0.5, language 0.5, explore 1, topic 1, avoid 4 | Score weights; each feature is in 0..1 (avoid is subtracted) |
| `recommend.signals` | like 1, reply 2, bookmark 1.5, follow 3, visit 0.5, watched 2, not_interested 3 | Weight per interaction |
| `recommend.avoid_similarity` | 0.6 | Neighbours of the avoid vector at least this similar are ranked lower |
| `recommend.author_penalty` | 0.5 | Multiplier per item already taken from the same author |
| `recommend.max_per_author` | 3 | Hard cap per list |
| `recommend.list_size` | 100 | Items per ranked list |
| `recommend.cache_minutes` | 5 | A first page reuses the cached list this long |
| `recommend.seen_hours` | 72 | Served items are not recommended again for this long |
| `recommend.vector_top_k` | 100 | Vectorize neighbours per refill (max 100) |
| `recommend.affinity_authors` | 30 | Top affinity authors whose recent items are candidates (max 90) |
| `recommend.trending_candidates` | 100 | Trending candidates |
| `recommend.explore_count` | 5 | Random fresh items per list |
| `recommend.max_age_days` | 7 | Posts older than this are not vector, affinity or follow candidates |
| `recommend.freshness_half_life_hours` | 24 | Freshness feature half-life |
| `recommend.interest_half_life_days` | 30 | Interest vector decay |
| `recommend.affinity_half_life_days` | 21 | Author affinity decay |
| `recommend.engagement_prior` | 50 | Views added to the engagement rate denominator |
| `recommend.promoted_every` | 8 | One promoted slot per N items; 0 turns promoted slots off |

Priority placement uses `tiers[n].priority` (Blue, and gold check through `effectiveTier`).

## Cold start

There is no interest picker at sign-up yet, so a new account (no interest vector, no affinity, no follows) gets
trending plus exploration, with the `language` weight preferring items in the account's locale.

## Not done

- "Show less of this" on the drama feed; "not interested" exists for posts only.
- Media alt text is not stored, so posts without text are not embedded.
- Promoted slots rotate boosted posts by end time; impression-priced boost budgets are not metered.
- Interest is one vector for both feeds; a per-feed vector or several interest clusters would serve mixed tastes better.
