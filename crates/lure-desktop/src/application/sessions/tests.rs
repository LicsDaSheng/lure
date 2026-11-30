use super::*;
use crate::project_catalog::ProjectDirectory;
use std::collections::VecDeque;
use std::path::PathBuf;

#[derive(Default)]
struct Calls {
    starts: Vec<(SessionId, ProcessGeneration, TerminalSize)>,
    writes: Vec<Vec<u8>>,
    sizes: Vec<TerminalSize>,
    stops: usize,
}
struct FakeRun {
    calls: Rc<RefCell<Calls>>,
    stopped: bool,
}
impl SessionRunControl for FakeRun {
    fn write_all(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.calls.borrow_mut().writes.push(bytes.into());
        Ok(())
    }
    fn resize(&mut self, size: TerminalSize) -> Result<(), String> {
        self.calls.borrow_mut().sizes.push(size);
        Ok(())
    }
    fn request_stop(&mut self) {
        if !self.stopped {
            self.calls.borrow_mut().stops += 1;
            self.stopped = true;
        }
    }
}
impl Drop for FakeRun {
    fn drop(&mut self) {
        self.request_stop();
    }
}
struct FakeRuntime {
    calls: Rc<RefCell<Calls>>,
    failures: VecDeque<String>,
}
impl SessionRuntimePort for FakeRuntime {
    fn start(
        &mut self,
        session: SessionId,
        generation: ProcessGeneration,
        _: PathBuf,
        size: TerminalSize,
        _: Sender<AppMessage>,
    ) -> Result<Box<dyn SessionRunControl>, String> {
        if let Some(error) = self.failures.pop_front() {
            return Err(error);
        }
        self.calls
            .borrow_mut()
            .starts
            .push((session, generation, size));
        Ok(Box::new(FakeRun {
            calls: self.calls.clone(),
            stopped: false,
        }))
    }
}
fn fixture() -> (SessionController, Rc<RefCell<Calls>>) {
    let (messages, _) = async_channel::unbounded();
    let calls = Rc::new(RefCell::new(Calls::default()));
    (
        SessionController::with_runtime(
            messages,
            Rc::default(),
            Box::new(FakeRuntime {
                calls: calls.clone(),
                failures: VecDeque::new(),
            }),
        ),
        calls,
    )
}
fn project(path: &Path) -> ProjectEntry {
    ProjectEntry {
        name: "project".into(),
        directory: ProjectDirectory::new(path).unwrap(),
    }
}
fn started(controller: &mut SessionController, id: SessionId) {
    let generation = controller.get(id).unwrap().generation();
    controller.apply_event(
        AppMessage::Started {
            session: id,
            generation,
        },
        TerminalPalette::default(),
    );
}
fn output(controller: &mut SessionController, id: SessionId, data: &[u8]) {
    let generation = controller.get(id).unwrap().generation();
    controller.apply_event(
        AppMessage::Output {
            session: id,
            generation,
            data: data.into(),
        },
        TerminalPalette::default(),
    );
}
fn cleaned(controller: &mut SessionController, id: SessionId, generation: ProcessGeneration) {
    controller.apply_event(
        AppMessage::Cleaned {
            session: id,
            generation,
            result: Ok(()),
        },
        TerminalPalette::default(),
    );
}
#[test]
fn controller_reuses_sessions_replies_in_background_and_retains_exit_content() {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let (mut controller, calls) = fixture();
    let a = controller.open_or_get(project(first.path()), (40, 2));
    assert_eq!(a, controller.open_or_get(project(first.path()), (40, 2)));
    started(&mut controller, a);
    let b = controller.open_or_get(project(second.path()), (40, 2));
    started(&mut controller, b);
    for id in [a, b] {
        output(
            &mut controller,
            id,
            b"final\x1b]7501;?\x07\x1b]7501;state=working\x07",
        );
    }
    assert_eq!(calls.borrow().writes.len(), 2);
    assert!(
        calls
            .borrow()
            .writes
            .iter()
            .all(|bytes| bytes.starts_with(b"\x1b]7501;?:states="))
    );
    assert!(controller.snapshot(project(first.path()).path()).pi_working);
    assert!(
        controller
            .snapshot(project(second.path()).path())
            .pi_working
    );
    let generation = controller.get(a).unwrap().generation();
    controller.apply_event(
        AppMessage::Exited {
            session: a,
            generation,
            status: lure_pi_runtime::ExitStatus {
                exit_code: 3,
                success: false,
                signal: Some("TERM".into()),
            },
        },
        TerminalPalette::default(),
    );
    assert!(
        controller.get(a).unwrap().terminal.lines()[0]
            .text()
            .contains("final")
    );
    assert_eq!(
        controller.get(a).unwrap().exit().unwrap().signal.as_deref(),
        Some("TERM")
    );
    assert_eq!(a, controller.open_or_get(project(first.path()), (40, 2)));
    assert_eq!(calls.borrow().starts.len(), 2);
    controller.close(a);
    controller.close(a);
    assert_eq!(calls.borrow().stops, 1);
    assert!(controller.get(b).is_some());
    controller.close_all();
    assert_eq!(calls.borrow().stops, 2);
}
#[test]
fn restart_waits_for_cleanup_and_old_generation_cannot_pollute_new_terminal() {
    let directory = tempfile::tempdir().unwrap();
    let (mut controller, calls) = fixture();
    let id = controller.open_or_get(project(directory.path()), (40, 2));
    started(&mut controller, id);
    let old = controller.get(id).unwrap().generation();
    controller.restart(id);
    controller.restart(id);
    assert_eq!(calls.borrow().stops, 1);
    assert_eq!(calls.borrow().starts.len(), 1);
    assert_eq!(controller.get(id).unwrap().phase(), Phase::Stopping);
    cleaned(&mut controller, id, old);
    started(&mut controller, id);
    assert_eq!(calls.borrow().starts.len(), 2);
    assert_ne!(controller.get(id).unwrap().generation(), old);
    controller.apply_event(
        AppMessage::Output {
            session: id,
            generation: old,
            data: b"stale".to_vec(),
        },
        TerminalPalette::default(),
    );
    assert!(
        !controller.get(id).unwrap().terminal.lines()[0]
            .text()
            .contains("stale")
    );
}
#[test]
fn stop_failure_cancels_auto_restart_and_late_cleanup_requires_manual_retry() {
    for message in ["超过 5 秒仍在回收", "清理确认失败", "未知回滚，目录隔离"]
    {
        let directory = tempfile::tempdir().unwrap();
        let (mut controller, calls) = fixture();
        let id = controller.open_or_get(project(directory.path()), (40, 2));
        started(&mut controller, id);
        let generation = controller.get(id).unwrap().generation();
        controller.restart(id);
        controller.apply_event(
            AppMessage::StopFailed {
                session: id,
                generation,
                message: message.into(),
            },
            TerminalPalette::default(),
        );
        assert_eq!(
            controller.get(id).unwrap().failure().unwrap().stage,
            FailureStage::Stop
        );
        assert_eq!(calls.borrow().starts.len(), 1);
        cleaned(&mut controller, id, generation);
        assert_eq!(calls.borrow().starts.len(), 1);
        controller.restart(id);
        assert_eq!(calls.borrow().starts.len(), 2);
    }
}
#[test]
fn close_during_launch_discards_late_started_output_and_cleanup() {
    let directory = tempfile::tempdir().unwrap();
    let (mut controller, calls) = fixture();
    let id = controller.open_or_get(project(directory.path()), (40, 2));
    let generation = controller.get(id).unwrap().generation();
    controller.close(id);
    assert_eq!(calls.borrow().stops, 1);
    for message in [
        AppMessage::Started {
            session: id,
            generation,
        },
        AppMessage::Output {
            session: id,
            generation,
            data: b"late".to_vec(),
        },
        AppMessage::Cleaned {
            session: id,
            generation,
            result: Ok(()),
        },
    ] {
        assert!(
            controller
                .apply_event(message, TerminalPalette::default())
                .is_none()
        );
    }
    assert!(controller.get(id).is_none());
    let reopened = controller.open_or_get(project(directory.path()), (40, 2));
    assert_ne!(reopened, id);
}
#[test]
fn close_all_preserves_id_monotonicity_against_queued_old_events() {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let (mut controller, _) = fixture();
    let a = controller.open_or_get(project(first.path()), (40, 2));
    controller.close_all();
    let b = controller.open_or_get(project(second.path()), (40, 2));
    assert_ne!(a, b);
}
#[test]
fn launch_failure_is_typed_and_retry_waits_for_failed_launch_task_cleanup() {
    let directory = tempfile::tempdir().unwrap();
    let (mut controller, calls) = fixture();
    let id = controller.open_or_get(project(directory.path()), (40, 2));
    let generation = controller.get(id).unwrap().generation();
    controller.apply_event(
        AppMessage::StartFailed {
            session: id,
            generation,
            message: "spawn failure".into(),
        },
        TerminalPalette::default(),
    );
    assert_eq!(
        controller.get(id).unwrap().failure().unwrap().stage,
        FailureStage::Start
    );
    assert!(
        !controller
            .snapshot(project(directory.path()).path())
            .process_running
    );
    controller.restart(id);
    assert_eq!(controller.get(id).unwrap().phase(), Phase::Stopping);
    assert_eq!(calls.borrow().starts.len(), 1);
    cleaned(&mut controller, id, generation);
    assert_eq!(calls.borrow().starts.len(), 2);
}
#[test]
fn read_write_resize_failures_preserve_process_liveness_and_clear_working() {
    for stage in [
        FailureStage::Read,
        FailureStage::Write,
        FailureStage::Resize,
    ] {
        let directory = tempfile::tempdir().unwrap();
        let (mut controller, _) = fixture();
        let id = controller.open_or_get(project(directory.path()), (40, 2));
        started(&mut controller, id);
        output(&mut controller, id, b"\x1b]7501;state=working\x07");
        assert!(
            controller
                .snapshot(project(directory.path()).path())
                .pi_working
        );
        let generation = controller.get(id).unwrap().generation();
        controller.apply_event(
            AppMessage::IoFailed {
                session: id,
                generation,
                stage,
                message: "io failed".into(),
            },
            TerminalPalette::default(),
        );
        assert_eq!(controller.get(id).unwrap().failure().unwrap().stage, stage);
        assert!(
            controller
                .snapshot(project(directory.path()).path())
                .process_running
        );
        assert!(
            !controller
                .snapshot(project(directory.path()).path())
                .pi_working
        );
    }
}
#[test]
fn unavailable_runtime_prevents_launch_without_claiming_desktop_running_state() {
    let directory = tempfile::tempdir().unwrap();
    let (mut controller, calls) = fixture();
    controller.runtime = Box::new(FakeRuntime {
        calls: calls.clone(),
        failures: VecDeque::from(["reaper unavailable".into()]),
    });
    let id = controller.open_or_get(project(directory.path()), (40, 2));
    assert_eq!(controller.get(id).unwrap().phase(), Phase::Error);
    assert!(calls.borrow().starts.is_empty());
    controller.restart(id);
    assert_eq!(calls.borrow().starts.len(), 1);
}
#[test]
fn started_applies_latest_grid_and_pixel_size_after_launch_resize() {
    let directory = tempfile::tempdir().unwrap();
    let (mut controller, calls) = fixture();
    let id = controller.open_or_get(project(directory.path()), (80, 24));
    controller.resize_all((100, 30));
    started(&mut controller, id);
    assert_eq!(
        *calls.borrow().sizes.last().unwrap(),
        TerminalSize::with_pixels(100, 30, 800, 480)
    );
    assert_eq!(controller.get(id).unwrap().dimensions, (100, 30));
}
#[test]
fn independent_windows_share_budget_but_not_session_identity_or_close_ownership() {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let (mut a, _) = fixture();
    let (mut b, _) = fixture();
    b.graphics = a.graphics.clone();
    let a_id = a.open_or_get(project(first.path()), (40, 2));
    let b_id = b.open_or_get(project(second.path()), (40, 2));
    assert_ne!(a_id, b_id, "session identities must be application-wide");
    for (controller, id) in [(&mut a, a_id), (&mut b, b_id)] {
        let generation = controller.get(id).unwrap().generation();
        controller.apply_event(
            AppMessage::Output {
                session: id,
                generation,
                data: b"\x1b_Ga=T,f=32,s=1,v=1,i=1,c=1,r=1;/wAA/w==\x1b\\".to_vec(),
            },
            TerminalPalette::default(),
        );
    }
    assert_eq!(a.graphics.borrow().logical_bytes(), 8);
    a.close_all();
    assert_eq!(a.take_released_images().len(), 1);
    assert!(b.get(b_id).is_some());
    assert_eq!(b.graphics.borrow().logical_bytes(), 4);
    assert!(b.take_released_images().is_empty());
    b.close_all();
    assert_eq!(b.take_released_images().len(), 1);
    assert_eq!(b.graphics.borrow().pending_release_bytes(), 0);
    assert_eq!(b.graphics.borrow().logical_bytes(), 0);
}
