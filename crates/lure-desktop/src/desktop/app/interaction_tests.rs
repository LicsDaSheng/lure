use super::*;
use lure_desktop::application::sessions::runtime_port::{SessionRunControl, SessionRuntimePort};
use lure_desktop::terminal_session::ProcessGeneration;
use lure_pi_runtime::TerminalSize;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;

struct TestProcess {
    writes: mpsc::Sender<Vec<u8>>,
    stopped: mpsc::Sender<()>,
    binding: Option<(
        SessionId,
        ProcessGeneration,
        async_channel::Sender<AppMessage>,
    )>,
}
impl SessionRunControl for TestProcess {
    fn write_all(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.writes.send(bytes.to_vec()).map_err(|e| e.to_string())
    }
    fn resize(&mut self, _: TerminalSize) -> Result<(), String> {
        Ok(())
    }
    fn request_stop(&mut self) {
        if let Some((session, generation, messages)) = self.binding.take() {
            let _ = self.stopped.send(());
            let _ = messages.try_send(AppMessage::Cleaned {
                session,
                generation,
                result: Ok(()),
            });
        }
    }
}
impl Drop for TestProcess {
    fn drop(&mut self) {
        self.request_stop();
    }
}
struct ProcessControl {
    writes: mpsc::Receiver<Vec<u8>>,
    stopped: mpsc::Receiver<()>,
}
fn process() -> (TestProcess, ProcessControl) {
    let (write, writes) = mpsc::channel();
    let (stop, stopped) = mpsc::channel();
    (
        TestProcess {
            writes: write,
            stopped: stop,
            binding: None,
        },
        ProcessControl { writes, stopped },
    )
}
#[derive(Default)]
pub(super) struct TestRuntime {
    resources: std::collections::VecDeque<TestProcess>,
    launches: Arc<AtomicUsize>,
}
impl SessionRuntimePort for TestRuntime {
    fn start(
        &mut self,
        session: SessionId,
        generation: ProcessGeneration,
        _: PathBuf,
        _: TerminalSize,
        messages: async_channel::Sender<AppMessage>,
    ) -> Result<Box<dyn SessionRunControl>, String> {
        let Some(mut run) = self.resources.pop_front() else {
            let (mut run, _) = process();
            run.binding = Some((session, generation, messages.clone()));
            let _ = messages.try_send(AppMessage::StartFailed {
                session,
                generation,
                message: "test launch disabled".into(),
            });
            return Ok(Box::new(run));
        };
        self.launches.fetch_add(1, Ordering::SeqCst);
        run.binding = Some((session, generation, messages.clone()));
        messages
            .try_send(AppMessage::Started {
                session,
                generation,
            })
            .unwrap();
        Ok(Box::new(run))
    }
}
fn receive(messages: &async_channel::Receiver<AppMessage>) -> AppMessage {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap()
        .block_on(async {
            tokio::time::timeout(Duration::from_secs(3), messages.recv())
                .await
                .unwrap()
                .unwrap()
        })
}
fn install_processes(
    app: &gpui::Entity<LureApp>,
    cx: &mut gpui::VisualTestContext,
    count: usize,
) -> (
    Vec<ProcessControl>,
    async_channel::Receiver<AppMessage>,
    Arc<AtomicUsize>,
) {
    let (resources, controls): (Vec<_>, Vec<_>) = (0..count).map(|_| process()).unzip();
    let (sender, receiver) = async_channel::unbounded();
    let launches = Arc::new(AtomicUsize::new(0));
    let calls = launches.clone();
    cx.update_entity(app, |app, _| {
        app.controller = SessionController::with_runtime(
            sender,
            app.graphics.clone(),
            Box::new(TestRuntime {
                resources: resources.into(),
                launches: calls,
            }),
        );
    });
    (controls, receiver, launches)
}
fn open(
    app: &gpui::Entity<LureApp>,
    cx: &mut gpui::VisualTestContext,
    directory: &Path,
    messages: &async_channel::Receiver<AppMessage>,
) -> SessionId {
    let id = cx.update(|window, cx| {
        app.update(cx, |app, cx| {
            app.open_project(
                ProjectEntry {
                    name: "test".into(),
                    directory: ProjectDirectory::new(directory).unwrap(),
                },
                window,
                cx,
            );
            app.current_id.unwrap()
        })
    });
    let started = receive(messages);
    assert!(matches!(started, AppMessage::Started { .. }));
    cx.update_entity(app, |app, cx| app.handle_message(started, cx));
    draw(cx);
    id
}
fn draw(cx: &mut gpui::VisualTestContext) {
    cx.run_until_parked();
    cx.update(|window, cx| window.draw(cx).clear(cx));
}
fn output(app: &gpui::Entity<LureApp>, cx: &mut gpui::VisualTestContext, data: &[u8]) {
    cx.update_entity(app, |app, cx| {
        app.handle_message(
            AppMessage::Output {
                session: app.current_id.unwrap(),
                generation: app.current().generation(),
                data: data.to_vec(),
            },
            cx,
        );
    });
    draw(cx);
}
fn write_barrier(
    app: &gpui::Entity<LureApp>,
    cx: &mut gpui::VisualTestContext,
    control: &ProcessControl,
) -> Vec<Vec<u8>> {
    cx.update_entity(app, |app, _| {
        app.controller
            .send_input(app.current_id.unwrap(), b"test-barrier");
    });
    let mut writes = Vec::new();
    loop {
        let bytes = control.writes.recv_timeout(Duration::from_secs(3)).unwrap();
        if bytes == b"test-barrier" {
            return writes;
        }
        writes.push(bytes);
    }
}
fn image(app: &gpui::Entity<LureApp>, cx: &mut gpui::VisualTestContext) -> Arc<gpui::RenderImage> {
    output(
        app,
        cx,
        b"\x1b_Ga=T,f=32,s=1,v=1,i=1,c=1,r=1;/wAA/w==\x1b\\",
    );
    cx.read_entity(app, |app, _| {
        app.graphics.borrow().visible(
            GraphicsOwner {
                session: app.current_id.unwrap(),
                generation: app.current().generation(),
            },
            app.current().terminal.graphics(),
        )[0]
        .image
        .clone()
    })
}

