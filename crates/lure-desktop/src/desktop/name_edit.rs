//! 项目名称表单的 UTF-8 编辑状态；与终端输入相互独立。
use std::ops::Range;

#[derive(Default)]
pub(super) struct NameEdit {
    selection: Option<(usize, usize)>,
    undo: Vec<(String, Option<(usize, usize)>)>,
}

impl NameEdit {
    pub(super) fn range(&self, text: &str) -> Range<usize> {
        let (anchor, cursor) = self.selection.unwrap_or((text.len(), text.len()));
        anchor.min(cursor)..anchor.max(cursor)
    }

    pub(super) fn cursor(&self, text: &str) -> usize {
        self.selection.map_or(text.len(), |(_, cursor)| cursor)
    }

    pub(super) fn select_all(&mut self, text: &str) {
        self.selection = Some((0, text.len()));
    }

    pub(super) fn move_cursor(&mut self, text: &str, right: bool, extend: bool, edge: bool) {
        let cursor = self.cursor(text);
        let range = self.range(text);
        let next = if edge {
            if right { text.len() } else { 0 }
        } else if !extend && !range.is_empty() {
            if right { range.end } else { range.start }
        } else if right {
            text[cursor..]
                .chars()
                .next()
                .map_or(cursor, |ch| cursor + ch.len_utf8())
        } else {
            text[..cursor]
                .char_indices()
                .next_back()
                .map_or(0, |(index, _)| index)
        };
        let anchor = if extend {
            self.selection.map_or(cursor, |(anchor, _)| anchor)
        } else {
            next
        };
        self.selection = Some((anchor, next));
    }

    pub(super) fn replace(&mut self, text: &mut String, range: Option<Range<usize>>, value: &str) {
        let range = range.unwrap_or_else(|| self.range(text));
        if range.end > text.len()
            || range.start > range.end
            || !text.is_char_boundary(range.start)
            || !text.is_char_boundary(range.end)
        {
            return;
        }
        self.undo.push((text.clone(), self.selection));
        let value = value.replace(['\r', '\n', '\t'], " ");
        text.replace_range(range.clone(), &value);
        let cursor = range.start + value.len();
        self.selection = Some((cursor, cursor));
    }

    pub(super) fn delete(&mut self, text: &mut String, forward: bool) {
        if self.range(text).is_empty() {
            self.move_cursor(text, forward, true, false);
        }
        if !self.range(text).is_empty() {
            self.replace(text, None, "");
        }
    }

    pub(super) fn undo(&mut self, text: &mut String) {
        if let Some((previous, selection)) = self.undo.pop() {
            *text = previous;
            self.selection = selection;
        }
    }
}

pub(super) fn byte_offset(text: &str, utf16: usize) -> usize {
    let mut count = 0;
    for (byte, ch) in text.char_indices() {
        if count + ch.len_utf16() > utf16 {
            return byte;
        }
        count += ch.len_utf16();
    }
    text.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyboard_editing_respects_unicode_selection_and_undo() {
        let mut edit = NameEdit::default();
        let mut text = String::from("项目😀");
        edit.move_cursor(&text, false, false, false);
        edit.replace(&mut text, None, "新");
        assert_eq!(text, "项目新😀");
        edit.delete(&mut text, true);
        assert_eq!(text, "项目新");
        edit.undo(&mut text);
        assert_eq!(text, "项目新😀");
        edit.select_all(&text);
        edit.replace(&mut text, None, "替换");
        assert_eq!(text, "替换");
        edit.undo(&mut text);
        assert_eq!(text, "项目新😀");
        assert_eq!(byte_offset(&text, 5), text.len());
    }
}
