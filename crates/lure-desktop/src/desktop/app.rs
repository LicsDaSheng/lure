mod name_edit;
mod project_picker;
use lure_desktop::application::sessions::{AppMessage, SessionController, SessionState};
use lure_desktop::terminal_session::{
    SessionPhase as Phase, SessionSnapshot as ProjectSessionSnapshot,
    TerminalSessionId as SessionId,
};
use name_edit::{NameEdit, byte_offset};
mod window_geometry;

use project_picker::{NextProject, PreviousProject, ProjectPicker};

use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

#[cfg(not(test))]
use async_channel::Receiver;
use gpui::{
    Animation, AnimationExt, App, AppContext, Bounds, ClipboardItem, Context, Corners,
    ElementInputHandler, EntityInputHandler, FocusHandle, FontStyle, FontWeight, IntoElement,
    KeyDownEvent, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, PaintQuad,
    PathPromptOptions, Render, Role, SharedString, TextAlign, TextRun, TitlebarOptions,
    UTF16Selection, UnderlineStyle, Window, WindowBounds, WindowOptions, canvas, div, point,
    prelude::*, px, rgb, rgb_to_hsla, rgba, size, svg,
};
use lure_desktop::application::{pi_command, register_project};
use lure_desktop::desktop::terminal_view::{
    TerminalGeometry, TerminalPresentationExt, VisibleRowCache, terminal_font,
    terminal_size_for_viewport,
};
use lure_desktop::home::{ProjectFilter, matches_project};
use lure_desktop::input::{KeyInput, Modifiers};
use lure_desktop::platform::graphics::{
    GraphicsOwner, GraphicsResourceManager, RenderGraphic as TerminalGraphic,
};
use lure_desktop::platform::opener;
use lure_desktop::platform::project_store::{YamlProjectRepository, projects_file_from_home};
use lure_desktop::project_catalog::{
    ProjectCatalog as ProjectList, ProjectDirectory, ProjectEntry, ProjectRepository,
};
use lure_desktop::terminal::{CELL_HEIGHT, CELL_WIDTH, HoverLink, TerminalLine, TerminalSelection};
use lure_desktop::theme::{Palette, Theme};