#[gpui::test]
fn window_close_callback_reclaims_all_sessions_and_reopen_body_creates_home(
    cx: &mut gpui::TestAppContext,
) {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let window = cx.add_window(LureApp::new);
    let app = window.root(cx).unwrap();
    let mut visual = gpui::VisualTestContext::from_window(window.into(), cx);
    let (controls, messages, launches) = install_processes(&app, &mut visual, 2);
    let a = open(&app, &mut visual, first.path(), &messages);
    let a_image = image(&app, &mut visual);
    let b = open(&app, &mut visual, second.path(), &messages);
    let b_image = image(&app, &mut visual);
    visual.update(|window, _| {
        assert!(window.has_image_atlas_entry(&a_image));
        assert!(window.has_image_atlas_entry(&b_image));
    });
    assert!(
        visual.simulate_close(),
        "invoke the registered platform close callback"
    );
    visual.read_entity(&app, |app, _| {
        assert!(app.controller.get(a).is_none() && app.controller.get(b).is_none());
        assert_eq!(app.graphics.borrow().logical_bytes(), 0);
        assert_eq!(app.graphics.borrow().pending_release_bytes(), 0);
    });
    visual.update(|window, _| {
        assert!(!window.has_image_atlas_entry(&a_image));
        assert!(!window.has_image_atlas_entry(&b_image));
    });
    for control in &controls {
        control
            .stopped
            .recv_timeout(Duration::from_secs(3))
            .unwrap();
    }
    drop(controls);
    for _ in 0..2 {
        assert!(matches!(
            receive(&messages),
            AppMessage::Cleaned { result: Ok(()), .. }
        ));
    }
    visual.update(|window, _| window.remove_window());
    assert!(cx.windows().is_empty());
    cx.update(open_main_window); // the registered Dock reopen callback body, not a native Dock event
    assert_eq!(cx.windows().len(), 1);
    let reopened = cx.windows()[0];
    cx.update_window(reopened, |view, _, cx| {
        let view = view.downcast::<LureApp>().unwrap();
        assert!(view.read(cx).route == Route::Home);
        assert!(view.read(cx).current_id.is_none());
    })
    .unwrap();
    assert_eq!(launches.load(Ordering::SeqCst), 2);
}

