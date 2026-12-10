import { expect, it } from "vitest";
import { messageImagePaths } from "./message-image-paths";

it("识别项目相对路径和 Windows 绝对路径，保留文件名空格和大小写", () => {
  expect(
    messageImagePaths(
      [
        String.raw`C:\Users\Me\My photo.PNG`,
        "assets/My photo.jpeg",
        '也看一下 "a b.webp"、icon.bmp.',
        "icon.bmp",
      ].join("\r\n"),
    ),
  ).toEqual([
    String.raw`C:\Users\Me\My photo.PNG`,
    "assets/My photo.jpeg",
    "a b.webp",
    "icon.bmp",
  ]);
});

it("跳过远程地址、不支持的格式和超长路径，限制每条消息的探测数量", () => {
  expect(
    messageImagePaths(
      [
        "见 https://host/a.png 和 file:///tmp/a.gif",
        String.raw`\\host\share\a.gif`,
        "file:/tmp/a.png",
        "notes.txt icon.svg",
        `${"a".repeat(4096)}.png`,
        ...Array.from({ length: 10 }, (_, i) => `pic-${i}.png`),
      ].join("\n"),
    ),
  ).toEqual(Array.from({ length: 8 }, (_, i) => `pic-${i}.png`));
});

it("同一行可包含多条路径，远程链接参数不作本地路径", () => {
  expect(
    messageImagePaths(
      [
        "assets/a.png assets/b.png",
        "https://host/view?local.png ./对照.jpg!",
      ].join("\n"),
    ),
  ).toEqual(["assets/a.png", "assets/b.png", "./对照.jpg"]);
});