// 按需输出事件链路，不记录终端内容或剪贴板文本。
fn trace_selection(stage: &str, detail: impl std::fmt::Debug) {
    static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    if *ENABLED.get_or_init(|| std::env::var_os("LURE_TRACE_SELECTION").is_some()) {
        let elapsed = START.get_or_init(std::time::Instant::now).elapsed();
        eprintln!(
            "[拖选 {:>8.3}ms] {stage}: {detail:?}",
            elapsed.as_secs_f64() * 1000.0
        );
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Route {
    Home,
    Terminal,
}

const PROJECT_SIDEBAR_WIDTH: f32 = 220.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SidebarVisibility {
    Expanded,
    Collapsed,
}

fn terminal_viewport_width(width: f32, sidebar: SidebarVisibility) -> f32 {
    (width
        - if sidebar == SidebarVisibility::Expanded {
            PROJECT_SIDEBAR_WIDTH
        } else {
            0.0
        })
    .max(0.0)
}

impl SidebarVisibility {
    fn toggle(&mut self) {
        *self = match self {
            Self::Expanded => Self::Collapsed,
            Self::Collapsed => Self::Expanded,
        };
    }
}

struct ProjectDraft {
    path: PathBuf,
    name: String,
    marked_text: String,
    open_after_create: bool,
}

#[derive(Default)]
struct SharedGraphics(std::rc::Rc<std::cell::RefCell<GraphicsResourceManager>>);
impl gpui::Global for SharedGraphics {}

struct LureApp {
    theme: Theme,
    focus: FocusHandle,
    draft_cancel_focus: FocusHandle,
    draft_confirm_focus: FocusHandle,
    route: Route,
    current_id: Option<SessionId>,
    controller: SessionController,
    graphics: std::rc::Rc<std::cell::RefCell<GraphicsResourceManager>>,
    visible_rows: VisibleRowCache<Vec<PaintedRun>>,
    dimensions: (u16, u16),
    marked_text: String,
    // 拖选属于当前窗口手势，不随会话保存。
    selection_active: bool,
    selection_dragged: bool,
    reported_mouse_cell: Option<(u16, u16)>,
    projects: ProjectList,
    projects_path: PathBuf,
    projects_error: Option<String>,
    project_draft: Option<ProjectDraft>,
    name_edit: NameEdit,
    home_filter: ProjectFilter,
    sidebar_visibility: SidebarVisibility,
    project_picker: Option<ProjectPicker>,
    project_picker_scroll: gpui::ScrollHandle,
    /// OSC 8 超链接的悬停与点击状态，纯前台交互，不随会话持久化。
    links: LinkState,
}

/// 链接交互状态。
///
/// 悬停只由指针位置与修饰键推导，不缓存链接内容；`click_consumed` 用于把
/// 同一次手势的松开吞掉，避免向 Pi 发送孤立的鼠标松开报告。
#[derive(Debug, Default)]
struct LinkState {
    hover: Option<HoverLink>,
    platform_modifier_down: bool,
    error: Option<String>,
    click_consumed: bool,
    /// 当前可见网格的链接区间缓存；终端内容或视口变化时置为脏。
    cached: Vec<HoverLink>,
    cache_dirty: bool,
}

impl LinkState {
    /// 清除悬停与点击状态；打开失败的提示另行清除。
    fn clear_hover(&mut self) {
        self.hover = None;
        self.platform_modifier_down = false;
        self.click_consumed = false;
    }

    /// 标记链接缓存失效；下一帧或下一次命中测试时重建。
    fn invalidate(&mut self) {
        self.cache_dirty = true;
    }
}

impl LureApp {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe_window_bounds(window, |_, window, _| {
            // 只记忆普通窗口，避免最大化和全屏覆盖用户手动尺寸。
            if let WindowBounds::Windowed(bounds) = window.window_bounds()
                && let Err(error) = window_geometry::save(bounds)
            {
                eprintln!("保存窗口布局失败：{error}");
            }
        })
        .detach();
        cx.observe_window_activation(window, |this, window, _cx| {
            if !window.is_window_active() {
                trace_selection("窗口失焦", this.selection_active);
                this.selection_active = false;
                this.reported_mouse_cell = None;
                // 失焦后不再保留手型光标、链接底纹与点击吞噬状态。
                this.links.clear_hover();
                this.marked_text.clear();
            }
        })
        .detach();
        let entity = cx.weak_entity();
        window.on_window_should_close(cx, move |window, cx| {
            let _ = entity.update(cx, |app, _| app.close_all(window));
            true
        });
        cx.on_release_in(window, |app, window, _| app.close_all(window))
            .detach();
        let focus = cx.focus_handle().tab_stop(true);
        focus.focus(window, cx);
        let dimensions = (80, 24);
        let (messages, receiver) = async_channel::unbounded();
        let projects_path = std::env::var_os("HOME").map_or_else(
            || PathBuf::from(".pi/projects.yaml"),
            |home| projects_file_from_home(Path::new(&home)),
        );
        let pi_directory_exists = projects_path.parent().is_some_and(Path::is_dir);
        let (projects, projects_error) =
            match YamlProjectRepository::new(projects_path.clone()).load() {
                Ok(projects) if pi_directory_exists => (projects, None),
                Ok(projects) => (
                    projects,
                    Some("未检测到 Pi 配置目录，请先完成 Pi 安装与初始化".to_string()),
                ),
                Err(error) => (ProjectList::default(), Some(error.to_string())),
            };
        if !cx.has_global::<SharedGraphics>() {
            cx.set_global(SharedGraphics::default());
        }
        let graphics = cx.global::<SharedGraphics>().0.clone();
        cx.observe_global_in::<SharedGraphics>(window, |app, window, cx| {
            let released = app.controller.take_released_images();
            if !released.is_empty() {
                for image in released {
                    let _ = window.drop_image(image);
                }
                cx.notify();
            }
        })
        .detach();
        #[cfg(not(test))]
        let controller = SessionController::new(messages, std::rc::Rc::clone(&graphics));
        #[cfg(test)]
        let controller = SessionController::with_runtime(
            messages,
            std::rc::Rc::clone(&graphics),
            Box::new(interaction_tests::TestRuntime::default()),
        );
        let app = Self {
            theme: Theme::default(),
            focus,
            draft_cancel_focus: cx.focus_handle(),
            draft_confirm_focus: cx.focus_handle(),
            route: Route::Home,
            current_id: None,
            controller,
            graphics,
            visible_rows: VisibleRowCache::default(),
            dimensions,
            marked_text: String::new(),
            selection_active: false,
            selection_dragged: false,
            reported_mouse_cell: None,
            projects,
            projects_path,
            projects_error,
            project_draft: None,
            name_edit: NameEdit::default(),
            home_filter: ProjectFilter::All,
            sidebar_visibility: SidebarVisibility::Expanded,
            project_picker: None,
            project_picker_scroll: gpui::ScrollHandle::new(),
            links: LinkState {
                cache_dirty: true,
                ..LinkState::default()
            },
        };
        #[cfg(not(test))]
        Self::receive_messages(receiver, cx);
        // GPUI's deterministic scheduler must not be woken by OS worker threads.
        // UI tests deliver controlled messages through handle_message; runtime tests use real threads.
        #[cfg(test)]
        drop(receiver);
        app
    }

    #[cfg(not(test))]
    fn receive_messages(receiver: Receiver<AppMessage>, cx: &mut Context<Self>) {
        cx.spawn(async move |this, cx| {
            while let Ok(message) = receiver.recv().await {
                if this
                    .update(cx, |this, cx| this.handle_message(message, cx))
                    .is_err()
                {
                    break;
                }
            }
        })
        .detach();
    }

    fn close_all(&mut self, window: &mut Window) {
        self.controller.close_all();
        self.current_id = None;
        self.route = Route::Home;
        self.reset_interaction();
        for image in self.controller.take_released_images() {
            let _ = window.drop_image(image);
        }
    }

    fn current(&self) -> &SessionState {
        self.current_id
            .and_then(|id| self.controller.get(id))
            .expect("terminal view requires an open session")
    }

    fn current_mut(&mut self) -> &mut SessionState {
        self.current_id
            .and_then(|id| self.controller.get_mut(id))
            .expect("terminal view requires an open session")
    }

    fn reset_interaction(&mut self) {
        self.selection_active = false;
        self.selection_dragged = false;
        self.reported_mouse_cell = None;
        self.marked_text.clear();
        self.links.clear_hover();
        self.links.error = None;
        self.links.invalidate();
        self.visible_rows = VisibleRowCache::default();
    }

    fn activate_session(&mut self, id: SessionId, window: &mut Window, cx: &mut Context<Self>) {
        if self.controller.get(id).is_none() {
            return;
        }
        if self.current_id != Some(id) {
            self.reset_interaction();
        }
        self.current_id = Some(id);
        self.route = Route::Terminal;
        self.focus.focus(window, cx);
        cx.notify();
    }

    fn open_project(&mut self, project: ProjectEntry, window: &mut Window, cx: &mut Context<Self>) {
        let id = self.controller.open_or_get(project, self.dimensions);
        self.activate_session(id, window, cx);
    }

    fn choose_project_directory(
        open_after_create: bool,
        window: gpui::AnyWindowHandle,
        cx: &mut Context<Self>,
    ) {
        let prompt = cx.prompt_for_paths(PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: Some(SharedString::from("选择项目文件夹")),
        });
        cx.spawn(async move |this, cx| {
            if let Ok(Ok(Some(paths))) = prompt.await
                && let Some(path) = paths.into_iter().next()
            {
                let focus = this
                    .update(cx, |this, cx| match canonical_directory(&path) {
                        Ok(path) => {
                            if this
                                .projects
                                .entries()
                                .iter()
                                .any(|project| project.path() == path)
                            {
                                this.projects_error = Some("该项目已存在".to_string());
                                return None;
                            }
                            let name = path
                                .file_name()
                                .and_then(|name| name.to_str())
                                .unwrap_or_default()
                                .to_string();
                            this.name_edit = NameEdit::default();
                            this.project_draft = Some(ProjectDraft {
                                path,
                                name,
                                marked_text: String::new(),
                                open_after_create,
                            });
                            cx.notify();
                            Some(this.focus.clone())
                        }
                        Err(error) => {
                            this.projects_error = Some(error);
                            None
                        }
                    })
                    .ok()
                    .flatten();
                if let Some(focus) = focus {
                    let _ = window.update(cx, |_, window, cx| focus.focus(window, cx));
                }
            }
        })
        .detach();
    }

    fn save_project_draft(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.focus.focus(window, cx);
        let Some(draft) = self.project_draft.take() else {
            return;
        };
        let directory = match ProjectDirectory::new(&draft.path) {
            Ok(directory) => directory,
            Err(error) => {
                self.projects_error = Some(error.to_string());
                cx.notify();
                return;
            }
        };
        let project = ProjectEntry {
            name: draft.name,
            directory,
        };
        if let Err(error) = register_project(
            &mut self.projects,
            project.clone(),
            &YamlProjectRepository::new(self.projects_path.clone()),
        ) {
            self.projects_error = Some(error.to_string());
            cx.notify();
            return;
        }
        self.projects_error = None;
        if draft.open_after_create {
            self.open_project(project, window, cx);
        } else {
            cx.notify();
        }
    }

    fn handle_message(&mut self, message: AppMessage, cx: &mut Context<Self>) {
        if let Some(id) = self
            .controller
            .apply_event(message, self.theme.terminal_palette())
            && self.current_id == Some(id)
        {
            self.selection_active = false;
            self.links.invalidate();
        }
        if self.graphics.borrow().pending_release_bytes() > 0 {
            cx.update_global::<SharedGraphics, _>(|_, _| {});
        }
        cx.notify();
    }
    fn project_session_snapshot(&self, path: &Path) -> ProjectSessionSnapshot {
        self.controller.snapshot(path)
    }
    fn restart(&mut self, cx: &mut Context<Self>) {
        self.reset_interaction();
        if let Some(id) = self.current_id {
            self.controller.restart(id);
        }
        cx.notify();
    }

    fn close_terminal(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(id) = self.current_id.take() {
            self.controller.close(id);
        }
        for image in self.controller.take_released_images() {
            let _ = window.drop_image(image);
        }
        self.reset_interaction();
        self.route = Route::Home;
        self.focus.focus(window, cx);
        cx.notify();
    }

    fn navigate_project_picker(&mut self, down: bool, cx: &mut Context<Self>) {
        if let Some(picker) = self.project_picker.as_mut() {
            picker.move_selection(self.projects.entries().len(), down);
            if let Some(index) = picker.selected {
                self.project_picker_scroll.scroll_to_item(index);
            }
            cx.stop_propagation();
            cx.notify();
        }
    }

    fn handle_project_picker_key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let key = event.keystroke.key.as_str();
        let platform = event.keystroke.modifiers.platform;
        if platform && key.eq_ignore_ascii_case("e") {
            if self.project_picker.is_some() {
                self.project_picker = None;
            } else {
                let active = self.projects.entries().iter().position(|project| {
                    self.route == Route::Terminal
                        && self
                            .current_id
                            .and_then(|id| self.controller.get(id))
                            .is_some_and(|session| project.path() == session.directory)
                });
                let picker = ProjectPicker::new(self.projects.entries().len(), active);
                self.project_picker_scroll = gpui::ScrollHandle::new();
                if let Some(index) = picker.selected {
                    self.project_picker_scroll.scroll_to_item(index);
                }
                self.project_picker = Some(picker);
                self.focus.focus(window, cx);
                self.selection_active = false;
                self.reported_mouse_cell = None;
                self.marked_text.clear();
            }
            cx.stop_propagation();
            cx.notify();
            return true;
        }
        if let Some(picker) = self.project_picker.as_mut() {
            cx.stop_propagation();
            match key {
                "escape" => self.project_picker = None,
                "enter" => {
                    let project = picker
                        .selected
                        .and_then(|index| self.projects.entries().get(index))
                        .cloned();
                    self.project_picker = None;
                    if let Some(project) = project {
                        self.open_project(project, window, cx);
                    }
                }
                "down" | "up" => self.navigate_project_picker(key == "down", cx),
                // 绑定命中时已消费按键；此处兜底 macOS key equivalent 与输入法分发路径。
                "j" | "k" if platform => self.navigate_project_picker(key == "j", cx),
                _ => {}
            }
            cx.notify();
            return true;
        }
        false
    }

    fn handle_name_key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let key = event.keystroke.key.as_str();
        if let Some(draft) = self.project_draft.as_mut() {
            if !draft.marked_text.is_empty() {
                if key == "escape" {
                    draft.marked_text.clear();
                    cx.notify();
                }
                return true;
            }
            let modifiers = event.keystroke.modifiers;
            if modifiers.platform {
                match key {
                    "a" => self.name_edit.select_all(&draft.name),
                    "c" | "x" => {
                        let range = self.name_edit.range(&draft.name);
                        if !range.is_empty() {
                            cx.write_to_clipboard(ClipboardItem::new_string(
                                draft.name[range].into(),
                            ));
                            if key == "x" {
                                self.name_edit.replace(&mut draft.name, None, "");
                            }
                        }
                    }
                    "v" => {
                        if let Some(text) = cx.read_from_clipboard().and_then(|item| item.text()) {
                            self.name_edit.replace(&mut draft.name, None, &text);
                        }
                    }
                    "z" => self.name_edit.undo(&mut draft.name),
                    "left" | "right" => self.name_edit.move_cursor(
                        &draft.name,
                        key == "right",
                        modifiers.shift,
                        true,
                    ),
                    _ => {}
                }
            } else {
                match key {
                    "backspace" | "delete" => {
                        self.name_edit.delete(&mut draft.name, key == "delete");
                    }
                    "left" | "right" | "home" | "end" => self.name_edit.move_cursor(
                        &draft.name,
                        key == "right" || key == "end",
                        modifiers.shift,
                        key == "home" || key == "end",
                    ),
                    "enter" if draft.marked_text.is_empty() => {
                        self.save_project_draft(window, cx);
                    }
                    "escape" => {
                        self.project_draft = None;
                    }
                    _ => {}
                }
            }
            cx.notify();
            return true;
        }
        false
    }

    fn handle_desktop_focus_key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        // 桌面焦点与终端焦点分离；终端内 Tab 仍原样交给 Pi。
        let key = event.keystroke.key.as_str();
        let input_focused = self.focus.is_focused(window);
        if self.project_picker.is_none()
            && !event.keystroke.modifiers.control
            && !event.keystroke.modifiers.alt
            && !event.keystroke.modifiers.platform
            && (key == "f6"
                || (key == "tab"
                    && (self.route == Route::Home
                        || self.project_draft.is_some()
                        || !input_focused)))
        {
            if self.project_draft.is_some() {
                let stops = [
                    &self.focus,
                    &self.draft_cancel_focus,
                    &self.draft_confirm_focus,
                ];
                let current = stops
                    .iter()
                    .position(|focus| focus.is_focused(window))
                    .unwrap_or(0);
                let next = (current
                    + if event.keystroke.modifiers.shift {
                        2
                    } else {
                        1
                    })
                    % 3;
                stops[next].focus(window, cx);
            } else if key == "f6" && !input_focused {
                self.focus.focus(window, cx);
            } else if event.keystroke.modifiers.shift {
                window.focus_prev(cx);
            } else {
                window.focus_next(cx);
            }
            cx.stop_propagation();
            return true;
        }
        if !input_focused {
            if key == "escape" {
                self.project_draft = None;
                self.focus.focus(window, cx);
                cx.notify();
            }
            return true;
        }
        false
    }

    fn handle_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        // Printable commits belong to InputHandler, not both key-down and text input.
        // Native IME preedit is delivered separately and must never reach the PTY here.
        if !event.keystroke.modifiers.control
            && !event.keystroke.modifiers.alt
            && !event.keystroke.modifiers.platform
            && event.keystroke.key_char.is_some()
            && (event.keystroke.key.chars().count() == 1 || event.keystroke.key == "space")
        {
            return;
        }
        if self.project_draft.is_none() {
            if self.handle_project_picker_key(event, window, cx) {
                return;
            }
            if event.keystroke.modifiers.platform && event.keystroke.key.eq_ignore_ascii_case("b") {
                self.sidebar_visibility.toggle();
                // 侧栏宽度变化会改变字符网格，链接区间随之失效。
                self.links.clear_hover();
                self.links.invalidate();
                cx.notify();
                return;
            }
        }
        if self.handle_desktop_focus_key(event, window, cx) {
            return;
        }
        if self.handle_name_key(event, window, cx) {
            return;
        }
        if self.route != Route::Terminal {
            return;
        }
        let modifiers = Modifiers {
            control: event.keystroke.modifiers.control,
            alt: event.keystroke.modifiers.alt,
            shift: event.keystroke.modifiers.shift,
            platform: event.keystroke.modifiers.platform,
        };
        if modifiers.platform && event.keystroke.key.eq_ignore_ascii_case("v") {
            if self.current().phase() != Phase::Running {
                return;
            }
            if let Some(item) = cx.read_from_clipboard() {
                match lure_desktop::platform::clipboard::paste_text(&item, &std::env::temp_dir()) {
                    Ok(Some(text)) => {
                        let bytes = self.current().terminal.paste_input(&text);
                        self.write(&bytes, cx);
                    }
                    Ok(None) => {}
                    Err(error) => {
                        drop(window.prompt(
                            gpui::PromptLevel::Critical,
                            "无法粘贴剪贴板图片",
                            Some(&error.to_string()),
                            &["确定"],
                            cx,
                        ));
                    }
                }
            }
            return;
        }
        let input = KeyInput {
            key: event.keystroke.key.clone(),
            key_char: event.keystroke.key_char.clone(),
            modifiers,
        };
        if let Some(bytes) =
            pi_command(&input).or_else(|| self.current().terminal.keyboard_input(&input))
        {
            self.write(&bytes, cx);
            cx.stop_propagation();
        }
    }

    fn write(&mut self, bytes: &[u8], cx: &mut Context<Self>) {
        self.current_mut().terminal_mut().scroll_to_bottom();
        self.current_mut().scroll_rows_accumulator = 0.0;
        self.selection_active = false;
        self.current_mut().selection = None;
        cx.notify();
        if let Some(id) = self.current_id {
            self.controller.send_input(id, bytes);
        }
    }

    /// 当前窗口内容里的终端网格几何；侧栏展开状态决定水平偏移。
    fn terminal_geometry(&self) -> TerminalGeometry {
        let sidebar = if self.sidebar_visibility == SidebarVisibility::Expanded {
            PROJECT_SIDEBAR_WIDTH
        } else {
            0.0
        };
        TerminalGeometry::new(sidebar, self.dimensions.1, self.dimensions.0)
    }

    /// 拖选与鼠标报告使用夹取语义：窗口内任何位置都映射到最近边界单元格。
    fn terminal_cell_at(&self, position: gpui::Point<gpui::Pixels>) -> (u16, u16) {
        self.terminal_geometry()
            .cell_at_or_clamped(position.x.into(), position.y.into())
    }

    /// 命中测试：窗口坐标落在 OSC 8 链接上时返回该链接。
    ///
    /// 只在终端页、网格范围内、且输入法未处于预编辑时生效，避免影响侧栏、
    /// 标题栏与基础输入。
    fn link_at_position(&self, position: gpui::Point<gpui::Pixels>) -> Option<HoverLink> {
        if self.route != Route::Terminal || !self.marked_text.is_empty() {
            return None;
        }
        let cell = self
            .terminal_geometry()
            .cell_at(position.x.into(), position.y.into())?;
        self.links
            .cached
            .iter()
            .find(|link| link.contains(cell))
            .cloned()
    }

    /// 按住系统修饰键悬停超链接：手型光标与整段高亮。
    ///
    /// 无修饰键时清除悬停状态，保持与未实现前一致的终端行为。
    fn update_hover(&mut self, position: gpui::Point<gpui::Pixels>, cx: &mut Context<Self>) {
        let next = if self.links.platform_modifier_down {
            self.link_at_position(position)
        } else {
            None
        };
        if self.links.hover != next {
            self.links.hover = next;
            cx.notify();
        }
    }

    fn handle_modifiers_changed(&mut self, platform: bool, cx: &mut Context<Self>) {
        if self.links.platform_modifier_down == platform {
            return;
        }
        self.links.platform_modifier_down = platform;
        if !platform {
            self.links.hover = None;
        }
        cx.notify();
    }

    /// 打开链接：校验 scheme 后交给系统默认应用，不阻塞终端。
    ///
    /// 文本识别得到的相对路径以当前项目目录为基准；OSC 8 目标按原样解析。
    fn open_hover_link(&mut self, link: &HoverLink, cx: &mut Context<Self>) {
        match opener::resolve_link(link.kind, &link.uri, &self.current().directory) {
            Ok(target) => {
                cx.open_url(&target.url());
                self.links.error = None;
            }
            Err(error) => {
                self.links.error = Some(error.message());
                cx.notify();
            }
        }
    }

    fn start_selection(
        &mut self,
        position: gpui::Point<gpui::Pixels>,
        platform_modifier: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        trace_selection("按下", position);
        self.focus.focus(window, cx);
        self.selection_active = false;
        self.reported_mouse_cell = None;
        // 修饰键 + 链接优先于 Pi 鼠标协议与拖选：与 iTerm2 一致，
        // 不启动选区、不向 Pi 转发点击，也不改变终端内容。
        if platform_modifier && let Some(link) = self.link_at_position(position) {
            trace_selection("打开链接", link.kind);
            // 同一次手势的松开跟随本次按下被吞掉，避免向 Pi 发送孤立的 release。
            self.links.click_consumed = true;
            self.open_hover_link(&link, cx);
            return;
        }
        let point = self.terminal_cell_at(position);
        if let Some(sequence) = self
            .current()
            .terminal
            .mouse_button_sequence(point.0, point.1, false)
        {
            trace_selection("转发 Pi 鼠标报告", point);
            trace_selection(
                "Pi 请求拖动报告",
                self.current()
                    .terminal
                    .mouse_drag_sequence(point.0, point.1)
                    .is_some(),
            );
            self.reported_mouse_cell = Some(point);
            self.current_mut().selection = None;
            self.write_repeated(&sequence, 1, cx);
            return;
        }
        self.selection_active = true;
        self.current_mut().selection = Some(TerminalSelection::new(point, point));
        self.selection_dragged = false;
        cx.notify();
    }

    fn update_selection(&mut self, position: gpui::Point<gpui::Pixels>, cx: &mut Context<Self>) {
        if !self.selection_active {
            return;
        }
        let Some(selection) = self.current().selection else {
            return;
        };
        let point = self.terminal_cell_at(position);
        self.selection_dragged |= point != selection.anchor();
        self.current_mut().selection = Some(selection.with_head(point));
        trace_selection("更新选区", self.current().selection);
        cx.notify();
    }

    fn forward_mouse_drag(&mut self, event: &MouseMoveEvent, cx: &mut Context<Self>) {
        let Some(previous) = self.reported_mouse_cell else {
            return;
        };
        if !event.dragging() {
            self.reported_mouse_cell = None;
            return;
        }
        let point = self.terminal_cell_at(event.position);
        if point == previous {
            return;
        }
        self.reported_mouse_cell = Some(point);
        if let Some(sequence) = self
            .current()
            .terminal
            .mouse_drag_sequence(point.0, point.1)
        {
            trace_selection("转发 Pi 拖动", point);
            self.write_repeated(&sequence, 1, cx);
        } else {
            trace_selection("终端模式未请求拖动报告", point);
        }
    }

    fn finish_selection(&mut self, position: gpui::Point<gpui::Pixels>, cx: &mut Context<Self>) {
        trace_selection("松开", (position, self.selection_active));
        self.reported_mouse_cell = None;
        if std::mem::take(&mut self.links.click_consumed) {
            // 链接点击已在上次按下时消费，不启动选区也不向 Pi 转发释放。
            self.selection_active = false;
            return;
        }
        let point = self.terminal_cell_at(position);
        if !self.selection_active {
            if let Some(sequence) = self
                .current()
                .terminal
                .mouse_button_sequence(point.0, point.1, true)
            {
                self.write_repeated(&sequence, 1, cx);
            }
            return;
        }
        self.update_selection(position, cx);
        self.selection_active = false;
        if !self.selection_dragged {
            self.current_mut().selection = None;
            cx.notify();
            return;
        }
        if let Some(selection) = self.current().selection {
            let text = self.current().terminal.selection_text(selection);
            if !text.is_empty() {
                cx.write_to_clipboard(ClipboardItem::new_string(text));
            }
        }
    }

    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
    fn handle_scroll(&mut self, event: &gpui::ScrollWheelEvent, cx: &mut Context<Self>) {
        let rows = match event.delta {
            gpui::ScrollDelta::Lines(delta) => delta.y,
            gpui::ScrollDelta::Pixels(delta) => {
                let pixels: f32 = delta.y.into();
                pixels / CELL_HEIGHT
            }
        };
        if rows == 0.0 {
            return;
        }
        if self.current().scroll_rows_accumulator.signum() != rows.signum() {
            self.current_mut().scroll_rows_accumulator = 0.0;
        }
        self.current_mut().scroll_rows_accumulator =
            (self.current_mut().scroll_rows_accumulator + rows).clamp(-100.0, 100.0);
        let whole_rows = self.current().scroll_rows_accumulator.trunc() as i32;
        if whole_rows == 0 {
            return;
        }
        self.current_mut().scroll_rows_accumulator -= whole_rows as f32;
        self.selection_active = false;
        self.current_mut().selection = None;

        let up = whole_rows > 0;
        let count = whole_rows.unsigned_abs().min(100);
        let (row, column) = self.terminal_cell_at(event.position);
        let sequence = self.current().terminal.mouse_wheel_sequence(
            row,
            column,
            up,
            event.modifiers.shift,
            event.modifiers.alt,
            event.modifiers.control,
        );
        if let Some(sequence) = sequence {
            self.write_repeated(&sequence, count, cx);
        } else if self.current().terminal.alternate_screen() {
            self.write_repeated(if up { b"\x1b[A" } else { b"\x1b[B" }, count, cx);
        } else {
            self.current_mut().terminal_mut().scroll_by(whole_rows);
            self.links.invalidate();
            cx.notify();
        }
    }

    fn write_repeated(&mut self, bytes: &[u8], count: u32, cx: &mut Context<Self>) {
        if let Some(id) = self.current_id {
            for _ in 0..count {
                self.controller.send_input(id, bytes);
            }
        }
        cx.notify();
    }

    fn sync_size(&mut self, window: &Window) {
        let viewport = window.viewport_size();
        let next = terminal_size_for_viewport(
            terminal_viewport_width(viewport.width.into(), self.sidebar_visibility),
            viewport.height.into(),
        );
        if next != self.dimensions {
            self.dimensions = next;
            self.links.clear_hover();
            self.links.invalidate();
        }
        self.controller.resize_all(next);
    }

    fn home_icon(data: &'static [u8], size: f32, color: u32) -> impl IntoElement {
        svg()
            .data(data)
            .w(px(size))
            .h(px(size))
            .flex_none()
            .text_color(rgb(color))
    }

    #[allow(clippy::too_many_lines)]
    fn project_card(
        palette: Palette,
        index: usize,
        project: &ProjectEntry,
        running: bool,
        cx: &mut Context<Self>,
    ) -> gpui::AnyElement {
        let name = project.display_name();
        let path = project.path().display().to_string();
        div()
            .id(("project-card", index))
            .debug_selector(move || format!("project-card-{index}"))
            .role(Role::Button)
            .focusable()
            .tab_index(0)
            .focus_style(move |style| control_focus_style(style, palette.accent))
            .active_style(move |style| style.opacity(0.72))
            .aria_label(format!("打开项目 {name}"))
            .w(px(310.0))
            .h(px(190.0))
            .p(px(16.0))
            .flex()
            .flex_col()
            .overflow_hidden()
            .rounded(px(12.0))
            .border_1()
            .border_color(rgb(palette.home_border))
            .bg(rgb(palette.card))
            .cursor_pointer()
            .hover_style(move |style| style.border_color(rgb(palette.accent)))
            .on_click(cx.listener(move |this, _, window, cx| {
                if let Some(project) = this.projects.entries().get(index).cloned() {
                    this.open_project(project, window, cx);
                }
            }))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(10.0))
                    .child(
                        div()
                            .w(px(34.0))
                            .h(px(34.0))
                            .flex_none()
                            .flex()
                            .items_center()
                            .justify_center()
                            .rounded(px(8.0))
                            .border_1()
                            .border_color(rgb(palette.home_border))
                            .bg(rgb(palette.surface))
                            .child(Self::home_icon(
                                include_bytes!("../../../../assets/home/robot.svg"),
                                16.0,
                                palette.secondary,
                            )),
                    )
                    .child(
                        div()
                            .min_w_0()
                            .flex_1()
                            .overflow_hidden()
                            .text_ellipsis()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_size(px(14.0))
                            .child(name),
                    )
                    .child(
                        div()
                            .flex_none()
                            .px(px(8.0))
                            .py(px(4.0))
                            .rounded(px(12.0))
                            .border_1()
                            .border_color(rgb(if running {
                                palette.success_border
                            } else {
                                palette.home_border
                            }))
                            .text_color(rgb(if running {
                                palette.success
                            } else {
                                palette.hint
                            }))
                            .text_size(px(11.0))
                            .child(if running {
                                "● 运行中"
                            } else {
                                "未打开"
                            }),
                    ),
            )
            .child(
                div()
                    .mt(px(18.0))
                    .px(px(10.0))
                    .h(px(32.0))
                    .flex()
                    .items_center()
                    .gap(px(7.0))
                    .min_w_0()
                    .rounded(px(6.0))
                    .border_1()
                    .border_color(rgb(palette.home_border))
                    .bg(rgb(palette.path))
                    .text_size(px(11.0))
                    .child(Self::home_icon(
                        include_bytes!("../../../../assets/home/folder.svg"),
                        14.0,
                        palette.hint,
                    ))
                    .child(
                        div()
                            .min_w_0()
                            .overflow_hidden()
                            .text_ellipsis()
                            .child(path),
                    ),
            )
            .child(
                div()
                    .mt(px(16.0))
                    .text_size(px(12.0))
                    .text_color(rgb(palette.secondary))
                    .child(if running {
                        "› 返回正在运行的 Pi 终端"
                    } else {
                        "› 打开 Pi 终端"
                    }),
            )
            .child(div().flex_1())
            .child(
                div()
                    .border_t_1()
                    .border_color(rgb(palette.home_border))
                    .pt(px(10.0))
                    .text_size(px(11.0))
                    .text_color(rgb(palette.hint))
                    .child("Pi · 本地终端"),
            )
            .into_any_element()
    }

    fn project_picker_panel(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let palette = self.theme.palette();
        let selected = self
            .project_picker
            .as_ref()
            .and_then(|picker| picker.selected);
        div()
            .id("project-picker-overlay")
            .absolute()
            .inset_0()
            .flex()
            .items_center()
            .justify_center()
            .bg(rgba(0x0000_0060))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_mouse_up(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_scroll_wheel(|_, _, cx| cx.stop_propagation())
            .on_click(cx.listener(|this, _, _, cx| {
                this.project_picker = None;
                cx.notify();
            }))
            .child(
                div()
                    .id("project-picker")
                    .w(px(460.0))
                    .p(px(16.0))
                    .rounded(px(12.0))
                    .border_1()
                    .border_color(rgb(palette.border))
                    .bg(rgb(palette.background))
                    .on_click(|_, _, cx| cx.stop_propagation())
                    .child(div().font_weight(FontWeight::SEMIBOLD).child("切换项目"))
                    .child(
                        div()
                            .mt(px(8.0))
                            .text_size(px(11.0))
                            .text_color(rgb(palette.muted))
                            .child("⌘J / ↓ 向下 · ⌘K / ↑ 向上 · Enter 打开 · Esc 取消"),
                    )
                    .child(
                        div()
                            .id("project-picker-list")
                            .mt(px(12.0))
                            .max_h(px(280.0))
                            .overflow_y_scroll()
                            .track_scroll(&self.project_picker_scroll)
                            .when(self.projects.entries().is_empty(), |list| {
                                list.child(div().p(px(12.0)).child("暂无项目，请先新建项目"))
                            })
                            .children(self.projects.entries().iter().enumerate().map(
                                |(index, project)| {
                                    div()
                                        .id(("project-picker-item", index))
                                        .role(Role::Button)
                                        .focusable()
                                        .tab_index(0)
                                        .focus_style(move |style| {
                                            control_focus_style(style, palette.accent)
                                        })
                                        .active_style(move |style| style.opacity(0.72))
                                        .px(px(12.0))
                                        .py(px(8.0))
                                        .rounded(px(8.0))
                                        .cursor_pointer()
                                        .when(selected == Some(index), |row| {
                                            row.bg(rgb(palette.selected))
                                        })
                                        .hover_style(move |style| style.bg(rgb(palette.selected)))
                                        .on_click(cx.listener(move |this, _, window, cx| {
                                            cx.stop_propagation();
                                            this.project_picker = None;
                                            if let Some(project) =
                                                this.projects.entries().get(index).cloned()
                                            {
                                                this.open_project(project, window, cx);
                                            }
                                        }))
                                        .child(div().truncate().child(project.display_name()))
                                        .child(
                                            div()
                                                .truncate()
                                                .text_size(px(11.0))
                                                .text_color(rgb(palette.muted))
                                                .child(project.path().display().to_string()),
                                        )
                                },
                            )),
                    ),
            )
    }

    fn name_input_text(&self) -> Option<String> {
        let draft = self.project_draft.as_ref()?;
        let mut text = draft.name.clone();
        if !draft.marked_text.is_empty() {
            text.replace_range(self.name_edit.range(&draft.name), &draft.marked_text);
        }
        Some(text)
    }

    #[allow(clippy::too_many_lines)]
    fn project_name_input(
        &self,
        name_input_focused: bool,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let palette = self.theme.palette();
        let (name, marked) = self.project_draft.as_ref().map_or(("", ""), |draft| {
            (draft.name.as_str(), draft.marked_text.as_str())
        });
        let range = self.name_edit.range(name);
        let cursor = self.name_edit.cursor(name);
        let name_is_empty = name.is_empty() && marked.is_empty();
        let mut parts = vec![
            div()
                .flex_none()
                .child(name[..range.start].to_string())
                .into_any_element(),
        ];
        let selection = || {
            div()
                .flex_none()
                .bg(rgb(palette.selected))
                .child(name[range.clone()].to_string())
                .into_any_element()
        };
        if marked.is_empty() && cursor == range.end && !range.is_empty() {
            parts.push(selection());
        }
        if !marked.is_empty() {
            parts.push(
                div()
                    .flex_none()
                    .child(marked.to_string())
                    .into_any_element(),
            );
        }
        if name_input_focused {
            parts.push(
                div()
                    .id("project-name-caret")
                    .w(px(1.0))
                    .h(px(18.0))
                    .flex_none()
                    .bg(rgb(palette.accent))
                    .with_animation(
                        "project-name-caret-blink",
                        Animation::new(Duration::from_secs(1))
                            .repeat_synced()
                            .with_max_fps(4.0),
                        |caret, delta| {
                            let visible = delta < 0.5;
                            caret
                                .opacity(if visible { 1.0 } else { 0.0 })
                                .when(visible, |caret| {
                                    caret.debug_selector(|| "project-name-caret".into())
                                })
                        },
                    )
                    .into_any_element(),
            );
        }
        if marked.is_empty() && cursor == range.start && !range.is_empty() {
            parts.push(selection());
        }
        parts.push(
            div()
                .flex_none()
                .child(name[range.end..].to_string())
                .into_any_element(),
        );
        if name_is_empty {
            parts.push(
                div()
                    .text_color(rgb(palette.muted))
                    .child("项目名称（可为空）")
                    .into_any_element(),
            );
        }
        let draft_entity = cx.entity();
        let focus = self.focus.clone();
        div()
            .mt(px(16.0))
            .h(px(42.0))
            .text_size(px(14.0))
            .relative()
            .flex()
            .items_center()
            .px(px(12.0))
            .rounded(px(8.0))
            .border_1()
            .border_color(rgb(palette.accent))
            .bg(rgb(palette.titlebar))
            .overflow_hidden()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, window, cx| {
                    this.focus.focus(window, cx);
                    cx.stop_propagation();
                }),
            )
            .child(div().min_w_0().flex().items_center().children(parts))
            .child(
                canvas(
                    move |_, _, _| (),
                    move |bounds, (), window, cx| {
                        window.handle_input(
                            &focus,
                            ElementInputHandler::new(bounds, draft_entity),
                            cx,
                        );
                    },
                )
                .absolute()
                .inset_0(),
            )
    }

    fn project_draft_panel(
        &self,
        name_input_focused: bool,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let palette = self.theme.palette();
        let path = self
            .project_draft
            .as_ref()
            .map_or_else(String::new, |draft| draft.path.display().to_string());
        div()
            .absolute()
            .inset_0()
            .flex()
            .items_center()
            .justify_center()
            .bg(rgba(0x3c38_3650))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_mouse_up(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_scroll_wheel(|_, _, cx| cx.stop_propagation())
            .child(
                div()
                    .w(px(460.0))
                    .p(px(20.0))
                    .rounded(px(12.0))
                    .border_1()
                    .border_color(rgb(palette.border))
                    .bg(rgb(palette.background))
                    .child(div().font_weight(FontWeight::SEMIBOLD).child("创建项目"))
                    .child(
                        div()
                            .mt(px(8.0))
                            .text_size(px(11.0))
                            .text_color(rgb(palette.muted))
                            .child(path),
                    )
                    .child(self.project_name_input(name_input_focused, cx))
                    .child(
                        div()
                            .mt(px(16.0))
                            .flex()
                            .justify_end()
                            .gap(px(8.0))
                            .child(
                                div()
                                    .id("cancel-project")
                                    .hover_style(|style| style.opacity(0.85))
                                    .track_focus(&self.draft_cancel_focus)
                                    .role(Role::Button)
                                    .focusable()
                                    .tab_index(0)
                                    .focus_style(move |style| {
                                        control_focus_style(style, palette.accent)
                                    })
                                    .active_style(move |style| style.opacity(0.72))
                                    .px(px(12.0))
                                    .py(px(8.0))
                                    .rounded(px(8.0))
                                    .cursor_pointer()
                                    .on_mouse_down(MouseButton::Left, |_, _, cx| {
                                        cx.stop_propagation();
                                    })
                                    .on_mouse_up(MouseButton::Left, |_, _, cx| {
                                        cx.stop_propagation();
                                    })
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        this.project_draft = None;
                                        this.focus.focus(window, cx);
                                        cx.notify();
                                    }))
                                    .child("取消"),
                            )
                            .child(
                                div()
                                    .id("create-project-confirm")
                                    .hover_style(|style| style.opacity(0.85))
                                    .track_focus(&self.draft_confirm_focus)
                                    .debug_selector(|| "create-project-confirm".into())
                                    .role(Role::Button)
                                    .focusable()
                                    .tab_index(0)
                                    .focus_style(move |style| {
                                        control_focus_style(style, palette.accent)
                                    })
                                    .active_style(move |style| style.opacity(0.72))
                                    .px(px(12.0))
                                    .py(px(8.0))
                                    .rounded(px(8.0))
                                    .bg(rgb(palette.foreground))
                                    .text_color(rgb(palette.background))
                                    .cursor_pointer()
                                    .on_mouse_down(MouseButton::Left, |_, _, cx| {
                                        cx.stop_propagation();
                                    })
                                    .on_mouse_up(MouseButton::Left, |_, _, cx| {
                                        cx.stop_propagation();
                                    })
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        this.save_project_draft(window, cx);
                                    }))
                                    .child("创建"),
                            ),
                    ),
            )
    }

    #[allow(clippy::too_many_lines)]
    fn project_sidebar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let palette = self.theme.palette();
        let total = self.projects.entries().len();
        div()
            .id("project-sidebar")
            .w(px(PROJECT_SIDEBAR_WIDTH))
            .flex_none()
            .flex()
            .flex_col()
            .min_h_0()
            .overflow_y_scroll()
            .border_r_1()
            .border_color(rgb(palette.home_border))
            .bg(rgb(palette.sidebar))
            .child(
                div()
                    .id("sidebar-home")
                    .role(Role::Button)
                    .focusable()
                    .tab_index(0)
                    .focus_style(move |style| control_focus_style(style, palette.accent))
                    .active_style(move |style| style.opacity(0.72))
                    .cursor_pointer()
                    .on_click(cx.listener(|this, _, window, cx| {
                        this.reset_interaction();
                        this.route = Route::Home;
                        this.focus.focus(window, cx);
                        cx.notify();
                    }))
                    .mx(px(12.0))
                    .px(px(12.0))
                    .h(px(36.0))
                    .flex()
                    .items_center()
                    .gap(px(10.0))
                    .rounded(px(8.0))
                    .border_1()
                    .border_color(rgb(palette.home_border))
                    .bg(rgb(if self.route == Route::Home {
                        palette.selected
                    } else {
                        palette.sidebar
                    }))
                    .hover_style(move |style| style.bg(rgb(palette.selected)))
                    .child(Self::home_icon(
                        include_bytes!("../../../../assets/home/grid.svg"),
                        16.0,
                        palette.accent,
                    ))
                    .child(div().flex_1().text_size(px(13.0)).child("工作台"))
                    .child(
                        div()
                            .px(px(6.0))
                            .rounded(px(5.0))
                            .bg(rgb(palette.badge))
                            .text_size(px(11.0))
                            .child(total.to_string()),
                    ),
            )
            .child(
                div()
                    .mt(px(22.0))
                    .px(px(18.0))
                    .text_size(px(11.0))
                    .text_color(rgb(palette.hint))
                    .child("本地项目目录"),
            )
            .children(
                self.projects
                    .entries()
                    .iter()
                    .enumerate()
                    .map(|(index, project)| {
                        let name = project.display_name();
                        let snapshot = self.project_session_snapshot(project.path());
                        let working_animation_id: Arc<Path> =
                            Arc::from(project.path().to_path_buf().into_boxed_path());
                        let selected = self.route == Route::Terminal
                            && self
                                .current_id
                                .and_then(|id| self.controller.get(id))
                                .is_some_and(|session| session.directory == project.path());
                        div()
                            .id(("sidebar-project", index))
                            .role(Role::Button)
                            .focusable()
                            .tab_index(0)
                            .focus_style(move |style| control_focus_style(style, palette.accent))
                            .active_style(move |style| style.opacity(0.72))
                            .mx(px(12.0))
                            .mt(px(3.0))
                            .px(px(9.0))
                            .h(px(31.0))
                            .flex()
                            .items_center()
                            .gap(px(8.0))
                            .rounded(px(6.0))
                            .bg(rgb(if selected {
                                palette.selected
                            } else {
                                palette.sidebar
                            }))
                            .cursor_pointer()
                            .hover_style(move |style| style.bg(rgb(palette.selected)))
                            .on_click(cx.listener(move |this, _, window, cx| {
                                if let Some(project) = this.projects.entries().get(index).cloned() {
                                    this.open_project(project, window, cx);
                                }
                            }))
                            .child(Self::home_icon(
                                include_bytes!("../../../../assets/home/folder.svg"),
                                14.0,
                                palette.hint,
                            ))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .overflow_hidden()
                                    .text_ellipsis()
                                    .text_size(px(11.0))
                                    .text_color(rgb(palette.secondary))
                                    .child(name),
                            )
                            .child(
                                div()
                                    .id(("sidebar-project-status", index))
                                    .aria_label(if snapshot.pi_working {
                                        "Pi 正在工作"
                                    } else if snapshot.process_running {
                                        "Pi 已打开"
                                    } else {
                                        "未打开"
                                    })
                                    .w(px(12.0))
                                    .h(px(12.0))
                                    .flex_none()
                                    .relative()
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .when(snapshot.pi_working, |status| {
                                        status.child(
                                            div()
                                                .w(px(12.0))
                                                .h(px(12.0))
                                                .relative()
                                                .flex()
                                                .items_center()
                                                .justify_center()
                                                .with_animation(
                                                    working_animation_id,
                                                    Animation::new(Duration::from_millis(800))
                                                        .repeat_synced()
                                                        .with_max_fps(12.0),
                                                    move |indicator, delta| {
                                                        let flash =
                                                            (std::f32::consts::PI * delta).sin();
                                                        indicator.opacity(0.35 + 0.65 * flash)
                                                    },
                                                )
                                                .child(
                                                    div()
                                                        .absolute()
                                                        .w(px(12.0))
                                                        .h(px(12.0))
                                                        .rounded_full()
                                                        .bg(rgb(palette.status_working))
                                                        .opacity(0.32),
                                                )
                                                .child(
                                                    div()
                                                        .absolute()
                                                        .w(px(8.0))
                                                        .h(px(8.0))
                                                        .rounded_full()
                                                        .bg(rgb(palette.status_working)),
                                                ),
                                        )
                                    })
                                    .when(!snapshot.pi_working, |status| {
                                        status.child(
                                            div()
                                                .absolute()
                                                .w(px(6.0))
                                                .h(px(6.0))
                                                .rounded_full()
                                                .bg(rgb(if snapshot.process_running {
                                                    palette.status_running
                                                } else {
                                                    palette.status_idle
                                                })),
                                        )
                                    }),
                            )
                    }),
            )
            .child(div().flex_1())
    }

    #[allow(clippy::too_many_lines)]
    fn home_page(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let palette = self.theme.palette();
        let process_running_for = |path: &Path| self.project_session_snapshot(path).process_running;
        let total = self.projects.entries().len();
        let active = self
            .projects
            .entries()
            .iter()
            .filter(|p| process_running_for(p.path()))
            .count();
        let cards = self
            .projects
            .entries()
            .iter()
            .enumerate()
            .filter(|(_, project)| {
                matches_project(
                    project,
                    "",
                    process_running_for(project.path()),
                    self.home_filter,
                )
            })
            .map(|(index, project)| {
                Self::project_card(
                    palette,
                    index,
                    project,
                    process_running_for(project.path()),
                    cx,
                )
            })
            .collect::<Vec<_>>();
        let empty = cards.is_empty();
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .bg(rgb(palette.home_background))
            .child(
                div()
                    .relative()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .child(
                        div()
                            .px(px(24.0))
                            .py(px(18.0))
                            .border_b_1()
                            .border_color(rgb(palette.home_border))
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap(px(12.0))
                            .child(
                                div()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .gap(px(5.0))
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap(px(8.0))
                                            .child(
                                                div()
                                                    .text_size(px(19.0))
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .child("项目工作区"),
                                            )
                                            .child(
                                                div()
                                                    .px(px(8.0))
                                                    .py(px(3.0))
                                                    .rounded(px(12.0))
                                                    .border_1()
                                                    .border_color(rgb(palette.success_border))
                                                    .text_color(rgb(palette.success))
                                                    .text_size(px(11.0))
                                                    .child(format!("● {active} 运行中")),
                                            ),
                                    )
                                    .child(
                                        div()
                                            .text_size(px(11.0))
                                            .text_color(rgb(palette.hint))
                                            .child("每个项目在自己的本地目录中运行 Pi 终端。"),
                                    ),
                            )
                            .child(
                                div()
                                    .flex_none()
                                    .flex()
                                    .items_center()
                                    .gap(px(6.0))
                                    .child(self.home_filter_button("全部", ProjectFilter::All, cx))
                                    .child(self.home_filter_button(
                                        "运行中",
                                        ProjectFilter::Running,
                                        cx,
                                    ))
                                    .child(self.home_filter_button(
                                        "未打开",
                                        ProjectFilter::Idle,
                                        cx,
                                    )),
                            ),
                    )
                    .when_some(self.projects_error.clone(), |page, error| {
                        page.child(
                            div()
                                .mx(px(24.0))
                                .mt(px(12.0))
                                .text_color(rgb(palette.error))
                                .child(error),
                        )
                    })
                    .when(empty, |page| {
                        page.child(div().m(px(24.0)).text_color(rgb(palette.hint)).child(
                            if total == 0 {
                                "还没有项目，点击右上角新建项目"
                            } else {
                                "没有匹配的项目"
                            },
                        ))
                    })
                    .child(
                        div()
                            .id("project-card-scroll")
                            .debug_selector(|| "project-card-scroll".into())
                            .flex_1()
                            .min_h_0()
                            .overflow_y_scroll()
                            .child(
                                div()
                                    .p(px(24.0))
                                    .flex()
                                    .flex_wrap()
                                    .gap(px(16.0))
                                    .children(cards),
                            ),
                    ),
            )
    }

    fn home_filter_button(
        &self,
        label: &'static str,
        filter: ProjectFilter,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let palette = self.theme.palette();
        let selected = self.home_filter == filter;
        div()
            .id(label)
            .role(Role::Button)
            .focusable()
            .tab_index(0)
            .focus_style(move |style| control_focus_style(style, palette.accent))
            .active_style(move |style| style.opacity(0.72))
            .px(px(10.0))
            .py(px(6.0))
            .rounded(px(6.0))
            .cursor_pointer()
            .bg(rgb(if selected {
                palette.selected
            } else {
                palette.surface
            }))
            .text_color(rgb(if selected {
                palette.foreground
            } else {
                palette.hint
            }))
            .text_size(px(11.0))
            .hover_style(move |style| style.text_color(rgb(palette.foreground)))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.home_filter = filter;
                cx.notify();
            }))
            .child(label)
    }

    /// 打开链接失败的非阻塞提示：不遮挡终端内容，不影响 Pi 进程。
    fn link_error_toast(&self, message: String, cx: &mut Context<Self>) -> impl IntoElement {
        let palette = self.theme.palette();
        div()
            .id("link-error-toast")
            .role(Role::Alert)
            .absolute()
            .left(px(12.0))
            .bottom(px(12.0))
            .max_w(px(420.0))
            .px(px(12.0))
            .py(px(8.0))
            .rounded(px(8.0))
            .border_1()
            .border_color(rgb(palette.border))
            .bg(rgb(palette.titlebar))
            .text_size(px(12.0))
            .text_color(rgb(palette.error))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_mouse_up(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(cx.listener(|this, _, _, cx| {
                this.links.error = None;
                cx.notify();
            }))
            .child(message)
    }

    fn status_panel(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let palette = self.theme.palette();
        let (title, detail, action) = match self.current().phase() {
            Phase::Stopping => (
                "正在关闭 Pi".to_string(),
                self.current().failure().map_or_else(
                    || "正在回收终端资源…".into(),
                    |failure| failure.message.clone(),
                ),
                None,
            ),
            Phase::Starting => (
                "正在启动 Pi…".to_string(),
                "正在创建 PTY 并加载当前工作目录。".to_string(),
                None,
            ),
            Phase::Exited => (
                self.current().exit().map(|exit| exit.code).map_or_else(
                    || "Pi 已停止".to_string(),
                    |code| format!("Pi 已退出（代码 {code}）"),
                ),
                "终端内容已保留，可以在相同目录重新启动。".to_string(),
                Some("重新启动"),
            ),
            Phase::Error => (
                "终端发生错误".to_string(),
                self.current()
                    .failure()
                    .map_or_else(String::new, |failure| failure.message.clone()),
                Some("重试启动"),
            ),
            Phase::Running => (String::new(), String::new(), None),
        };
        div()
            .absolute()
            .inset_0()
            .flex()
            .items_center()
            .justify_center()
            .bg(gpui::rgba((palette.titlebar << 8) | 0x66))
            .child(
                div()
                    .w(px(420.0))
                    .p(px(20.0))
                    .rounded(px(12.0))
                    .border_1()
                    .border_color(rgb(palette.border))
                    .bg(rgb(palette.titlebar))
                    .text_color(rgb(palette.foreground))
                    .child(div().font_weight(FontWeight::SEMIBOLD).child(title))
                    .child(
                        div()
                            .mt(px(8.0))
                            .text_size(px(12.0))
                            .text_color(rgb(if self.current().phase() == Phase::Error {
                                palette.error
                            } else {
                                palette.muted
                            }))
                            .child(detail),
                    )
                    .when_some(action, |panel, label| {
                        panel.child(
                            div()
                                .id("status-restart")
                                .role(Role::Button)
                                .focusable()
                                .tab_index(0)
                                .focus_style(move |style| {
                                    control_focus_style(style, palette.accent)
                                })
                                .active_style(move |style| style.opacity(0.72))
                                .aria_label(label)
                                .mt(px(16.0))
                                .px(px(12.0))
                                .py(px(8.0))
                                .rounded(px(8.0))
                                .bg(rgb(palette.foreground))
                                .text_color(rgb(palette.background))
                                .text_size(px(12.0))
                                .cursor_pointer()
                                .hover_style(|style| style.opacity(0.9))
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.focus.focus(window, cx);
                                    this.restart(cx);
                                }))
                                .child(label),
                        )
                    }),
            )
    }
}