#[gpui::test]
fn two_windows_global_eviction_notifies_the_owning_atlas(cx: &mut gpui::TestAppContext) {
    cx.update(|cx| {
        cx.set_global(SharedGraphics(std::rc::Rc::new(std::cell::RefCell::new(
            GraphicsResourceManager::with_limits(4, 4),
        ))));
    });
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let a_window = cx.add_window(LureApp::new);
    let b_window = cx.add_window(LureApp::new);
    let a = a_window.root(cx).unwrap();
    let b = b_window.root(cx).unwrap();
    let mut a_cx = gpui::VisualTestContext::from_window(a_window.into(), cx);
    let mut b_cx = gpui::VisualTestContext::from_window(b_window.into(), cx);
    let (a_control, a_messages, _) = install_processes(&a, &mut a_cx, 1);
    let (b_control, b_messages, _) = install_processes(&b, &mut b_cx, 1);
    open(&a, &mut a_cx, first.path(), &a_messages);
    let first_image = image(&a, &mut a_cx);
    a_cx.update(|window, _| assert!(window.has_image_atlas_entry(&first_image)));
    open(&b, &mut b_cx, second.path(), &b_messages);
    let second_image = image(&b, &mut b_cx);
    // Only B receives new output. A must release through the Global notification, without drawing A.
    a_cx.update(|window, _| assert!(!window.has_image_atlas_entry(&first_image)));
    b_cx.update(|window, _| assert!(window.has_image_atlas_entry(&second_image)));
    assert!(a_cx.simulate_close());
    b_cx.update(|window, _| assert!(window.has_image_atlas_entry(&second_image)));
    assert!(b_cx.simulate_close());
    b_cx.update(|window, _| assert!(!window.has_image_atlas_entry(&second_image)));
    cx.read(|cx| {
        let graphics = cx.global::<SharedGraphics>().0.borrow();
        assert_eq!(graphics.logical_bytes(), 0);
        assert_eq!(graphics.pending_release_bytes(), 0);
    });
    drop((a_control, b_control));
    assert!(matches!(
        receive(&a_messages),
        AppMessage::Cleaned { result: Ok(()), .. }
    ));
    assert!(matches!(
        receive(&b_messages),
        AppMessage::Cleaned { result: Ok(()), .. }
    ));
}

