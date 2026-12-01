import type { IBuffer, ILinkProvider, Terminal } from "@xterm/xterm";
import { detectLinks, openLink, type GridChar } from "./bridge";

// xterm 的软换行属于同一逻辑行；宽字符占位不重复进入识别文本。
export function logicalLine(
  buffer: Pick<IBuffer, "getLine" | "length">,
  y: number,
): GridChar[] {
  let first = y - 1;
  while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
  const chars: GridChar[] = [];
  for (let row = first; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line || (row > first && !line.isWrapped)) break;
    for (let column = 0; column < line.length; column++) {
      const cell = line.getCell(column);
      if (!cell || cell.getWidth() === 0) continue;
      for (const ch of cell.getChars() || " ")
        chars.push({
          ch,
          row: row + 1,
          column: column + 1,
          width: cell.getWidth(),
        });
      if (chars.length >= 65536) return chars;
    }
  }
  return chars;
}
export function pathLinkProvider(
  term: Terminal,
  path: string,
  onError: (error: string) => void,
): ILinkProvider {
  return {
    provideLinks(y, callback) {
      const chars = logicalLine(term.buffer.active, y);
      void detectLinks(chars)
        .then((links) =>
          callback(
            links.flatMap((link) => {
              const start = chars[link.range.start],
                end = chars[link.range.end - 1];
              if (!start || !end || y < start.row || y > end.row) return [];
              return [
                {
                  text: link.target,
                  range: {
                    start: { x: start.column, y: start.row },
                    end: { x: end.column + end.width - 1, y: end.row },
                  },
                  activate: (event: MouseEvent) => {
                    if (event.metaKey || event.ctrlKey)
                      void openLink(link.target, path, link.kind).catch(
                        (error) => onError(String(error)),
                      );
                  },
                },
              ];
            }),
          ),
        )
        .catch(() => callback(undefined));
    },
  };
}