impl EntityInputHandler for LureApp {
    fn text_for_range(
        &mut self,
        range: Range<usize>,
        adjusted_range: &mut Option<Range<usize>>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<String> {
        let text = self.name_input_text()?;
        let start = byte_offset(&text, range.start);
        let end = byte_offset(&text, range.end);
        *adjusted_range =
            Some(text[..start].encode_utf16().count()..text[..end].encode_utf16().count());
        Some(text.get(start..end)?.to_string())
    }

    fn selected_text_range(
        &mut self,
        _ignore_disabled_input: bool,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        if let Some(draft) = &self.project_draft {
            let range = self.name_edit.range(&draft.name);
            if !draft.marked_text.is_empty() {
                let end = draft.name[..range.start].encode_utf16().count()
                    + draft.marked_text.encode_utf16().count();
                return Some(UTF16Selection {
                    range: end..end,
                    reversed: false,
                });
            }
            return Some(UTF16Selection {
                range: draft.name[..range.start].encode_utf16().count()
                    ..draft.name[..range.end].encode_utf16().count(),
                reversed: self.name_edit.cursor(&draft.name) == range.start && !range.is_empty(),
            });
        }
        Some(UTF16Selection {
            range: 0..0,
            reversed: false,
        })
    }

    fn marked_text_range(
        &self,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<Range<usize>> {
        if let Some(draft) = self.project_draft.as_ref() {
            return (!draft.marked_text.is_empty()).then(|| {
                let start = draft.name[..self.name_edit.range(&draft.name).start]
                    .encode_utf16()
                    .count();
                start..start + draft.marked_text.encode_utf16().count()
            });
        }
        (!self.marked_text.is_empty()).then(|| 0..self.marked_text.encode_utf16().count())
    }

    fn unmark_text(&mut self, _window: &mut Window, cx: &mut Context<Self>) {
        if let Some(draft) = self.project_draft.as_mut() {
            draft.marked_text.clear();
            cx.notify();
        } else if !self.marked_text.is_empty() {
            self.marked_text.clear();
            cx.notify();
        }
    }

    fn replace_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.project_picker.is_some() || !self.focus.is_focused(window) {
            return;
        }
        if let Some(draft) = self.project_draft.as_mut() {
            let composing = !draft.marked_text.is_empty();
            draft.marked_text.clear();
            let range = range.filter(|_| !composing).map(|range| {
                byte_offset(&draft.name, range.start)..byte_offset(&draft.name, range.end)
            });
            self.name_edit.replace(&mut draft.name, range, text);
        } else {
            self.marked_text.clear();
            if self.route == Route::Terminal && !text.is_empty() {
                self.write(text.as_bytes(), cx);
            }
        }
        cx.notify();
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        _range: Option<Range<usize>>,
        new_text: &str,
        _new_selected_range: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.project_picker.is_some() || !self.focus.is_focused(window) {
            return;
        }
        if let Some(draft) = self.project_draft.as_mut() {
            draft.marked_text.clear();
            draft.marked_text.push_str(new_text);
        } else {
            self.marked_text.clear();
            self.marked_text.push_str(new_text);
        }
        cx.notify();
    }

    fn bounds_for_range(
        &mut self,
        range_utf16: Range<usize>,
        element_bounds: Bounds<gpui::Pixels>,
        window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<Bounds<gpui::Pixels>> {
        if let Some(text) = self.name_input_text() {
            let end = byte_offset(&text, range_utf16.start);
            let prefix = text[..end].to_string();
            let run = window.text_style().to_run(prefix.len());
            let line = window
                .text_system()
                .shape_line(prefix.into(), px(14.0), &[run]);
            let x = (element_bounds.left() + px(12.0) + line.width())
                .min(element_bounds.right() - px(12.0));
            return Some(Bounds::new(
                point(x, element_bounds.top() + px(12.0)),
                size(px(1.0), px(18.0)),
            ));
        }
        let cursor = self
            .current_id
            .and_then(|id| self.controller.get(id))?
            .terminal
            .cursor();
        let composition_offset = u16::try_from(range_utf16.start).unwrap_or(u16::MAX);
        Some(Bounds::new(
            point(
                element_bounds.left()
                    + px(CELL_WIDTH * (f32::from(cursor.1) + f32::from(composition_offset))),
                element_bounds.top() + px(CELL_HEIGHT * f32::from(cursor.0)),
            ),
            size(px(CELL_WIDTH), px(CELL_HEIGHT)),
        ))
    }

    fn character_index_for_point(
        &mut self,
        _point: gpui::Point<gpui::Pixels>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<usize> {
        None
    }
}

struct PaintedRun {
    column: u16,
    columns: u16,
    background: u32,
    shaped: Option<gpui::ShapedLine>,
}

fn shape_terminal_row(line: &TerminalLine, window: &Window) -> Vec<PaintedRun> {
    let mut column = 0;
    line.runs()
        .into_iter()
        .map(|run| {
            let shaped = if run.text.is_empty() {
                None
            } else {
                let mut font = terminal_font();
                if run.bold {
                    font.weight = FontWeight::BOLD;
                }
                if run.italic {
                    font.style = FontStyle::Italic;
                }
                let color = rgb_to_hsla(rgb(run.foreground));
                let text_run = TextRun {
                    len: run.text.len(),
                    font,
                    color,
                    background_color: None,
                    underline: run.underline.then_some(UnderlineStyle {
                        thickness: px(1.0),
                        color: Some(color),
                        wavy: false,
                    }),
                    strikethrough: None,
                    letter_spacing: None,
                };
                // 13px JetBrainsMono 的自然字进宽约 7.8px，
                // 长行若直接整段塑形，边框和竖线会逐列偏离 8px 网格。
                let mut text_run = text_run;
                if run.text.is_ascii() && run.columns > 1 {
                    let measured = window.text_system().shape_line(
                        run.text.clone().into(),
                        px(13.0),
                        &[text_run.clone()],
                    );
                    text_run.letter_spacing =
                        lure_desktop::desktop::terminal_view::terminal_run_tracking(
                            f32::from(measured.width()),
                            run.text.len(),
                            run.columns,
                        )
                        .map(px);
                }
                Some(
                    window
                        .text_system()
                        .shape_line(run.text.into(), px(13.0), &[text_run]),
                )
            };
            let painted = PaintedRun {
                column,
                columns: run.columns,
                background: run.background,
                shaped,
            };
            column += run.columns;
            painted
        })
        .collect()
}

impl Render for LureApp {
    #[allow(clippy::too_many_lines)]
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let palette = self.theme.palette();
        if self.route == Route::Terminal {
            self.sync_size(window);
        }
        let current = self.current_id.and_then(|id| self.controller.get_mut(id));
        let (cursor, _running, cursor_visible, scrollback, terminal_rows, graphics, selection) =
            if let Some(state) = current {
                state
                    .terminal_mut()
                    .set_palette(self.theme.terminal_palette());
                let running = state.phase() == Phase::Running;
                let rows = if self.route == Route::Terminal {
                    state
                        .terminal
                        .cached_visible_rows(&mut self.visible_rows, |line| {
                            shape_terminal_row(line, window)
                        })
                } else {
                    self.visible_rows = VisibleRowCache::default();
                    Vec::new()
                };
                (
                    state.terminal.cursor(),
                    running,
                    running && state.terminal.cursor_visible(),
                    state.terminal.scrollback(),
                    rows,
                    state.terminal.graphics(),
                    state.selection,
                )
            } else {
                ((0, 0), false, false, 0, Vec::new(), Vec::new(), None)
            };
        let marked_text = self.marked_text.clone();
        for image in self.controller.take_released_images() {
            let _ = window.drop_image(image);
        }
        let graphics_owner = self.current_id.and_then(|id| {
            self.controller.get(id).map(|state| GraphicsOwner {
                session: id,
                generation: state.generation(),
            })
        });
        let graphics = graphics_owner
            .map(|owner| self.graphics.borrow().visible(owner, graphics))
            .unwrap_or_default();
        let graphics_manager = self.graphics.clone();
        if self.selection_active {
            trace_selection("渲染", selection);
        }
        // 链接由 OSC 8 元数据与路径形态识别共同产出；后台会话不参与命中测试。
        // 全视口扫描只在终端内容或视口变化后重算，避免每帧重复识别。
        if self.route == Route::Terminal && self.links.cache_dirty {
            self.links.cached = self.current().terminal.visible_links();
            self.links.cache_dirty = false;
        }
        let links = if self.route == Route::Terminal {
            self.links.cached.clone()
        } else {
            Vec::new()
        };
        let hover_link = if self.selection_active {
            None
        } else {
            self.links.hover.clone()
        };
        let link_highlight = (palette.accent << 8) | 0x33;
        let geometry = self.terminal_geometry();
        let platform_modifier_down = self.links.platform_modifier_down;
        let link_geometry = geometry;
        let dimensions = self.dimensions;
        let terminal_entity = cx.entity();
        let input_focus = self.focus.clone();
        let name_input_focused = self.focus.is_focused(window);
        let route = self.route;
        div()
            .id("lure-application")
            .relative()
            .role(Role::Application)
            .aria_label("Lure Pi 桌面终端")
            .track_focus(&self.focus)
            .tab_group()
            // 快捷键上下文必须与焦点节点同层，弹框关闭后不拦截 Pi 快捷键。
            .when(self.project_picker.is_some(), |app| {
                app.key_context("ProjectPicker")
                    .on_action(cx.listener(|this, _: &NextProject, _, cx| {
                        this.navigate_project_picker(true, cx);
                    }))
                    .on_action(cx.listener(|this, _: &PreviousProject, _, cx| {
                        this.navigate_project_picker(false, cx);
                    }))
            })
            .on_key_down(cx.listener(Self::handle_key))
            // 修饰键事件沿「焦点节点 → 根」冒泡，必须挂在焦点节点上；
            // 挂在终端子节点上永远收不到，按 Command 时不会刷新光标。
            .on_modifiers_changed(cx.listener(
                |this, event: &gpui::ModifiersChangedEvent, window, cx| {
                    this.handle_modifiers_changed(event.modifiers.platform, cx);
                    this.update_hover(window.mouse_position(), cx);
                },
            ))
            .size_full()
            .overflow_hidden()
            .flex()
            .flex_col()
            .rounded(px(16.0))
            .border_1()
            .border_color(rgb(palette.border))
            .bg(rgb(palette.background))
            .text_color(rgb(palette.foreground))
            .child(
                div()
                    .h(px(48.0))
                    .flex_none()
                    .flex()
                    .items_center()
                    .px(px(8.0))
                    .border_b_1()
                    .border_color(rgb(if route == Route::Home {
                        palette.home_border
                    } else {
                        palette.border
                    }))
                    .bg(rgb(if route == Route::Home {
                        palette.home_titlebar
                    } else {
                        palette.titlebar
                    }))
                    .child(window_controls())
                    .child(
                        div()
                            .ml(px(12.0))
                            .min_w_0()
                            .flex_1()
                            .h_full()
                            .flex()
                            .items_center()
                            .gap(px(4.0))
                            .text_size(px(12.0))
                            .on_mouse_down(
                                MouseButton::Left,
                                |event: &MouseDownEvent, window, _| {
                                    if event.click_count == 2 {
                                        window.titlebar_double_click();
                                    } else if event.click_count == 1 {
                                        window.start_window_move();
                                    }
                                },
                            )
                            .child(
                                div()
                                    .id("toggle-sidebar-btn")
                                    .role(Role::Button)
                                    .focusable()
                                    .tab_index(0)
                                    .focus_style(move |style| {
                                        control_focus_style(style, palette.accent)
                                    })
                                    .active_style(move |style| style.opacity(0.72))
                                    .aria_label(
                                        if self.sidebar_visibility == SidebarVisibility::Expanded {
                                            "隐藏项目侧栏"
                                        } else {
                                            "展开项目侧栏"
                                        },
                                    )
                                    .w(px(32.0))
                                    .h(px(32.0))
                                    .flex_none()
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .rounded(px(7.0))
                                    .cursor_pointer()
                                    .hover_style(move |style| style.bg(rgb(palette.selected)))
                                    .on_mouse_down(MouseButton::Left, |_, _, cx| {
                                        cx.stop_propagation();
                                    })
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.sidebar_visibility.toggle();
                                        // 网格宽度随之变化，链接区间需要重算。
                                        this.links.clear_hover();
                                        this.links.invalidate();
                                        cx.notify();
                                    }))
                                    .child(Self::home_icon(
                                        include_bytes!("../../../../assets/home/sidebar.svg"),
                                        16.0,
                                        palette.secondary,
                                    )),
                            )
                            .when(route == Route::Home, |bar| {
                                bar.child(
                                    div()
                                        .flex_none()
                                        .flex()
                                        .items_center()
                                        .gap(px(7.0))
                                        .child(
                                            div()
                                                .w(px(20.0))
                                                .h(px(20.0))
                                                .rounded(px(6.0))
                                                .bg(rgb(palette.brand))
                                                .text_color(rgb(palette.on_brand))
                                                .flex()
                                                .items_center()
                                                .justify_center()
                                                .child(Self::home_icon(
                                                    include_bytes!(
                                                        "../../../../assets/home/brand.svg"
                                                    ),
                                                    14.0,
                                                    palette.on_brand,
                                                )),
                                        )
                                        .child(
                                            div()
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_size(px(14.0))
                                                .child("Lure"),
                                        )
                                        .child(
                                            div()
                                                .ml(px(4.0))
                                                .px(px(6.0))
                                                .py(px(3.0))
                                                .rounded(px(4.0))
                                                .border_1()
                                                .border_color(rgb(palette.home_border))
                                                .text_color(rgb(palette.hint))
                                                .text_size(px(10.0))
                                                .child(concat!("v", env!("CARGO_PKG_VERSION"))),
                                        ),
                                )
                                .child(div().flex_1())
                            })
                            .when(route == Route::Terminal, |bar| {
                                bar.child(
                                    div()
                                        .id("terminal-home")
                                        .role(Role::Button)
                                        .focusable()
                                        .tab_index(0)
                                        .focus_style(move |style| {
                                            control_focus_style(style, palette.accent)
                                        })
                                        .active_style(move |style| style.opacity(0.72))
                                        .px(px(10.0))
                                        .py(px(8.0))
                                        .rounded(px(7.0))
                                        .cursor_pointer()
                                        .on_mouse_down(MouseButton::Left, |_, _, cx| {
                                            cx.stop_propagation();
                                        })
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.reset_interaction();
                                            this.route = Route::Home;
                                            cx.notify();
                                        }))
                                        .child("项目"),
                                )
                                .child(div().text_color(rgb(palette.muted)).child("/"))
                                .child(
                                    div()
                                        .min_w_0()
                                        .overflow_hidden()
                                        .text_ellipsis()
                                        .text_color(rgb(palette.foreground))
                                        .child(self.current().name.clone()),
                                )
                            }),
                    )
                    .child(
                        div()
                            .id("titlebar-actions")
                            .flex()
                            .flex_none()
                            .items_center()
                            .gap(px(8.0))
                            .mr(px(8.0))
                            .child(
                                div()
                                    .id("toggle-theme")
                                    .map(|button| {
                                        #[cfg(test)]
                                        let button =
                                            button.debug_selector(|| "toggle-theme".into());
                                        button
                                    })
                                    .role(Role::Button)
                                    .focusable()
                                    .tab_index(0)
                                    .focus_style(move |style| {
                                        control_focus_style(style, palette.accent)
                                    })
                                    .active_style(move |style| style.opacity(0.72))
                                    .aria_label(if self.theme == Theme::Dark {
                                        "切换至浅色主题"
                                    } else {
                                        "切换至深色主题"
                                    })
                                    .w(px(32.0))
                                    .h(px(32.0))
                                    .flex_none()
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .rounded(px(8.0))
                                    .border_1()
                                    .border_color(rgb(palette.home_border))
                                    .bg(rgb(palette.surface))
                                    .cursor_pointer()
                                    .hover_style(move |style| style.bg(rgb(palette.selected)))
                                    .on_mouse_down(MouseButton::Left, |_, _, cx| {
                                        cx.stop_propagation();
                                    })
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.theme = this.theme.toggle();
                                        this.visible_rows = VisibleRowCache::default();
                                        cx.notify();
                                    }))
                                    .child(Self::home_icon(
                                        if self.theme == Theme::Dark {
                                            include_bytes!("../../../../assets/home/sun.svg")
                                        } else {
                                            include_bytes!("../../../../assets/home/moon.svg")
                                        },
                                        16.0,
                                        if self.theme == Theme::Dark {
                                            0x00F1_FA8C
                                        } else {
                                            palette.accent
                                        },
                                    )),
                            )
                            .child(
                                div()
                                    .id("new-project-home")
                                    .role(Role::Button)
                                    .focusable()
                                    .tab_index(0)
                                    .focus_style(move |style| {
                                        control_focus_style(style, palette.accent)
                                    })
                                    .active_style(move |style| style.opacity(0.72))
                                    .aria_label("新建项目")
                                    .px(px(12.0))
                                    .h(px(32.0))
                                    .flex_none()
                                    .flex()
                                    .items_center()
                                    .gap(px(6.0))
                                    .rounded(px(8.0))
                                    .bg(rgb(palette.primary))
                                    .hover_style(move |style| style.bg(rgb(palette.primary_hover)))
                                    .text_color(rgb(palette.on_primary))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_size(px(12.0))
                                    .cursor_pointer()
                                    .on_mouse_down(MouseButton::Left, |_, _, cx| {
                                        cx.stop_propagation();
                                    })
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        Self::choose_project_directory(
                                            this.route == Route::Terminal,
                                            window.window_handle(),
                                            cx,
                                        );
                                    }))
                                    .child(Self::home_icon(
                                        include_bytes!("../../../../assets/home/plus.svg"),
                                        14.0,
                                        palette.on_primary,
                                    ))
                                    .child("新建项目"),
                            ),
                    ),
            )
            .when(route == Route::Home, |app| {
                app.child(
                    div()
                        .flex()
                        .flex_1()
                        .min_h_0()
                        .when(
                            self.sidebar_visibility == SidebarVisibility::Expanded,
                            |body| body.child(self.project_sidebar(cx)),
                        )
                        .child(self.home_page(cx)),
                )
            })
            .when(route == Route::Terminal, |app| {
                app.child(
                    div()
                        .flex()
                        .flex_1()
                        .min_h_0()
                        .when(
                            self.sidebar_visibility == SidebarVisibility::Expanded,
                            |body| body.child(self.project_sidebar(cx)),
                        )
                        .child(
                            div()
                                .id("pi-terminal")
                                .role(Role::Terminal)
                                .aria_label("Pi 终端工作区")
                                .relative()
                                .flex_1()
                                .min_h_0()
                                .overflow_hidden()
                                .p(px(8.0))
                                .bg(rgb(palette.background))
                                .on_mouse_down(
                                    MouseButton::Left,
                                    cx.listener(|this, event: &MouseDownEvent, window, cx| {
                                        this.handle_modifiers_changed(event.modifiers.platform, cx);
                                        this.start_selection(
                                            event.position,
                                            event.modifiers.platform,
                                            window,
                                            cx,
                                        );
                                    }),
                                )
                                // 活动拖选不依赖 hovered；捕获阶段避免子元素截断手势。
                                .on_mouse_move_all({
                                    let listener = cx.listener(
                                        |this,
                                         (event, phase): &(MouseMoveEvent, gpui::DispatchPhase),
                                         _window,
                                         cx| {
                                            if *phase == gpui::DispatchPhase::Capture {
                                                trace_selection(
                                                    "移动",
                                                    (
                                                        event.position,
                                                        event.pressed_button,
                                                        this.selection_active,
                                                    ),
                                                );
                                                // 悬停跟踪同步修饰键（如无拖选时按住 Command）。
                                                this.handle_modifiers_changed(
                                                    event.modifiers.platform,
                                                    cx,
                                                );
                                                this.update_hover(event.position, cx);
                                            }
                                            if *phase == gpui::DispatchPhase::Capture {
                                                this.forward_mouse_drag(event, cx);
                                            }
                                            if *phase == gpui::DispatchPhase::Capture
                                                && this.selection_active
                                            {
                                                if event.dragging() {
                                                    this.update_selection(event.position, cx);
                                                } else {
                                                    // 窗口外释放后返回时，不继续修改旧选区。
                                                    this.selection_active = false;
                                                }
                                            }
                                        },
                                    );
                                    move |event, phase, _hitbox, window, cx| {
                                        listener(&(event.clone(), phase), window, cx);
                                    }
                                })
                                .on_mouse_up_all({
                                    let listener = cx.listener(
                                        |this,
                                         (event, phase): &(MouseUpEvent, gpui::DispatchPhase),
                                         _window,
                                         cx| {
                                            if *phase == gpui::DispatchPhase::Capture
                                                && event.button == MouseButton::Left
                                                && (this.selection_active
                                                    || this.links.click_consumed
                                                    || this.reported_mouse_cell.is_some())
                                            {
                                                this.finish_selection(event.position, cx);
                                                cx.stop_propagation();
                                            }
                                        },
                                    );
                                    move |event, phase, _hitbox, window, cx| {
                                        listener(&(event.clone(), phase), window, cx);
                                    }
                                })
                                .on_mouse_up(
                                    MouseButton::Left,
                                    cx.listener(|this, event: &MouseUpEvent, _window, cx| {
                                        this.finish_selection(event.position, cx);
                                    }),
                                )
                                .on_scroll_wheel(cx.listener(
                                    |this, event: &gpui::ScrollWheelEvent, _, cx| {
                                        this.handle_scroll(event, cx);
                                        cx.stop_propagation();
                                    },
                                ))
                                .child({
                                    let cursor_links = links.clone();
                                    let cursor_geometry = link_geometry;
                                    let cursor_modifier_down = platform_modifier_down;
                                    let hover = hover_link.clone();
                                    let highlight = link_highlight;
                                    canvas(
                                        move |_bounds, window, _cx| {
                                            let marked = if marked_text.is_empty() {
                                                None
                                            } else {
                                                let color = rgb_to_hsla(rgb(palette.foreground));
                                                let text_run = TextRun {
                                                    len: marked_text.len(),
                                                    font: terminal_font(),
                                                    color,
                                                    background_color: None,
                                                    underline: Some(UnderlineStyle {
                                                        thickness: px(1.0),
                                                        color: Some(color),
                                                        wavy: false,
                                                    }),
                                                    strikethrough: None,
                                                    letter_spacing: None,
                                                };
                                                Some(window.text_system().shape_line(
                                                    marked_text.into(),
                                                    px(13.0),
                                                    &[text_run],
                                                ))
                                            };
                                            (terminal_rows, marked)
                                        },
                                        move |bounds, (terminal_rows, marked), window, cx| {
                                            window.handle_input(
                                                &input_focus,
                                                ElementInputHandler::new(bounds, terminal_entity),
                                                cx,
                                            );

                                            // 修饰键悬停在超链接上时显示手型光标。
                                            // 解析器在每次指针事件重新求值，因此按住
                                            // Command 不需要移动鼠标也会刷新。
                                            let cursor_links = cursor_links.clone();
                                            window.set_window_cursor_style_with(move |position| {
                                                if !cursor_modifier_down {
                                                    return None;
                                                }
                                                let x: f32 = position.x.into();
                                                let y: f32 = position.y.into();
                                                let cell = cursor_geometry.cell_at(x, y)?;
                                                cursor_links
                                                    .iter()
                                                    .any(|link| link.contains(cell))
                                                    .then_some(gpui::CursorStyle::PointingHand)
                                            });

                                            let runs = || {
                                                terminal_rows.iter().enumerate().flat_map(
                                                    |(row, runs)| {
                                                        let row =
                                                            u16::try_from(row).unwrap_or(u16::MAX);
                                                        runs.iter().map(move |run| (row, run))
                                                    },
                                                )
                                            };
                                            for (
                                                row,
                                                PaintedRun {
                                                    column,
                                                    columns,
                                                    background,
                                                    ..
                                                },
                                            ) in runs()
                                            {
                                                window.paint_quad(
                                                    PaintQuad::new(Bounds::new(
                                                        point(
                                                            bounds.left()
                                                                + px(
                                                                    CELL_WIDTH * f32::from(*column)
                                                                ),
                                                            bounds.top()
                                                                + px(CELL_HEIGHT * f32::from(row)),
                                                        ),
                                                        size(
                                                            px(CELL_WIDTH * f32::from(*columns)),
                                                            px(CELL_HEIGHT),
                                                        ),
                                                    ))
                                                    .background(rgb(*background)),
                                                );
                                            }

                                            let paint_graphic =
                                                |window: &mut Window, graphic: &TerminalGraphic| {
                                                    let dest = Bounds::new(
                                                        point(
                                                            bounds.left() + px(graphic.x),
                                                            bounds.top() + px(graphic.y),
                                                        ),
                                                        size(px(graphic.width), px(graphic.height)),
                                                    );
                                                    let clip = dest.intersect(&bounds);
                                                    if clip.size.width <= px(0.0)
                                                        || clip.size.height <= px(0.0)
                                                    {
                                                        return;
                                                    }
                                                    let [u0, v0, u1, v1] = graphic.source_rect;
                                                    let crop_width = (u1 - u0).max(f32::EPSILON);
                                                    let crop_height = (v1 - v0).max(f32::EPSILON);
                                                    let full_width = graphic.width / crop_width;
                                                    let full_height = graphic.height / crop_height;
                                                    let image_bounds = Bounds::new(
                                                        point(
                                                            dest.origin.x - px(u0 * full_width),
                                                            dest.origin.y - px(v0 * full_height),
                                                        ),
                                                        size(px(full_width), px(full_height)),
                                                    );
                                                    if let Some(owner) = graphics_owner {
                                                        graphics_manager
                                                            .borrow_mut()
                                                            .submitted(owner, graphic.image_id);
                                                    }
                                                    // 纹理分配失败时仅缺失该图片，不影响终端文字与交互。
                                                    let _ = window.paint_image(
                                                        clip,
                                                        image_bounds,
                                                        Corners::all(px(0.0)),
                                                        0.0,
                                                        graphic.image.clone(),
                                                        0,
                                                        false,
                                                    );
                                                };

                                            // 负 z-index 图片绘制在单元格背景之上、文字之下。
                                            for graphic in &graphics {
                                                if graphic.z_index < 0 {
                                                    paint_graphic(window, graphic);
                                                }
                                            }

                                            for (row, PaintedRun { column, shaped, .. }) in runs() {
                                                if let Some(shaped) = shaped {
                                                    let _ = shaped.paint(
                                                        point(
                                                            bounds.left()
                                                                + px(
                                                                    CELL_WIDTH * f32::from(*column)
                                                                ),
                                                            bounds.top()
                                                                + px(CELL_HEIGHT * f32::from(row)),
                                                        ),
                                                        px(CELL_HEIGHT),
                                                        TextAlign::Left,
                                                        None,
                                                        window,
                                                        cx,
                                                    );
                                                }
                                            }

                                            // 正 z-index 图片覆盖在文字之上。
                                            for graphic in &graphics {
                                                if graphic.z_index >= 0 {
                                                    paint_graphic(window, graphic);
                                                }
                                            }

                                            // 修饰键悬停时给整段链接上底纹；不改变文字颜色与选区。
                                            if let Some(link) = hover.as_ref() {
                                                window.paint_quad(
                                                    PaintQuad::new(Bounds::new(
                                                        point(
                                                            bounds.left()
                                                                + px(CELL_WIDTH
                                                                    * f32::from(link.column)),
                                                            bounds.top()
                                                                + px(CELL_HEIGHT
                                                                    * f32::from(link.row)),
                                                        ),
                                                        size(
                                                            px(CELL_WIDTH
                                                                * f32::from(link.columns)),
                                                            px(CELL_HEIGHT),
                                                        ),
                                                    ))
                                                    .background(rgba(highlight)),
                                                );
                                            }

                                            if let Some(selection) = selection {
                                                trace_selection("绘制", selection);
                                                for row in 0..dimensions.1 {
                                                    if let Some(columns) =
                                                        selection.columns_for_row(row, dimensions.0)
                                                    {
                                                        window.paint_quad(
                                                            PaintQuad::new(Bounds::new(
                                                                point(
                                                                    bounds.left()
                                                                        + px(CELL_WIDTH
                                                                            * f32::from(
                                                                                columns.start,
                                                                            )),
                                                                    bounds.top()
                                                                        + px(CELL_HEIGHT
                                                                            * f32::from(row)),
                                                                ),
                                                                size(
                                                                    px(CELL_WIDTH
                                                                        * f32::from(
                                                                            columns.end
                                                                                - columns.start,
                                                                        )),
                                                                    px(CELL_HEIGHT),
                                                                ),
                                                            ))
                                                            .background(rgba(0x83a5_9880)),
                                                        );
                                                    }
                                                }
                                            }

                                            if cursor_visible && marked.is_none() {
                                                window.paint_quad(
                                                    PaintQuad::new(Bounds::new(
                                                        point(
                                                            bounds.left()
                                                                + px(CELL_WIDTH
                                                                    * f32::from(cursor.1)),
                                                            bounds.top()
                                                                + px(CELL_HEIGHT
                                                                    * f32::from(cursor.0)),
                                                        ),
                                                        size(px(CELL_WIDTH), px(CELL_HEIGHT)),
                                                    ))
                                                    .background(rgba(0x4585_8840))
                                                    .border_widths(px(1.0))
                                                    .border_color(rgb(palette.accent)),
                                                );
                                            }

                                            if let Some(marked) = marked {
                                                // 覆盖 Pi 绘制的反色光标及底层文字，避免预编辑首字母被吞没。
                                                window.paint_quad(
                                                    PaintQuad::new(Bounds::new(
                                                        point(
                                                            bounds.left()
                                                                + px(CELL_WIDTH
                                                                    * f32::from(cursor.1)),
                                                            bounds.top()
                                                                + px(CELL_HEIGHT
                                                                    * f32::from(cursor.0)),
                                                        ),
                                                        size(
                                                            marked.width.max(px(CELL_WIDTH)),
                                                            px(CELL_HEIGHT),
                                                        ),
                                                    ))
                                                    .background(rgb(palette.background)),
                                                );
                                                let _ = marked.paint(
                                                    point(
                                                        bounds.left()
                                                            + px(CELL_WIDTH * f32::from(cursor.1)),
                                                        bounds.top()
                                                            + px(CELL_HEIGHT * f32::from(cursor.0)),
                                                    ),
                                                    px(CELL_HEIGHT),
                                                    TextAlign::Left,
                                                    None,
                                                    window,
                                                    cx,
                                                );
                                            }
                                        },
                                    )
                                    .size_full()
                                })
                                .when(scrollback > 0, |workspace| {
                                    workspace.child(
                                        div()
                                            .id("back-to-bottom")
                                            .role(Role::Button)
                                            .focusable()
                                            .tab_index(0)
                                            .focus_style(move |style| {
                                                control_focus_style(style, palette.accent)
                                            })
                                            .active_style(move |style| style.opacity(0.72))
                                            .aria_label("Back to bottom")
                                            .absolute()
                                            .top(px(12.0))
                                            .right(px(44.0))
                                            .px(px(12.0))
                                            .py(px(8.0))
                                            .rounded(px(8.0))
                                            .bg(rgb(palette.titlebar))
                                            .text_color(rgb(palette.foreground))
                                            .cursor_pointer()
                                            .on_mouse_down(MouseButton::Left, |_, _, cx| {
                                                cx.stop_propagation();
                                            })
                                            .on_mouse_up(MouseButton::Left, |_, _, cx| {
                                                cx.stop_propagation();
                                            })
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.current_mut()
                                                    .terminal_mut()
                                                    .scroll_to_bottom();
                                                this.links.invalidate();
                                                cx.notify();
                                            }))
                                            .child("↓ Back to bottom"),
                                    )
                                })
                                .when(self.current().phase() != Phase::Running, |workspace| {
                                    workspace.child(self.status_panel(cx))
                                })
                                .when_some(self.links.error.clone(), |workspace, message| {
                                    workspace.child(self.link_error_toast(message, cx))
                                })
                                .child(
                                    div()
                                        .id("close-terminal")
                                        .map(|button| {
                                            #[cfg(test)]
                                            let button =
                                                button.debug_selector(|| "close-terminal".into());
                                            button
                                        })
                                        .role(Role::Button)
                                        .focusable()
                                        .tab_index(0)
                                        .focus_style(move |style| {
                                            control_focus_style(style, palette.accent)
                                        })
                                        .active_style(move |style| style.opacity(0.72))
                                        .aria_label("停止 Pi 并返回首页")
                                        .tooltip(move |_, cx| {
                                            cx.new(|_| CloseTerminalTip(palette)).into()
                                        })
                                        .absolute()
                                        .top(px(8.0))
                                        .right(px(8.0))
                                        .w(px(28.0))
                                        .h(px(28.0))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .rounded(px(7.0))
                                        .border_1()
                                        .border_color(rgb(palette.home_border))
                                        .bg(rgb(palette.surface))
                                        .cursor_pointer()
                                        .hover_style(move |style| style.bg(rgb(palette.selected)))
                                        .on_mouse_down(MouseButton::Left, |_, _, cx| {
                                            cx.stop_propagation();
                                        })
                                        .on_mouse_up(MouseButton::Left, |_, _, cx| {
                                            cx.stop_propagation();
                                        })
                                        .on_scroll_wheel(|_, _, cx| cx.stop_propagation())
                                        .on_click(cx.listener(|this, _, window, cx| {
                                            cx.stop_propagation();
                                            this.close_terminal(window, cx);
                                        }))
                                        .child(Self::home_icon(
                                            include_bytes!("../../../../assets/home/close.svg"),
                                            14.0,
                                            palette.secondary,
                                        )),
                                ),
                        ),
                )
            })
            .when(self.project_picker.is_some(), |app| {
                app.child(self.project_picker_panel(cx))
            })
            .when(self.project_draft.is_some(), |app| {
                app.child(self.project_draft_panel(name_input_focused, cx))
            })
    }
}

