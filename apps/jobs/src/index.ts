import { createLogger, type Job } from "@app/core";
import { JOB_MAX_RETRIES } from "@app/core";
import { deleteAccount, exportAccount, postPrivacy, postPrivacyBackfill } from "./handlers/account.ts";
import * as character from "./handlers/character.ts";
import * as content from "./handlers/character-content.ts";
import * as creation from "./handlers/creation.ts";
import * as social from "./handlers/character-social.ts";
import { sendOtp, staffAlert } from "./handlers/email.ts";
import { fanoutPost, notifySubscribers } from "./handlers/fanout.ts";
import { deleteObjects, hold, image, refreshSeries, transcode } from "./handlers/media.ts";
import { postWrite, writeLost } from "./handlers/posts.ts";
import { reportCheck, scan } from "./handlers/moderation.ts";
import { notifyBatch, type NotifyJob } from "./handlers/notify.ts";
import { announcementPush, pushDigest, pushSend } from "./handlers/push.ts";
import * as recommend from "./handlers/recommend.ts";
import { conversationBackfill, extract, night, nightScan, queueNight, syncVectors } from "./handlers/memory.ts";
import { accountsBackfill, indexForSearch } from "./handlers/search.ts";
import { processPayout, processRefund } from "@app/domain/commerce";
import { runHeatPool } from "@app/domain/creator";
import { refundTakedown, searchBackfill } from "@app/domain/drama";
import { shorten } from "@app/domain/links";
import { recordViews } from "@app/domain/posts";
import { flushModelUsage } from "./adapters/ai.ts";
import { purge } from "./adapters/edge-cache.ts";
import { LOCALES } from "@app/i18n";
import { refreshPost, refreshProfile, refreshScope } from "@app/domain/publiccache";
import { subscribed as referralSubscribed } from "@app/domain/referrals";
import { jobCtx } from "./ctx.ts";
import { videoLost } from "@app/domain/creation";
import { everyMinute, everyTenMinutes } from "./scheduled.ts";

export { Transcoder } from "./transcoder.ts";

const log = createLogger({ worker: "jobs" });

type Handlers = { [K in Job["type"]]: (env: Env, job: Extract<Job, { type: K }>, exec: ExecutionContext) => Promise<void> };

const handlers: Handlers = {
  "fanout.post": fanoutPost,
  "notify.subscribers": notifySubscribers,
  // The queue consumer delivers notices as a batch (see queue()); this entry serves anything that calls a handler directly
  notify: async (env, job) => {
    if ((await notifyBatch(env, [job])).size) throw new Error("notify failed");
  },
  "push.send": pushSend,
  "push.digest": pushDigest,
  "announcement.push": announcementPush,
  "referral.subscribed": (env, job) => referralSubscribed(jobCtx(env), job.accountId),
  "email.otp": sendOtp,
  "email.staff_alert": staffAlert,
  "search.index": indexForSearch,
  "search.accounts_backfill": accountsBackfill,
  "moderation.scan": scan,
  "moderation.report_check": reportCheck,
  "media.transcode": transcode,
  "media.image": image,
  "media.delete": deleteObjects,
  "media.hold": hold,
  "cache.purge": purge,
  "public.lists": (env, job) => refreshScope(jobCtx(env), job.scope, Object.keys(LOCALES), job.tag),
  "public.refresh": (env, job) => (job.subject === "post" ? refreshPost(jobCtx(env), job.id) : refreshProfile(jobCtx(env), job.id, job.dropName)),
  "character.reply": character.reply,
  "character.comment": social.comment,
  "character.engage": social.engage,
  "character.interact": social.interact,
  "character.autopost": content.autopost,
  "character.repicture": content.repicture,
  "character.initiate": content.initiate,
  "character.video": content.video,
  "creation.image": creation.image,
  "creation.video": creation.video,
  "chat.asset_generate": creation.assetGenerate,
  "character.checkin": character.checkin,
  "character.first_text": character.firstText,
  "memory.extract": extract,
  "memory.night_scan": nightScan,
  "memory.night": night,
  "memory.conversation_backfill": conversationBackfill,
  "export.account": exportAccount,
  "delete.account": deleteAccount,
  "links.shorten": async (env, job) => {
    const ctx = jobCtx(env);
    await shorten(ctx, job.urls, job.creatorId, ctx.ownHosts ?? []);
  },
  "posts.privacy": postPrivacy,
  "posts.privacy_backfill": postPrivacyBackfill,
  "payout.process": (env, job) => processPayout(jobCtx(env), job.payoutId),
  "order.refund": (env, job) => processRefund(jobCtx(env), job.orderId),
  "recommend.index": recommend.index,
  "recommend.signal": recommend.signal,
  "posts.write": postWrite,
  "posts.viewed": (env, job) => recordViews(jobCtx(env), job.accountId, job.ids),
  "creator.heat_pool": (env, job) => runHeatPool(jobCtx(env), job.month),
  "drama.refund": (env, job) => refundTakedown(jobCtx(env), job.seriesId, job.episodeIdx),
  "drama.published": (env, job) => refreshSeries(env, job.episodeId),
  "drama.search_backfill": (env, job) => searchBackfill(jobCtx(env), job.after),
};

export default {
  async queue(batch, env, exec): Promise<void> {
    // Notifications of one batch are delivered together, per recipient; they retry individually.
    const notices = batch.messages.filter((m) => m.body.type === "notify");
    const failedNotices = notices.length ? await notifyBatch(env, notices.map((m) => m.body as NotifyJob)) : new Set<NotifyJob>();
    for (const m of notices) {
      if (failedNotices.has(m.body as NotifyJob)) {
        log.error("job.failed", { type: "notify", attempts: m.attempts });
        m.retry({ delaySeconds: Math.min(300, 5 * 2 ** m.attempts) });
      } else m.ack();
    }
    // Messages in a batch are independent; run them concurrently and retry failures individually.
    await Promise.all(
      batch.messages.filter((m) => m.body.type !== "notify").map(async (msg) => {
        const job = msg.body;
        try {
          await (handlers[job.type] as (env: Env, job: Job, exec: ExecutionContext) => Promise<void>)(env, job, exec);
          msg.ack();
        } catch (e) {
          log.error("job.failed", { type: job.type, attempts: msg.attempts, err: String(e) });
          // The last delivery failed: a generated video that will never transcode is refunded.
          if (msg.attempts > JOB_MAX_RETRIES && job.type === "media.transcode" && job.key.includes("/gen-")) {
            await videoLost(jobCtx(env), job.ownerId, job.key).catch((err) => log.error("ai.video_lost_failed", { key: job.key, err: String(err) }));
          }
          // The last delivery failed: the author's pending post is marked failed and they are told.
          if (msg.attempts > JOB_MAX_RETRIES && job.type === "posts.write") {
            await writeLost(env, job).catch((err) => log.error("posts.write_lost_failed", { id: job.post.id, err: String(err) }));
          }
          msg.retry({ delaySeconds: Math.min(300, 5 * 2 ** msg.attempts) });
        }
      }),
    );
    exec.waitUntil(flushModelUsage(jobCtx(env)).catch((e) => log.error("usage.flush_failed", { err: String(e) })));
  },
  async scheduled(controller, env, ctx): Promise<void> {
    const work = controller.cron === "*/10 * * * *" ? Promise.all([everyTenMinutes(env), syncVectors(env), queueNight(env)]) : everyMinute(env);
    ctx.waitUntil(work.finally(() => flushModelUsage(jobCtx(env))));
  },
} satisfies ExportedHandler<Env, Job>;
