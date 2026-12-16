# packages/model

The one model layer of the repo. Every model call (Character replies, the reply harness's utility calls, memory
extraction, comments, auto-posts, text moderation, embeddings) goes through a `ModelProvider` built by
`createModel()`. Nothing else talks to a model vendor; the only `AI.run` call is in the Workers AI backend.

## Purposes

Each call names a purpose; admin config routes each purpose to a backend and a model id, so a model or vendor
changes without a deploy (`ConfigCache`).

| Purpose      | Used by                                                                 |
|--------------|-------------------------------------------------------------------------|
| `reply`      | Character chat replies, rewrites after review, check-ins                |
| `classify`   | reading the person's turn (crisis, heavy, task, flirt, language ...)    |
| `check`      | review checks: history support, explicit guard, constitution            |
| `owncheck`   | reading the Character's own texts before they go (pressure, role ...)   |
| `locate`     | which country's crisis line to give                                     |
| `memory`     | memory extraction and scrubbing forgotten notes out of summaries        |
| `night`      | nightly pass: recap, story, dream, first text, feeling (and its check), sorting the notes |
| `comment`    | proactive comments                                                      |
| `post`       | auto-posts                                                              |
| `moderation` | text moderation of personas, posts, comments and answers (label vocabulary, JSON) |
| `moderation_image` | image moderation (a vision model, same label vocabulary)           |
| `image_text`       | text and QR code read from an uploaded picture (vision), for the image spam scan |
| `copy`       | copywriting help in the post composer (rewrite, expand, shorten, hashtags; JSON) |

A request may carry `images` (data: URLs, sent with the last user message as content parts) and `schema` (a JSON
Schema for the answer). Both backends map them to the OpenAI-style `image_url` parts and `json_schema` response format.

Embeddings: `embed(texts, purpose)`; the only embed purpose is `memory` (recall by meaning).

## Config keys

| Key               | Shape                                                        | Default                                   |
|-------------------|--------------------------------------------------------------|-------------------------------------------|
| `ai.models`       | `{ [purpose]: { provider: "workers-ai" \| "openai", model, hedge?, timeoutMs? } }` | every purpose: `openai` / `deepseek/deepseek-v4.1-flash-us` (reads images too) |
| `ai.embed_models` | `{ memory: { provider, model } }`                            | Workers AI `@cf/baai/bge-m3` (1024 dims)  |
| `ai.openai`       | `{ baseUrl, retries }`                                       | `{ baseUrl: "https://api.hyperouter.app/v1", retries: 1 }` |
| `ai.timeout_ms`   | number                                                       | 30000                                     |
| `ai.media_models` | `{ [media purpose]: { provider: "hyperouter", model, seconds? } }` | images and video on Hyperouter (Seedream, Seedance 4-15 s) |
| `ai.hyperouter`   | `{ baseUrl }`                                                | `https://api.hyperouter.app/v1`           |

A stored value is merged over the defaults per purpose, so admin config only needs the purposes it changes.
Changing the embedding model means a new Vectorize index with matching dimensions.

## Backends

- `workers-ai`: the app injects the `AI` binding as `{ run(model, input) }`.
- `openai`: any OpenAI-compatible chat completions endpoint at `ai.openai.baseUrl` (Hyperouter by default), keyed by
  the `LLM_API_KEY` secret. With no base URL or no key the backend is off and routes to it fail.
- `ScriptedProvider`: deterministic, for tests.

## Generated media

`createMedia(config, { apiKey, onCall })` returns `image` and `startVideo` / `video` / `videoContent`, routed by media
purpose (`image`, `image_ref`, `video`). A video route's `seconds: [min, max]` clamps the requested length, so an
admin switching to another model (`alibaba/wan3.0`, up to 30 s) sets its range with it.

- `hyperouter`: images (`/images/generations`, or `/images/edits` with reference pictures, which must be public
  https URLs) and asynchronous video (`/videos`, polled until done; the content link is valid for minutes, so the
  caller copies it to R2 at once). Keyed by `LLM_API_KEY`; every billed call carries an `Idempotency-Key`.
- `ScriptedMedia`: a pixel and a finished video, for tests and local dev.

## Reporting

`createModel(config, { onCall })` reports each call after it settles. The jobs Worker writes it to the
`MODEL_CALLS` Analytics Engine dataset: index `purpose`; blobs `purpose, model, ok|failed, served model`; doubles
`input tokens, cached input tokens, output tokens, cost (USD), latency (ms)`.