#[gpui::test]
fn ime_preedit_paints_overlay_without_input_and_commit_is_sent_once(cx: &mut gpui::TestAppContext) {
    let directory = tempfile::tempdir().unwrap();
    let (app, cx) = cx.add_window_view(LureApp::new);
    let (controls, messages, _) = install_processes(&app, cx, 1);
    open(&app, cx, directory.path(), &messages);
    output(&app, cx, b"\x1b[7mBASE\x1b[0m\x1b[H");
    let cursor_color: gpui::Background = rgba(0x4585_8840).into();
    cx.update(|window, _| {
        assert!(
            window
                .painted_quads()
                .iter()
                .any(|quad| quad.background == cursor_color)
        );
    });
    cx.update(|window, cx| {
        app.update(cx, |app, cx| {
            app.replace_and_mark_text_in_range(None, "nihao", None, window, cx);
        });
    });
    draw(cx);
    cx.update(|window, _| {
        assert!(
            !window
                .painted_quads()
                .iter()
                .any(|quad| quad.background == cursor_color),
            "preedit suppresses the terminal cursor"
        );
        // TestTextSystem returns empty raster glyphs; assert the actual painted composition
        // overlay spans the full shaped text, not physical glyph pixels.
        let shaped_width = window
            .text_system()
            .shape_line(
                "nihao".into(),
                px(13.0),
                &[TextRun {
                    len: 5,
                    font: terminal_font(),
                    ..Default::default()
                }],
            )
            .width;
        let background: gpui::Background = rgb(Theme::default().palette().background).into();
        assert!(
            window
                .painted_quads()
                .iter()
                .any(|quad| quad.background == background
                    && quad.bounds.size.width == shaped_width.scale(window.scale_factor())
                    && quad.bounds.size.height == px(CELL_HEIGHT).scale(window.scale_factor())),
            "opaque preedit background must cover underlying inverse text"
        );
    });
    assert!(write_barrier(&app, cx, &controls[0]).is_empty());
    cx.simulate_input("你"); // goes through the focused key handler and registered GPUI InputHandler
    assert_eq!(
        write_barrier(&app, cx, &controls[0]),
        vec!["你".as_bytes().to_vec()]
    );
    cx.read_entity(&app, |app, _| assert!(app.marked_text.is_empty()));
    draw(cx);
    cx.update(|window, _| {
        assert!(
            window
                .painted_quads()
                .iter()
                .any(|quad| quad.background == cursor_color)
        );
    });
    assert!(cx.simulate_close());
    drop(controls);
    assert!(matches!(
        receive(&messages),
        AppMessage::Cleaned { result: Ok(()), .. }
    ));
}

#[gpui::test]
fn link_release_outside_hitbox_is_consumed_then_mouse_drag_reports_resume(
    cx: &mut gpui::TestAppContext,
) {
    let directory = tempfile::tempdir().unwrap();
    let (app, cx) = cx.add_window_view(LureApp::new);
    let (controls, messages, _) = install_processes(&app, cx, 1);
    open(&app, cx, directory.path(), &messages);
    output(
        &app,
        cx,
        b"\x1b]8;;https://example.test\x07LINK\x1b]8;;\x07\x1b[?1002h\x1b[?1006h",
    );
    let inside = point(px(PROJECT_SIDEBAR_WIDTH + 10.0), px(60.0));
    let outside = point(px(2.0), px(2.0));
    let platform = gpui::Modifiers {
        platform: true,
        ..Default::default()
    };
    cx.simulate_mouse_down(inside, MouseButton::Left, platform);
    cx.simulate_mouse_move(outside, Some(MouseButton::Left), platform);
    cx.simulate_mouse_up(outside, MouseButton::Left, platform);
    assert_eq!(cx.opened_url().as_deref(), Some("https://example.test"));
    assert!(write_barrier(&app, cx, &controls[0]).is_empty());
    cx.read_entity(&app, |app, _| {
        assert!(
            !app.links.click_consumed,
            "outside release must finish the consumed gesture"
        );
        assert!(!app.selection_active);
    });
    cx.simulate_mouse_down(inside, MouseButton::Left, gpui::Modifiers::none());
    let moved = inside + point(px(CELL_WIDTH * 2.0), px(0.0));
    cx.simulate_mouse_move(moved, Some(MouseButton::Left), gpui::Modifiers::none());
    cx.simulate_mouse_move(moved, Some(MouseButton::Left), gpui::Modifiers::none());
    cx.simulate_mouse_move(outside, Some(MouseButton::Left), gpui::Modifiers::none());
    cx.simulate_mouse_up(outside, MouseButton::Left, gpui::Modifiers::none());
    let writes = write_barrier(&app, cx, &controls[0]);
    assert_eq!(writes.first().unwrap(), b"\x1b[<0;1;1M");
    assert_eq!(writes.last().unwrap(), b"\x1b[<0;1;1m");
    assert_eq!(
        writes,
        vec![
            b"\x1b[<0;1;1M".to_vec(),
            b"\x1b[<32;3;1M".to_vec(),
            b"\x1b[<32;1;1M".to_vec(),
            b"\x1b[<0;1;1m".to_vec()
        ],
        "motion must cross cells and outside positions must be clamped"
    );
    output(&app, cx, b"\x1b[?1002l\x1b[?1000h");
    cx.simulate_mouse_down(inside, MouseButton::Left, gpui::Modifiers::none());
    cx.simulate_mouse_move(moved, Some(MouseButton::Left), gpui::Modifiers::none());
    cx.simulate_mouse_up(moved, MouseButton::Left, gpui::Modifiers::none());
    assert_eq!(
        write_barrier(&app, cx, &controls[0]),
        vec![b"\x1b[<0;1;1M".to_vec(), b"\x1b[<0;3;1m".to_vec()]
    );
    assert!(cx.simulate_close());
    drop(controls);
    assert!(matches!(
        receive(&messages),
        AppMessage::Cleaned { result: Ok(()), .. }
    ));
}

