//! GPUI terminal font, geometry and frame-local row cache.
use crate::terminal::{CELL_HEIGHT, CELL_WIDTH, TerminalGrid, TerminalLine};
pub const TERMINAL_FONT_FAMILY: &str = "JetBrainsMono Nerd Font Mono";
pub const TERMINAL_FONT_FALLBACKS: [&str; 4] = [
    "Sarasa Mono SC",
    "PingFang SC",
    "Hiragino Sans GB",
    "Apple Color Emoji",
];
pub const TITLEBAR_HEIGHT: f32 = 48.0;
pub const TERMINAL_PADDING: f32 = 16.0;
/// 窗口外框描边宽度，两侧合计占用可视宽度/高度。
pub const WINDOW_BORDER: f32 = 1.0;
#[must_use]
pub fn terminal_font() -> gpui::Font {
    let mut font = gpui::font(TERMINAL_FONT_FAMILY);
    font.fallbacks = Some(gpui::FontFallbacks::from_fonts(
        TERMINAL_FONT_FALLBACKS
            .iter()
            .map(ToString::to_string)
            .collect(),
    ));
    font
}

/// 终端字符网格在窗口中的几何位置。
///
/// 终端内容区相对窗口左上角的偏移由标题栏、可选侧栏与终端区域内边距决定，
/// 与 `terminal_size_for_viewport` 使用同一口径，避免命中测试与网格换算错位。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TerminalGeometry {
    origin_x: f32,
    origin_y: f32,
    rows: u16,
    columns: u16,
}

impl TerminalGeometry {
    #[must_use]
    pub fn new(sidebar_width: f32, rows: u16, columns: u16) -> Self {
        // 终端区域四周内边距各占 `TERMINAL_PADDING` 的一半。
        let inset = TERMINAL_PADDING / 2.0;
        Self {
            origin_x: sidebar_width + inset,
            origin_y: TITLEBAR_HEIGHT + inset,
            rows,
            columns,
        }
    }

    /// 窗口坐标 → 单元格；落在标题栏、侧栏、网格外时返回 `None`。
    #[must_use]
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn cell_at(&self, x: f32, y: f32) -> Option<(u16, u16)> {
        if self.rows == 0 || self.columns == 0 {
            return None;
        }
        let local_x = x - self.origin_x;
        let local_y = y - self.origin_y;
        if !local_x.is_finite() || !local_y.is_finite() || local_x < 0.0 || local_y < 0.0 {
            return None;
        }
        let column = (local_x / CELL_WIDTH).floor();
        let row = (local_y / CELL_HEIGHT).floor();
        if column >= f32::from(self.columns) || row >= f32::from(self.rows) {
            return None;
        }
        Some((row as u16, column as u16))
    }

    /// 窗口坐标 → 单元格；网格外按原行为夹取到最近的边界单元格。
    #[must_use]
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn cell_at_or_clamped(&self, x: f32, y: f32) -> (u16, u16) {
        let rows = f32::from(self.rows.max(1).saturating_sub(1));
        let columns = f32::from(self.columns.max(1).saturating_sub(1));
        let column = ((x - self.origin_x).max(0.0) / CELL_WIDTH)
            .floor()
            .clamp(0.0, columns);
        let row = ((y - self.origin_y).max(0.0) / CELL_HEIGHT)
            .floor()
            .clamp(0.0, rows);
        (row as u16, column as u16)
    }
}

/// 缓存上一帧的可见行，最多保存一个视口，不随历史记录增长。
pub struct VisibleRowCache<T> {
    top: usize,
    rows: Vec<Option<CachedRow<T>>>,
    next: Vec<Option<CachedRow<T>>>,
}

impl<T> Default for VisibleRowCache<T> {
    fn default() -> Self {
        Self {
            top: 0,
            rows: Vec::new(),
            next: Vec::new(),
        }
    }
}

struct CachedRow<T> {
    line: TerminalLine,
    rendered: std::rc::Rc<T>,
}

pub trait TerminalPresentationExt {
    fn geometry(&self, sidebar_width: f32) -> TerminalGeometry;
    fn cached_visible_rows<T>(
        &self,
        cache: &mut VisibleRowCache<T>,
        build: impl FnMut(&TerminalLine) -> T,
    ) -> Vec<std::rc::Rc<T>>;
}
impl TerminalPresentationExt for TerminalGrid {
    /// 终端字符网格在窗口中的几何；侧栏展开状态影响水平偏移。
    fn geometry(&self, sidebar_width: f32) -> TerminalGeometry {
        let (rows, columns) = self.size();
        TerminalGeometry::new(sidebar_width, rows, columns)
    }

    /// 只为变化的可见行调用 `build`。缓存应由同一绘制上下文和构建逻辑复用。
    /// 在滚动或追加历史后尝试复用移位的行，始终按实际文本和样式校验。
    fn cached_visible_rows<T>(
        &self,
        cache: &mut VisibleRowCache<T>,
        mut build: impl FnMut(&TerminalLine) -> T,
    ) -> Vec<std::rc::Rc<T>> {
        let top = self.viewport_top();
        let mut rendered = Vec::with_capacity(usize::from(self.size().0));
        for index in 0..usize::from(self.size().0) {
            let previous = if top >= cache.top {
                index.checked_add(top - cache.top)
            } else {
                index.checked_sub(cache.top - top)
            };
            let entry = previous
                .and_then(|index| cache.rows.get_mut(index))
                .and_then(Option::take)
                .filter(|entry| self.line_matches(index, &entry.line))
                .unwrap_or_else(|| {
                    let line = self
                        .line_at(index)
                        .expect("visible row index is within grid size");
                    let rendered = std::rc::Rc::new(build(&line));
                    CachedRow { line, rendered }
                });
            rendered.push(std::rc::Rc::clone(&entry.rendered));
            cache.next.push(Some(entry));
        }
        std::mem::swap(&mut cache.rows, &mut cache.next);
        cache.next.clear();
        cache.top = top;
        rendered
    }
}
/// 对普通 ASCII run 按实际塑形宽度调整字距，令每个字符落在固定 8px 网格。
/// 单字符和异常宽度不做调整；非 ASCII 字形由独立网格锚点定位。
#[must_use]
pub fn terminal_run_tracking(shaped_width: f32, glyphs: usize, columns: u16) -> Option<f32> {
    if glyphs < 2
        || usize::from(columns) != glyphs
        || !shaped_width.is_finite()
        || shaped_width <= 0.0
    {
        return None;
    }
    let target = f32::from(columns) * CELL_WIDTH;
    Some((target - shaped_width) / f32::from(columns - 1))
}

#[must_use]
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
pub fn terminal_size_for_viewport(width: f32, height: f32) -> (u16, u16) {
    let border = WINDOW_BORDER * 2.0;
    let columns = ((width - TERMINAL_PADDING - border).max(0.0) / CELL_WIDTH).floor() as u16;
    let rows = ((height - TITLEBAR_HEIGHT - TERMINAL_PADDING - border).max(0.0) / CELL_HEIGHT)
        .floor() as u16;
    (columns.max(2), rows.max(1))
}
