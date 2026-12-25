import type { BrowserFfmpegCommand, BrowserFfmpegFactory, FfprobeData } from "@toonflow/nodes-scaffold/nodeFfmpeg";
import { probeMedia as probeVideo, runVideoCommand } from "./videoCommands";

export function probeMedia(ffmpeg: BrowserFfmpegFactory, path: string, signal?: AbortSignal) {
  return probeVideo(ffmpeg, path, signal);
}

export function runCommand(command: BrowserFfmpegCommand, signal?: AbortSignal) {
  return runVideoCommand(command, signal);
}

export type { FfprobeData };