#[gpui::test]
fn selection_drag_outside_grid_copies_only_on_release(cx: &mut gpui::TestAppContext) {
    let directory = tempfile::tempdir().unwrap();
    let (app, cx) = cx.add_window_view(LureApp::new);
    let (controls, messages, _) = install_processes(&app, cx, 1);
    open(&app, cx, directory.path(), &messages);
    output(&app, cx, b"ABCDEF");
    cx.write_to_clipboard(ClipboardItem::new_string("before".into()));
    let start = point(px(PROJECT_SIDEBAR_WIDTH + 8.0 + CELL_WIDTH * 3.5), px(60.0));
    let outside = point(px(2.0), px(2.0));
    cx.simulate_mouse_down(start, MouseButton::Left, gpui::Modifiers::none());
    cx.simulate_mouse_move(outside, Some(MouseButton::Left), gpui::Modifiers::none());
    cx.read_entity(&app, |app, _| {
        assert_eq!(
            app.current().selection.unwrap(),
            TerminalSelection::new((0, 3), (0, 0))
        );
    });
    assert_eq!(
        cx.read_from_clipboard().unwrap().text().as_deref(),
        Some("before")
    );
    cx.simulate_mouse_up(outside, MouseButton::Left, gpui::Modifiers::none());
    assert_eq!(
        cx.read_from_clipboard().unwrap().text().as_deref(),
        Some("ABCD")
    );
    assert!(write_barrier(&app, cx, &controls[0]).is_empty());
    assert!(cx.simulate_close());
    drop(controls);
    assert!(matches!(
        receive(&messages),
        AppMessage::Cleaned { result: Ok(()), .. }
    ));
}

