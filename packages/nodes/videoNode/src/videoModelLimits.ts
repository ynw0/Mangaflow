export const videoModelFrameRateLimit = 120;

/** 逐帧推理限制输入和放大后的画面，避免解码或编码占用过多内存。 */
export function fitsVideoModelSize(width: number, height: number, scale = 1) {
  return width * height <= 8_388_608 && width * height * scale * scale <= 33_554_432 && Math.max(width, height) * scale <= 8192;
}
