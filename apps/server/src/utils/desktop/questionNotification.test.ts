import { describe, expect, test } from "bun:test";
import { createQuestionNotifier } from "./questionNotification";

describe("askUser 桌面通知", () => {
  test("每个提问只提醒一次，下一次提问仍正常提醒", () => {
    const messages: string[][] = [];
    const notify = createQuestionNotifier((title, body) => messages.push([title, body]));
    notify("first");
    notify("first", 60000);
    notify("second", 60000);
    expect(messages).toEqual([
      ["MangaFlow 等待你回答", "有新的提问，请返回 MangaFlow 回答。"],
      ["MangaFlow 等待你回答", "有新的提问，等待时限为 60 秒，请及时返回 MangaFlow 回答。"],
    ]);
  });
  test("通知失败后重复事件不会反复尝试弹出", () => {
    let attempts = 0;
    const notify = createQuestionNotifier(() => { attempts++; throw new Error("通知不可用"); });
    expect(() => notify("first")).toThrow("通知不可用");
    expect(() => notify("first")).not.toThrow();
    expect(attempts).toBe(1);
  });
});