#[gpui::test]
fn registered_input_handler_commits_text_once_and_shortcuts_preserve_terminal_bytes(
    cx: &mut gpui::TestAppContext,
) {
    let directory = tempfile::tempdir().unwrap();
    let (app, cx) = cx.add_window_view(LureApp::new);
    let (controls, messages, _) = install_processes(&app, cx, 1);
    open(&app, cx, directory.path(), &messages);
    cx.simulate_input("a ");
    cx.simulate_keystrokes("enter tab ctrl-n ctrl-r");
    // The test keystroke synthesizer does not populate key_char for Alt; native events do.
    cx.simulate_event(KeyDownEvent {
        keystroke: gpui::Keystroke {
            key: "x".into(),
            key_char: Some("x".into()),
            modifiers: gpui::Modifiers {
                alt: true,
                ..Default::default()
            },
        },
        is_held: false,
        prefer_character_input: false,
    });
    assert_eq!(
        write_barrier(&app, cx, &controls[0]),
        vec![
            b"a".to_vec(),
            b" ".to_vec(),
            b"\r".to_vec(),
            b"\t".to_vec(),
            b"/new\r".to_vec(),
            b"/resume\r".to_vec(),
            b"\x1bx".to_vec()
        ]
    );
    output(&app, cx, b"\x1b[?2004h");
    cx.write_to_clipboard(ClipboardItem::new_string("paste\x1btext".into()));
    cx.simulate_event(KeyDownEvent {
        keystroke: gpui::Keystroke {
            key: "v".into(),
            modifiers: gpui::Modifiers {
                platform: true,
                ..Default::default()
            },
            ..Default::default()
        },
        is_held: false,
        prefer_character_input: false,
    });
    assert_eq!(
        write_barrier(&app, cx, &controls[0]),
        vec![b"\x1b[200~pastetext\x1b[201~".to_vec()]
    );
    assert!(cx.simulate_close());
    drop(controls);
    assert!(matches!(
        receive(&messages),
        AppMessage::Cleaned { result: Ok(()), .. }
    ));
}

#[gpui::test]
fn name_select_all_preserves_text_until_replacement(cx: &mut gpui::TestAppContext) {
    let (app, cx) = cx.add_window_view(LureApp::new);
    cx.update_entity(&app, |app, cx| {
        app.project_draft = Some(ProjectDraft {
            path: PathBuf::from("/tmp"),
            name: "项目abc".into(),
            marked_text: String::new(),
            open_after_create: false,
        });
        cx.notify();
    });
    draw(cx);
    cx.simulate_keystrokes("cmd-a");
    cx.read_entity(&app, |app, _| {
        assert_eq!(app.project_draft.as_ref().unwrap().name, "项目abc");
    });
    cx.update(|window, cx| {
        app.update(cx, |app, cx| {
            app.replace_text_in_range(None, "新名称", window, cx);
            assert_eq!(app.project_draft.as_ref().unwrap().name, "新名称");
        });
    });
}

#[gpui::test]
fn home_tab_reaches_a_desktop_control(cx: &mut gpui::TestAppContext) {
    let (app, cx) = cx.add_window_view(LureApp::new);
    draw(cx);
    cx.simulate_keystrokes("tab");
    assert!(!cx.update(|window, cx| app.read(cx).focus.is_focused(window)));
}

#[gpui::test]
fn home_cards_scroll_without_moving_navigation(cx: &mut gpui::TestAppContext) {
    let root = tempfile::tempdir().unwrap();
    let (app, cx) = cx.add_window_view(LureApp::new);
    cx.simulate_resize(size(px(720.0), px(480.0)));
    cx.update_entity(&app, |app, cx| {
        app.projects = ProjectList::default();
        for index in 0..12 {
            let path = root.path().join(index.to_string());
            std::fs::create_dir(&path).unwrap();
            app.projects = app
                .projects
                .prepare_registration(ProjectEntry {
                    name: format!("项目 {index}"),
                    directory: ProjectDirectory::new(&path).unwrap(),
                })
                .unwrap();
        }
        cx.notify();
    });
    draw(cx);
    let viewport = cx.debug_bounds("project-card-scroll").unwrap();
    assert!(viewport.bottom() <= px(480.0));
    cx.simulate_event(gpui::ScrollWheelEvent {
        position: viewport.center(),
        delta: gpui::ScrollDelta::Pixels(point(px(0.0), px(-10_000.0))),
        ..Default::default()
    });
    draw(cx);
    let last = cx.debug_bounds("project-card-11").unwrap();
    assert!(last.top() >= viewport.top() && last.bottom() <= viewport.bottom());
    assert_eq!(cx.debug_bounds("project-card-scroll").unwrap(), viewport);
}

