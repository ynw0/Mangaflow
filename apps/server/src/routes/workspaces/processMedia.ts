import { z } from "zod";
import { mediaJobFields, mediaJobRoute } from "@/lib/mediaModelRequest";
import u from "@/utils";

const time = z.number().min(0).max(86400);
const path = z.string().min(1).max(4096);
const tool = {
  id: z.string().regex(/^[a-zA-Z][a-zA-Z0-9-]{0,63}$/),
  values: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,63}$/), z.union([z.number(), z.string().max(65536)])),
  attachments: z.array(path).max(63),
};
const pcm = z.strictObject({
  format: z.enum(["u8", "s16le", "s24le", "s32le", "f32le", "s16be", "s24be", "s32be", "f32be"]),
  sampleRate: z.int().min(1).max(384000), channels: z.int().min(1).max(32),
});

const options = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("probe") }),
  z.strictObject({ action: z.literal("subtitle") }),
  z.strictObject({ action: z.literal("video"), ...tool }),
  z.strictObject({ action: z.literal("audio"), ...tool, pcm: pcm.optional(), previewStart: time.optional() }),
  z.strictObject({ action: z.literal("slides"), count: z.int().min(1).max(300), duration: z.int().min(1).max(14400), sound: path.optional() }),
  z.strictObject({ action: z.literal("scenes"), method: z.enum(["adaptive", "content"]),
    threshold: z.number().positive().max(255), minSceneSeconds: z.number().min(0).max(60) }),
  z.strictObject({ action: z.literal("sceneFrame"), time }),
  z.strictObject({ action: z.literal("sceneSample"), time }),
  z.strictObject({ action: z.literal("sceneClip"), start: time, end: time }),
  z.strictObject({ action: z.literal("sceneAudio") }),
]);
const input = z.strictObject({ ...mediaJobFields, output: z.string().max(512), options });
export type MediaRequest = z.infer<typeof input>;

export default mediaJobRoute(input, (req, root, progress, signal) =>
  u.processWorkspaceMedia(req, root, req.body, progress, signal));
