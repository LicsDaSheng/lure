# 版本发布

仅在准备或发布新版本时，按 [发布流程](release-notes/README.md) 执行。以 GitHub 上前一个正式 Release 为基线，核对实际代码和用户操作，在更新 `package.json` 时一并编写 `release-notes/<版本号>.md`。不要只粘贴提交记录。

发布前运行 `node scripts/release-notes.mjs`、`pnpm check` 和 `pnpm build`。先提交版本及说明，再按用户授权打标签、推送；推送版本标签会触发正式发布，不要移动已有标签。
