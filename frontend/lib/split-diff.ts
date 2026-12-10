export interface DiffSide {
  text: string;
  number?: number;
  change?: "add" | "remove";
}
export interface DiffRow {
  left?: DiffSide;
  right?: DiffSide;
  separator?: string;
}

/** 将同一变更块内的删增行配对；缺少另一侧内容时保留空格位。 */
export function splitDiff(lines: string[], actual: boolean) {
  const rows: DiffRow[] = [];
  let removed: DiffSide[] = [],
    added: DiffSide[] = [];
  let additions = 0,
    deletions = 0,
    unified = false;
  let oldNo: number | undefined, newNo: number | undefined;
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++)
      rows.push({ left: removed[i], right: added[i] });
    removed = [];
    added = [];
  };
  for (const line of lines) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      flush();
      unified = true;
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      rows.push({ separator: line });
      continue;
    }
    if (
      line.startsWith("@@") ||
      /^\s*(?:⋮|…|\.\.\.)\s*$/.test(line) ||
      (!unified && /^(--- a\/|\+\+\+ b\/|diff --git |index )/.test(line))
    ) {
      flush();
      rows.push({ separator: line });
      continue;
    }
    if (!line) continue;
    const sign = line[0];
    if (![" ", "+", "-"].includes(sign)) {
      flush();
      rows.push({ separator: line });
      continue;
    }
    // Pi 的带行号格式与标准 unified hunk 分开解析，不将预览代码中的数字误判为行号。
    const numbered = actual && !unified && /^[-+ ]\s*(\d+) (.*)$/.exec(line);
    const content = numbered ? numbered[2] : line.slice(1);
    if (numbered) {
      const n = Number(numbered[1]);
      if (sign === "-") oldNo = n;
      else {
        newNo = n;
        if (sign === " ") oldNo = n - additions + deletions;
      }
    }
    if (sign === "-") {
      if (added.length) flush();
      removed.push({ text: content, number: oldNo, change: "remove" });
      deletions++;
    } else if (sign === "+") {
      added.push({ text: content, number: newNo, change: "add" });
      additions++;
    } else {
      flush();
      rows.push({
        left: { text: content, number: oldNo },
        right: { text: content, number: newNo },
      });
    }
    if (sign !== "+" && oldNo !== undefined) oldNo++;
    if (sign !== "-" && newNo !== undefined) newNo++;
  }
  flush();
  return { rows, additions, deletions };
}
