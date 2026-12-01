import { expect, it } from "vitest";
import { Activity } from "./activity";
it("只通过显式状态报告工作，定向清理保留其他记录", () => {
  const activity = new Activity();
  activity.handle("state=working:id=a/task");
  activity.handle("state=working:id=b");
  expect(activity.working).toBe(true);
  activity.handle("state=clear:id=a");
  expect(activity.working).toBe(true);
  activity.handle("state=idle:id=b");
  expect(activity.working).toBe(false);
});
it("拒绝未知状态，提示开始清理工作记录，查询返回协商回复", () => {
  const activity = new Activity();
  expect(activity.handle("?")).toContain("states=idle,working");
  activity.handle("unknown");
  expect(activity.working).toBe(false);
  activity.handle("state=working");
  activity.prompt();
  expect(activity.working).toBe(false);
});