// macOS 的交通灯由 AppKit 管理，系统窗口菜单与平铺工具才能识别它们。
#[cfg(target_os = "macos")]
fn window_controls() -> impl IntoElement {
    div().w(px(72.0)).flex_none()
}

#[cfg(not(target_os = "macos"))]
fn window_controls() -> impl IntoElement {
    div()
        .flex()
        .child(window_dot(
            "close-window",
            "关闭窗口",
            0xFF_5F_57,
            |_, window, _| {
                window.remove_window();
            },
        ))
        .child(window_dot(
            "minimize-window",
            "最小化窗口",
            0xFE_BC_2E,
            |_, window, _| {
                window.minimize_window();
            },
        ))
        .child(window_dot(
            "zoom-window",
            "最大化或还原窗口",
            0x28_C8_40,
            |_, window, _| {
                window.zoom_window();
            },
        ))
}

#[cfg(not(target_os = "macos"))]
fn window_dot(
    id: &'static str,
    label: &'static str,
    color: u32,
    handler: impl Fn(&gpui::ClickEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .role(Role::Button)
        .focusable()
        .tab_index(0)
        .focus_style(move |style| control_focus_style(style, palette.accent))
        .active_style(move |style| style.opacity(0.72))
        .aria_label(label)
        .w(px(24.0))
        .h(px(36.0))
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .on_click(handler)
        .child(
            div()
                .w(px(14.0))
                .h(px(14.0))
                .rounded_full()
                .bg(rgb(color))
                .border_1()
                .border_color(gpui::rgba(0x0000_0033)),
        )
}

fn canonical_directory(path: &Path) -> Result<PathBuf, String> {
    ProjectDirectory::new(path)
        .map(|directory| directory.path().to_path_buf())
        .map_err(|error| error.to_string())
}

fn open_main_window(cx: &mut App) {
    let bounds = window_geometry::startup(cx);
    cx.open_window(
        WindowOptions::new()
            .window_bounds(Some(WindowBounds::Windowed(bounds)))
            .window_min_size(Some(size(px(720.0), px(480.0))))
            .titlebar(Some(
                TitlebarOptions::default()
                    .title(SharedString::from("Lure"))
                    .appears_transparent(true)
                    .traffic_light_position(point(px(12.0), px(14.0))),
            ))
            .app_id("com.lure.desktop".to_string())
            .app_owns_titlebar_drag(true),
        |window, cx| cx.new(|cx| LureApp::new(window, cx)),
    )
    .expect("无法创建 Lure 窗口");
    cx.activate(true);
}

pub fn run() {
    let application = gpui_platform::application();
    application.on_reopen(|cx| {
        open_main_window(cx);
    });
    application.run(|cx: &mut App| {
        cx.set_app_identity("com.lure.desktop", "Lure");
        cx.bind_keys(project_picker::key_bindings());
        open_main_window(cx);
    });
}

#[cfg(test)]
mod sidebar_tests {
    use super::*;

    #[gpui::test]
    fn directory_selection_restores_focus_to_project_name(cx: &mut gpui::TestAppContext) {
        let project_root = tempfile::tempdir().unwrap();
        let project_path = project_root.path().join("selected-project");
        std::fs::create_dir(&project_path).unwrap();
        let expected_path = project_path.canonicalize().unwrap();

        let (app, cx) = cx.add_window_view(LureApp::new);
        let window = cx.update(|window, _| window.window_handle());
        cx.update_entity(&app, |_app, cx| {
            LureApp::choose_project_directory(false, window, cx);
        });
        assert!(cx.did_prompt_for_paths());

        cx.update(gpui::Window::blur);
        cx.simulate_path_prompt_response(move |options| {
            assert!(options.directories);
            assert!(!options.files);
            Some(vec![expected_path])
        });
        cx.run_until_parked();

        cx.read_entity(&app, |app, _| {
            assert!(app.project_draft.is_some(), "目录选择后应打开名称确认表单");
        });
        let name_input_focused = cx.update(|window, cx| app.read(cx).focus.is_focused(window));
        assert!(
            name_input_focused,
            "原生目录选择器关闭后应显式把焦点恢复到项目名称输入"
        );
        cx.update(|window, cx| window.draw(cx).clear(cx));
        assert!(
            cx.debug_bounds("project-name-caret").is_some(),
            "名称输入获得焦点后应绘制可见文本光标"
        );
    }

    #[gpui::test]
    fn focused_project_name_caret_blinks_and_stops_without_focus_or_draft(
        cx: &mut gpui::TestAppContext,
    ) {
        let project_root = tempfile::tempdir().unwrap();
        let project_path = project_root.path().join("selected-project");
        std::fs::create_dir(&project_path).unwrap();

        let (app, cx) = cx.add_window_view(LureApp::new);
        cx.update_entity(&app, |app, cx| {
            app.project_draft = Some(ProjectDraft {
                path: project_path,
                name: "selected-project".to_string(),
                marked_text: String::new(),
                open_after_create: false,
            });
            cx.notify();
        });
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));
        assert!(
            cx.debug_bounds("project-name-caret").is_some(),
            "聚焦后的 caret 应从可见相位开始"
        );

        cx.executor().advance_clock(Duration::from_millis(600));
        cx.refresh().unwrap();
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));
        assert!(
            cx.debug_bounds("project-name-caret").is_none(),
            "半个闪烁周期后 caret 应进入隐藏相位"
        );

        cx.executor().advance_clock(Duration::from_millis(500));
        cx.refresh().unwrap();
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));
        assert!(
            cx.debug_bounds("project-name-caret").is_some(),
            "下一个周期 caret 应重新可见"
        );

        cx.update(gpui::Window::blur);
        cx.update(|window, cx| window.draw(cx).clear(cx));
        assert!(
            cx.debug_bounds("project-name-caret").is_none(),
            "名称输入失焦后不应继续显示 caret"
        );

        cx.update(|window, cx| {
            let focus = app.read(cx).focus.clone();
            window.focus(&focus, cx);
        });
        cx.update_entity(&app, |app, cx| {
            app.project_draft = None;
            cx.notify();
        });
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));
        assert!(
            cx.debug_bounds("project-name-caret").is_none(),
            "名称表单关闭后不应继续显示 caret"
        );

        cx.update(|_, cx| cx.set_reduce_motion(true));
        cx.update_entity(&app, |app, cx| {
            app.project_draft = Some(ProjectDraft {
                path: project_root.path().join("reduced-motion-project"),
                name: "reduced-motion-project".to_string(),
                marked_text: String::new(),
                open_after_create: false,
            });
            cx.notify();
        });
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));
        assert!(cx.debug_bounds("project-name-caret").is_some());
        cx.executor().advance_clock(Duration::from_millis(600));
        cx.refresh().unwrap();
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));
        assert!(
            cx.debug_bounds("project-name-caret").is_some(),
            "reduce motion 启用时重复动画应保持起始可见状态"
        );
    }

    #[gpui::test]
    fn confirm_click_triggers_project_creation_from_terminal_modal(cx: &mut gpui::TestAppContext) {
        let project_root = tempfile::tempdir().unwrap();
        let project_path = project_root.path().join("selected-project");
        std::fs::create_dir(&project_path).unwrap();
        let project_path = project_path.canonicalize().unwrap();
        let projects_path = project_root.path().join("projects.yaml");

        let (app, cx) = cx.add_window_view(LureApp::new);
        cx.update_entity(&app, |app, cx| {
            let id = app.controller.open_or_get(
                ProjectEntry {
                    name: "existing".into(),
                    directory: ProjectDirectory::new(project_root.path()).unwrap(),
                },
                (80, 24),
            );
            app.current_id = Some(id);
            app.route = Route::Terminal;
            app.projects = ProjectList::default();
            app.projects_path = projects_path.clone();
            app.projects_error = None;
            app.project_draft = Some(ProjectDraft {
                path: project_path.clone(),
                name: "selected-project".to_string(),
                marked_text: String::new(),
                open_after_create: true,
            });
            cx.notify();
        });
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));

        let confirm_bounds = cx
            .debug_bounds("create-project-confirm")
            .expect("确认按钮应参与实际组件布局");
        cx.simulate_click(confirm_bounds.center(), gpui::Modifiers::none());

        cx.read_entity(&app, |app, _| {
            assert_eq!(
                app.projects.entries().len(),
                1,
                "点击确认应从终端页弹框实际触发项目创建"
            );
            assert_eq!(app.projects.entries()[0].path(), project_path);
            assert!(app.project_draft.is_none(), "创建成功后才应关闭名称表单");
            assert!(app.route == Route::Terminal);
            assert!(app.current_id.is_some(), "终端页创建后应打开新项目会话");
            assert_eq!(app.current().directory, project_path);
        });
        assert!(projects_path.is_file(), "确认点击应持久化 projects.yaml");
    }

    #[gpui::test]
    fn confirm_click_from_home_saves_project_without_opening_session(
        cx: &mut gpui::TestAppContext,
    ) {
        let project_root = tempfile::tempdir().unwrap();
        let project_path = project_root.path().join("selected-project");
        std::fs::create_dir(&project_path).unwrap();
        let project_path = project_path.canonicalize().unwrap();
        let projects_path = project_root.path().join("projects.yaml");

        let (app, cx) = cx.add_window_view(LureApp::new);
        cx.update_entity(&app, |app, cx| {
            app.route = Route::Home;
            app.projects = ProjectList::default();
            app.projects_path = projects_path.clone();
            app.projects_error = None;
            app.project_draft = Some(ProjectDraft {
                path: project_path.clone(),
                name: "selected-project".to_string(),
                marked_text: String::new(),
                open_after_create: false,
            });
            cx.notify();
        });
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));

        let confirm_bounds = cx
            .debug_bounds("create-project-confirm")
            .expect("首页确认按钮应参与实际组件布局");
        cx.simulate_click(confirm_bounds.center(), gpui::Modifiers::none());

        cx.read_entity(&app, |app, _| {
            assert_eq!(app.projects.entries().len(), 1);
            assert_eq!(app.projects.entries()[0].path(), project_path);
            assert!(app.project_draft.is_none());
            assert!(app.route == Route::Home, "首页创建后应留在首页");
            assert!(app.current_id.is_none(), "首页创建不应启动项目会话");
        });
        assert!(projects_path.is_file());
    }

    #[test]
    fn terminal_viewport_tracks_sidebar_visibility() {
        for (width, sidebar, expected) in [
            (800.0, SidebarVisibility::Expanded, 580.0),
            (800.0, SidebarVisibility::Collapsed, 800.0),
            (100.0, SidebarVisibility::Expanded, 0.0),
        ] {
            assert!((terminal_viewport_width(width, sidebar) - expected).abs() < f32::EPSILON);
        }
    }

    #[test]
    fn sidebar_toggle_round_trip() {
        let mut sidebar = SidebarVisibility::Expanded;
        sidebar.toggle();
        assert_eq!(sidebar, SidebarVisibility::Collapsed);
        sidebar.toggle();
        assert_eq!(sidebar, SidebarVisibility::Expanded);
    }
    fn open_test_project(
        app: &mut LureApp,
        path: &Path,
        window: &mut Window,
        cx: &mut Context<LureApp>,
    ) -> SessionId {
        app.open_project(
            ProjectEntry {
                name: "test".into(),
                directory: ProjectDirectory::new(path).unwrap(),
            },
            window,
            cx,
        );
        app.current_id.unwrap()
    }

    #[gpui::test]
    fn close_overlay_closes_only_active_session_and_home_theme_preserves_background(
        cx: &mut gpui::TestAppContext,
    ) {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let (app, cx) = cx.add_window_view(LureApp::new);
        let (a, b) = cx.update(|window, cx| {
            app.update(cx, |app, cx| {
                let a = open_test_project(app, first.path(), window, cx);
                let b = open_test_project(app, second.path(), window, cx);
                (a, b)
            })
        });
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));
        let close = cx
            .debug_bounds("close-terminal")
            .expect("close overlay in terminal workspace");
        assert_eq!(close.size, size(px(28.0), px(28.0)));
        cx.simulate_click(close.center(), gpui::Modifiers::none());
        cx.read_entity(&app, |app, _| {
            assert!(app.controller.get(a).is_some());
            assert!(app.controller.get(b).is_none());
            assert!(app.route == Route::Home);
            assert!(app.current_id.is_none());
        });
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));
        assert!(cx.debug_bounds("close-terminal").is_none());
        let theme = cx.debug_bounds("toggle-theme").unwrap();
        cx.simulate_click(theme.center(), gpui::Modifiers::none());
        cx.read_entity(&app, |app, _| {
            assert_eq!(app.theme, Theme::Dark);
            assert!(app.controller.get(a).is_some());
        });
    }

    #[gpui::test]
    fn switching_cancels_composition_and_picker_blocks_committed_and_marked_input(
        cx: &mut gpui::TestAppContext,
    ) {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let (app, cx) = cx.add_window_view(LureApp::new);
        cx.update(|window, cx| {
            app.update(cx, |app, cx| {
                let first_id = open_test_project(app, first.path(), window, cx);
                app.marked_text = "unconfirmed".into();
                app.selection_active = true;
                open_test_project(app, second.path(), window, cx);
                assert!(app.marked_text.is_empty());
                assert!(!app.selection_active);
                app.activate_session(first_id, window, cx);
                app.project_picker = Some(ProjectPicker::new(2, Some(0)));
                app.replace_and_mark_text_in_range(None, "draft", None, window, cx);
                app.replace_text_in_range(None, "commit", window, cx);
                assert!(app.marked_text.is_empty());
                assert_eq!(app.current().terminal.lines()[0].text().trim(), "");
            });
        });
    }

    #[gpui::test]
    fn background_graphics_deletion_is_drained_on_home_and_close_all_clears_budget(
        cx: &mut gpui::TestAppContext,
    ) {
        let directory = tempfile::tempdir().unwrap();
        let (app, cx) = cx.add_window_view(LureApp::new);
        let (id, generation, image) = cx.update(|window, cx| {
            app.update(cx, |app, cx| {
                let id = open_test_project(app, directory.path(), window, cx);
                let generation = app.current().generation();
                app.handle_message(
                    AppMessage::Started {
                        session: id,
                        generation,
                    },
                    cx,
                );
                app.handle_message(
                    AppMessage::Output {
                        session: id,
                        generation,
                        data: b"\x1b_Ga=T,f=32,s=1,v=1,i=1,c=1,r=1;/wAA/w==\x1b\\".to_vec(),
                    },
                    cx,
                );
                assert_eq!(app.graphics.borrow().logical_bytes(), 4);
                let image = app.graphics.borrow().visible(
                    GraphicsOwner {
                        session: id,
                        generation,
                    },
                    app.current().terminal.graphics(),
                )[0]
                .image
                .clone();
                (id, generation, image)
            })
        });
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));
        cx.update(|window, _| {
            assert!(
                window.has_image_atlas_entry(&image),
                "visible image must be uploaded"
            );
        });
        cx.update_entity(&app, |app, cx| {
            app.route = Route::Home;
            app.handle_message(
                AppMessage::Output {
                    session: id,
                    generation,
                    data: b"\x1b_Ga=d,d=I,i=1\x1b\\".to_vec(),
                },
                cx,
            );
            assert_eq!(app.graphics.borrow().logical_bytes(), 0);
            assert_eq!(app.graphics.borrow().pending_release_bytes(), 4);
        });
        cx.update(|window, cx| window.draw(cx).clear(cx));
        cx.read_entity(&app, |app, _| {
            assert_eq!(app.graphics.borrow().pending_release_bytes(), 0);
        });
        cx.update(|window, _| {
            assert!(
                !window.has_image_atlas_entry(&image),
                "background delete must release atlas"
            );
        });
        cx.update(|window, cx| app.update(cx, |app, _| app.close_all(window)));
        cx.read_entity(&app, |app, _| {
            assert!(app.controller.get(id).is_none());
            assert_eq!(app.graphics.borrow().logical_bytes(), 0);
        });
    }

    #[gpui::test]
    fn save_failure_closes_existing_draft_without_committing_or_launching(
        cx: &mut gpui::TestAppContext,
    ) {
        let directory = tempfile::tempdir().unwrap();
        let (app, cx) = cx.add_window_view(LureApp::new);
        cx.update(|window, cx| {
            app.update(cx, |app, cx| {
                app.projects = ProjectList::default();
                app.projects_path = directory.path().join("missing/projects.yaml");
                app.project_draft = Some(ProjectDraft {
                    path: directory.path().to_path_buf(),
                    name: "test".into(),
                    marked_text: String::new(),
                    open_after_create: true,
                });
                app.save_project_draft(window, cx);
                assert!(app.projects.entries().is_empty());
                assert!(app.current_id.is_none());
                assert!(app.project_draft.is_none());
                assert!(app.projects_error.is_some());
            });
        });
    }
}

#[cfg(test)]
#[path = "app/interaction_tests.rs"]
mod interaction_tests;

struct CloseTerminalTip(Palette);
impl Render for CloseTerminalTip {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .px(px(10.0))
            .py(px(6.0))
            .rounded(px(6.0))
            .bg(rgb(self.0.titlebar))
            .text_color(rgb(self.0.foreground))
            .text_size(px(12.0))
            .child("停止 Pi 并返回首页")
    }
}

/// 焦点环不占布局空间，避免键盘导航引发按钮和终端尺寸抖动。
fn control_focus_style(style: gpui::StyleRefinement, accent: u32) -> gpui::StyleRefinement {
    style.shadow(vec![gpui::BoxShadow {
        color: rgb(accent).into(),
        offset: point(px(0.0), px(0.0)),
        blur_radius: px(0.0),
        spread_radius: px(2.0),
        inset: false,
    }])
}