#[gpui::test]
fn name_form_keyboard_selection_copy_undo_and_focus_cycle(cx: &mut gpui::TestAppContext) {
    let (app, cx) = cx.add_window_view(LureApp::new);
    cx.update_entity(&app, |app, cx| {
        app.project_draft = Some(ProjectDraft {
            path: PathBuf::from("/tmp"),
            name: "甲乙😀".into(),
            marked_text: String::new(),
            open_after_create: false,
        });
        cx.notify();
    });
    draw(cx);
    cx.simulate_keystrokes("cmd-a cmd-c");
    assert_eq!(
        cx.read_from_clipboard().unwrap().text().as_deref(),
        Some("甲乙😀")
    );
    cx.simulate_keystrokes("right left");
    cx.simulate_input("新");
    cx.read_entity(&app, |app, _| {
        assert_eq!(app.project_draft.as_ref().unwrap().name, "甲乙新😀");
    });
    cx.simulate_keystrokes("cmd-z");
    cx.read_entity(&app, |app, _| {
        assert_eq!(app.project_draft.as_ref().unwrap().name, "甲乙😀");
    });
    cx.simulate_keystrokes("tab");
    assert!(cx.update(|window, cx| app.read(cx).draft_cancel_focus.is_focused(window)));
    cx.simulate_keystrokes("tab");
    assert!(cx.update(|window, cx| app.read(cx).draft_confirm_focus.is_focused(window)));
    cx.simulate_keystrokes("tab");
    assert!(cx.update(|window, cx| app.read(cx).focus.is_focused(window)));
    cx.simulate_keystrokes("shift-tab");
    assert!(cx.update(|window, cx| app.read(cx).draft_confirm_focus.is_focused(window)));
    cx.simulate_keystrokes("escape");
    cx.read_entity(&app, |app, _| assert!(app.project_draft.is_none()));
}

#[gpui::test]
fn desktop_keyboard_activation_does_not_send_terminal_bytes(cx: &mut gpui::TestAppContext) {
    let directory = tempfile::tempdir().unwrap();
    let (app, cx) = cx.add_window_view(LureApp::new);
    let (controls, messages, _) = install_processes(&app, cx, 1);
    open(&app, cx, directory.path(), &messages);
    cx.simulate_keystrokes("f6");
    assert!(!cx.update(|window, cx| app.read(cx).focus.is_focused(window)));
    let before = cx.read_entity(&app, |app, _| app.sidebar_visibility);
    cx.simulate_keystrokes("space");
    cx.simulate_event(gpui::KeyUpEvent {
        keystroke: gpui::Keystroke::parse("space").unwrap(),
    });
    assert_ne!(
        cx.read_entity(&app, |app, _| app.sidebar_visibility),
        before
    );
    assert!(write_barrier(&app, cx, &controls[0]).is_empty());
    cx.simulate_keystrokes("escape tab");
    assert_eq!(write_barrier(&app, cx, &controls[0]), vec![b"\t".to_vec()]);
}

#[gpui::test]
fn name_composition_replaces_selection_without_consuming_suffix(cx: &mut gpui::TestAppContext) {
    let (app, cx) = cx.add_window_view(LureApp::new);
    cx.update_entity(&app, |app, cx| {
        app.project_draft = Some(ProjectDraft {
            path: PathBuf::from("/tmp"),
            name: "甲😀尾".into(),
            marked_text: String::new(),
            open_after_create: false,
        });
        cx.notify();
    });
    draw(cx);
    cx.simulate_keystrokes("left shift-left");
    cx.update(|window, cx| {
        app.update(cx, |app, cx| {
            app.replace_and_mark_text_in_range(None, "zhong", None, window, cx);
            assert_eq!(app.marked_text_range(window, cx), Some(1..6));
            assert_eq!(
                app.text_for_range(0..7, &mut None, window, cx).as_deref(),
                Some("甲zhong尾")
            );
            app.replace_text_in_range(Some(1..6), "中", window, cx);
            assert_eq!(app.project_draft.as_ref().unwrap().name, "甲中尾");
        });
    });
}
