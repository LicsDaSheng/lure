#![doc = "跨平台 PTY 子进程边界。"]
#![doc = ""]
#![doc = "该 crate 只负责通用 PTY 执行、字节、尺寸及可验证回收，不解析 ANSI 或应用语义。"]

use std::ffi::OsString;
use std::fmt;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::Duration;

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use thiserror::Error;

use crate::{ExitStatus as PtyExitStatus, TerminalSize};
impl TerminalSize {
    fn to_pty(self) -> PtySize {
        PtySize {
            rows: self.rows,
            cols: self.columns,
            pixel_width: self.pixel_width,
            pixel_height: self.pixel_height,
        }
    }
}

pub(crate) struct PtyCommand {
    pub(crate) executable: PathBuf,
    pub(crate) args: Vec<OsString>,
    pub(crate) working_directory: PathBuf,
    pub(crate) environment: Option<Vec<(OsString, OsString)>>,
}

impl PtyCommand {
    #[must_use]
    pub(crate) fn new(
        executable: impl Into<PathBuf>,
        working_directory: impl Into<PathBuf>,
    ) -> Self {
        Self {
            executable: executable.into(),
            args: Vec::new(),
            working_directory: working_directory.into(),
            environment: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PtyEvent {
    Output(Vec<u8>),
    Exited(PtyExitStatus),
    ReadFailed(String),
}

#[derive(Debug, Error)]
pub(crate) enum PtyError {
    #[error("终端列数和行数必须大于零")]
    InvalidSize,
    #[error("工作目录无效：{0}")]
    InvalidWorkingDirectory(String),
    #[error("无法创建 PTY：{0}")]
    Open(String),
    #[error("无法启动终端子进程：{0}")]
    Spawn(String),
    #[error("无法打开 PTY 输入输出：{0}")]
    Stream(String),
    #[error("PTY 输入输出锁已损坏")]
    LockPoisoned,
    #[error("无法写入 PTY：{0}")]
    Write(String),
    #[error("无法调整 PTY 尺寸：{0}")]
    Resize(String),
    #[error("PTY 启动回滚无法确认资源回收：{0}")]
    CleanupUnconfirmed(String),
    #[error("无法停止终端子进程：{0}")]
    Stop(String),
}

/// A nonblocking stop request usable even while another thread is writing to the PTY.
#[derive(Clone)]
pub(crate) struct PtyStopHandle(Arc<AtomicBool>);
impl PtyStopHandle {
    pub(crate) fn request_stop(&self) {
        self.0.store(true, Ordering::Release);
    }
}

pub(crate) struct PtyProcess {
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    stop_requested: Arc<AtomicBool>,
    completed: mpsc::Receiver<Result<(), String>>,
    waiter: Option<thread::JoinHandle<()>>,
    cleanup_failed: bool,
}

impl fmt::Debug for PtyProcess {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("PtyProcess").finish_non_exhaustive()
    }
}

impl PtyProcess {
    /// 创建 PTY 并启动子进程。
    ///
    /// # Errors
    ///
    /// 尺寸、工作目录、PTY 创建或子进程启动失败时返回错误。
    /// `CleanupUnconfirmed` means rollback could not prove resource termination;
    /// callers must not treat it as a safe-to-retry ordinary startup failure.
    #[cfg(test)]
    pub(crate) fn spawn(
        command: PtyCommand,
        size: TerminalSize,
    ) -> Result<(Self, mpsc::Receiver<PtyEvent>), PtyError> {
        Self::spawn_checked(command, size, None)
    }
    pub(crate) fn spawn_checked(
        mut command: PtyCommand,
        size: TerminalSize,
        expected_directory: Option<&Path>,
    ) -> Result<(Self, mpsc::Receiver<PtyEvent>), PtyError> {
        validate_size(size)?;
        command.working_directory = canonical_directory(&command.working_directory)?;
        if expected_directory.is_some_and(|expected| expected != command.working_directory) {
            return Err(PtyError::InvalidWorkingDirectory(
                "工作目录身份已变化".into(),
            ));
        }

        let pair = native_pty_system()
            .openpty(size.to_pty())
            .map_err(|error| PtyError::Open(error.to_string()))?;
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| PtyError::Stream(error.to_string()))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|error| PtyError::Stream(error.to_string()))?;

        let mut builder = CommandBuilder::new(&command.executable);
        builder.args(&command.args);
        builder.cwd(&command.working_directory);
        if let Some(environment) = command.environment {
            builder.env_clear();
            for (key, value) in environment {
                builder.env(key, value);
            }
        }

        let child = pair
            .slave
            .spawn_command(builder)
            .map_err(|error| PtyError::Spawn(error.to_string()))?;
        drop(pair.slave);

        let master = Arc::new(Mutex::new(pair.master));
        let writer = Arc::new(Mutex::new(writer));
        let (events_tx, events_rx) = mpsc::channel();
        let stop_requested = Arc::new(AtomicBool::new(false));
        let stop = stop_requested.clone();
        let (completed_tx, completed) = mpsc::channel();
        let waiter = spawn_io_threads(
            child,
            reader,
            events_tx,
            stop,
            completed_tx,
            |name, task| thread::Builder::new().name(name.into()).spawn(task),
        )?;
        Ok((
            Self {
                master,
                writer,
                stop_requested,
                completed,
                waiter: Some(waiter),
                cleanup_failed: false,
            },
            events_rx,
        ))
    }

    /// Wait for child reaping and reader/waiter termination. Call only off the UI thread.
    /// A timeout is not a cleanup confirmation; the handle remains reusable.
    ///
    /// # Errors
    /// Reports a failed or panicking cleanup task.
    pub(crate) fn wait_for_exit(&mut self, timeout: Duration) -> Result<bool, PtyError> {
        if self.cleanup_failed {
            return Err(PtyError::Stop("PTY cleanup failed".into()));
        }
        if self.waiter.is_none() {
            return Ok(true);
        }
        match self.completed.recv_timeout(timeout) {
            Ok(result) => {
                if let Some(waiter) = self.waiter.take()
                    && waiter.join().is_err()
                {
                    self.cleanup_failed = true;
                    return Err(PtyError::Stop("PTY waiter panicked".into()));
                }
                if let Err(error) = result {
                    self.cleanup_failed = true;
                    return Err(PtyError::Stop(error));
                }
                Ok(true)
            }
            Err(mpsc::RecvTimeoutError::Timeout) => Ok(false),
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err(PtyError::Stop("PTY cleanup disconnected".into()))
            }
        }
    }

    #[must_use]
    pub(crate) fn stop_handle(&self) -> PtyStopHandle {
        PtyStopHandle(self.stop_requested.clone())
    }

    /// 将原始字节写入 PTY。
    ///
    /// # Errors
    ///
    /// 写入或刷新失败时返回错误。
    pub(crate) fn write_all(&mut self, data: &[u8]) -> Result<(), PtyError> {
        let mut writer = self.writer.lock().map_err(|_| PtyError::LockPoisoned)?;
        writer
            .write_all(data)
            .and_then(|()| writer.flush())
            .map_err(|error| PtyError::Write(error.to_string()))
    }

    /// 调整 PTY 的字符网格尺寸。
    ///
    /// # Errors
    ///
    /// 尺寸非法或系统调用失败时返回错误。
    pub(crate) fn resize(&mut self, size: TerminalSize) -> Result<(), PtyError> {
        validate_size(size)?;
        self.master
            .lock()
            .map_err(|_| PtyError::LockPoisoned)?
            .resize(size.to_pty())
            .map_err(|error| PtyError::Resize(error.to_string()))
    }

    /// 读取系统记录的当前 PTY 尺寸。
    ///
    /// # Errors
    ///
    /// PTY 查询失败时返回错误。
    #[cfg(test)]
    pub(crate) fn size(&self) -> Result<TerminalSize, PtyError> {
        let size = self
            .master
            .lock()
            .map_err(|_| PtyError::LockPoisoned)?
            .get_size()
            .map_err(|error| PtyError::Resize(error.to_string()))?;
        Ok(TerminalSize::with_pixels(
            size.cols,
            size.rows,
            size.pixel_width,
            size.pixel_height,
        ))
    }
}

impl Drop for PtyProcess {
    fn drop(&mut self) {
        self.stop_requested.store(true, Ordering::Release);
    }
}

// Retain rollback ownership outside closures: a rejected spawn drops its closure.
fn spawn_io_threads(
    child: Box<dyn Child + Send + Sync>,
    reader: Box<dyn Read + Send>,
    events_tx: mpsc::Sender<PtyEvent>,
    stop: Arc<AtomicBool>,
    completed_tx: mpsc::Sender<Result<(), String>>,
    mut spawn: impl FnMut(&str, Box<dyn FnOnce() + Send>) -> io::Result<thread::JoinHandle<()>>,
) -> Result<thread::JoinHandle<()>, PtyError> {
    let mut resources = ChildResources {
        child: Some(child),
        reader: None,
    };
    let output_tx = events_tx.clone();
    match spawn(
        "lure-pty-reader",
        Box::new(move || read_output(reader, &output_tx)),
    ) {
        Ok(reader) => resources.reader = Some(reader),
        Err(error) => return Err(rollback_error(&mut resources, &error)),
    }
    let resources = Arc::new(Mutex::new(resources));
    let worker_resources = resources.clone();
    let result = spawn(
        "lure-pty-waiter",
        Box::new(move || {
            let Ok(mut resources) = worker_resources.lock() else {
                return;
            };
            let result = resources.wait(&stop);
            let cleanup = if result.is_err() {
                resources.stop_child()
            } else {
                Ok(())
            };
            let cleanup = cleanup
                .and(resources.join_reader())
                .map_err(|error| error.to_string());
            let event = match result {
                Ok(status) => PtyEvent::Exited(PtyExitStatus {
                    exit_code: status.exit_code(),
                    success: status.success(),
                    signal: status.signal().map(ToOwned::to_owned),
                }),
                Err(error) => PtyEvent::ReadFailed(format!("等待终端子进程退出失败：{error}")),
            };
            let _ = events_tx.send(event);
            drop(events_tx);
            let _ = completed_tx.send(cleanup);
        }),
    );
    result.map_err(|error| match resources.lock() {
        Ok(mut resources) => rollback_error(&mut resources, &error),
        Err(_) => PtyError::CleanupUnconfirmed(format!("{error}; resource lock poisoned")),
    })
}

fn rollback_error(resources: &mut ChildResources, error: &io::Error) -> PtyError {
    let cleanup = resources.stop_child().and(resources.join_reader());
    match cleanup {
        Ok(()) => PtyError::Stream(error.to_string()),
        Err(cleanup) => PtyError::CleanupUnconfirmed(format!("{error}; {cleanup}")),
    }
}

struct ChildResources {
    child: Option<Box<dyn Child + Send + Sync>>,
    reader: Option<thread::JoinHandle<()>>,
}

impl ChildResources {
    fn wait(&mut self, stop: &AtomicBool) -> io::Result<portable_pty::ExitStatus> {
        let Some(child) = self.child.as_mut() else {
            return Err(io::Error::other("missing child"));
        };
        let mut stopped = false;
        loop {
            if stop.load(Ordering::Acquire) && !stopped {
                // Use Child::kill, not clone_killer: Unix's clone only sends SIGHUP.
                // portable-pty's Child escalates the direct child after its grace period.
                child.kill()?;
                stopped = true;
            }
            if let Some(status) = child.try_wait()? {
                self.child = None;
                return Ok(status);
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
    fn stop_child(&mut self) -> io::Result<()> {
        if let Some(mut child) = self.child.take() {
            // A failed kill is harmless only if wait still proves the child was reaped.
            let kill = child.kill();
            child.wait().map_err(|error| {
                io::Error::other(format!("child wait failed: {error}; kill: {kill:?}"))
            })?;
        }
        Ok(())
    }
    fn join_reader(&mut self) -> io::Result<()> {
        if let Some(reader) = self.reader.take() {
            reader
                .join()
                .map_err(|_| io::Error::other("PTY reader panicked"))?;
        }
        Ok(())
    }
}

impl Drop for ChildResources {
    fn drop(&mut self) {
        // Emergency fallback only; successful cleanup is acknowledged explicitly above.
        let _ = self.stop_child();
        let _ = self.join_reader();
    }
}

fn validate_size(size: TerminalSize) -> Result<(), PtyError> {
    if size.columns == 0 || size.rows == 0 {
        return Err(PtyError::InvalidSize);
    }
    Ok(())
}

fn canonical_directory(path: &Path) -> Result<PathBuf, PtyError> {
    let canonical = path
        .canonicalize()
        .map_err(|error| PtyError::InvalidWorkingDirectory(error.to_string()))?;
    if !canonical.is_dir() {
        return Err(PtyError::InvalidWorkingDirectory(format!(
            "{} 不是目录",
            canonical.display()
        )));
    }
    Ok(canonical)
}

fn read_output(mut reader: Box<dyn Read + Send>, events: &mpsc::Sender<PtyEvent>) {
    let mut buffer = vec![0_u8; 16 * 1024];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => return,
            Ok(count) => {
                if events
                    .send(PtyEvent::Output(buffer[..count].to_vec()))
                    .is_err()
                {
                    return;
                }
            }
            Err(error) if expected_pty_close(&error) => return,
            Err(error) => {
                let _ = events.send(PtyEvent::ReadFailed(error.to_string()));
                return;
            }
        }
    }
}

fn expected_pty_close(error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::UnexpectedEof || (cfg!(unix) && error.raw_os_error() == Some(5))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    #[derive(Debug, Default)]
    struct Counts {
        killed: AtomicUsize,
        waited: AtomicUsize,
        readers_dropped: AtomicUsize,
        fail_cleanup: AtomicBool,
        fail_try_wait: AtomicBool,
        fail_kill: AtomicBool,
    }
    #[derive(Debug)]
    struct FakeChild(Arc<Counts>);
    impl portable_pty::ChildKiller for FakeChild {
        fn kill(&mut self) -> io::Result<()> {
            self.0.killed.fetch_add(1, Ordering::SeqCst);
            if self.0.fail_cleanup.load(Ordering::SeqCst) || self.0.fail_kill.load(Ordering::SeqCst)
            {
                return Err(io::Error::other("kill failed"));
            }
            Ok(())
        }
        fn clone_killer(&self) -> Box<dyn portable_pty::ChildKiller + Send + Sync> {
            Box::new(Self(self.0.clone()))
        }
    }
    impl Child for FakeChild {
        fn try_wait(&mut self) -> io::Result<Option<portable_pty::ExitStatus>> {
            if self.0.fail_cleanup.load(Ordering::SeqCst)
                || self.0.fail_try_wait.load(Ordering::SeqCst)
            {
                return Err(io::Error::other("try_wait failed"));
            }
            Ok(None)
        }
        fn wait(&mut self) -> io::Result<portable_pty::ExitStatus> {
            self.0.waited.fetch_add(1, Ordering::SeqCst);
            if self.0.fail_cleanup.load(Ordering::SeqCst) {
                return Err(io::Error::other("wait failed"));
            }
            Ok(portable_pty::ExitStatus::with_exit_code(0))
        }
        fn process_id(&self) -> Option<u32> {
            None
        }
        #[cfg(windows)]
        fn as_raw_handle(&self) -> Option<std::os::windows::io::RawHandle> {
            None
        }
    }
    struct FakeReader(Arc<Counts>);
    impl Read for FakeReader {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Ok(0)
        }
    }
    impl Drop for FakeReader {
        fn drop(&mut self) {
            self.0.readers_dropped.fetch_add(1, Ordering::SeqCst);
        }
    }
    #[test]
    fn reader_and_waiter_creation_failures_kill_reap_and_join_acquired_resources() {
        for rejected in ["lure-pty-reader", "lure-pty-waiter"] {
            let counts = Arc::new(Counts::default());
            let (events, _) = mpsc::channel();
            let (completed, _) = mpsc::channel();
            let result = spawn_io_threads(
                Box::new(FakeChild(counts.clone())),
                Box::new(FakeReader(counts.clone())),
                events,
                Arc::new(AtomicBool::new(false)),
                completed,
                |name, task| {
                    if name == rejected {
                        Err(io::Error::other("injected thread creation failure"))
                    } else {
                        thread::Builder::new().name(name.into()).spawn(task)
                    }
                },
            );
            assert!(result.is_err());
            assert_eq!(counts.killed.load(Ordering::SeqCst), 1);
            assert_eq!(counts.waited.load(Ordering::SeqCst), 1);
            assert_eq!(counts.readers_dropped.load(Ordering::SeqCst), 1);
        }
    }
    #[test]
    fn failed_child_reaping_must_not_confirm_cleanup_even_when_reader_reaches_eof() {
        let counts = Arc::new(Counts::default());
        counts.fail_cleanup.store(true, Ordering::SeqCst);
        let (events, _) = mpsc::channel();
        let (completed, received) = mpsc::channel();
        let waiter = spawn_io_threads(
            Box::new(FakeChild(counts.clone())),
            Box::new(FakeReader(counts.clone())),
            events,
            Arc::new(AtomicBool::new(false)),
            completed,
            |name, task| thread::Builder::new().name(name.into()).spawn(task),
        )
        .unwrap();
        let pair = native_pty_system()
            .openpty(TerminalSize::new(80, 24).to_pty())
            .unwrap();
        let writer = pair.master.take_writer().unwrap();
        let mut process = PtyProcess {
            master: Arc::new(Mutex::new(pair.master)),
            writer: Arc::new(Mutex::new(writer)),
            stop_requested: Arc::new(AtomicBool::new(false)),
            completed: received,
            waiter: Some(waiter),
            cleanup_failed: false,
        };
        assert!(process.wait_for_exit(Duration::from_secs(1)).is_err());
        assert!(
            process.waiter.is_none(),
            "waiter must have been joined even on error"
        );
        assert!(
            process.wait_for_exit(Duration::ZERO).is_err(),
            "an already joined waiter cannot hide failed cleanup"
        );
        assert_eq!(counts.readers_dropped.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn thread_creation_rollback_preserves_unknown_child_cleanup() {
        for rejected in ["lure-pty-reader", "lure-pty-waiter"] {
            let counts = Arc::new(Counts::default());
            counts.fail_cleanup.store(true, Ordering::SeqCst);
            let (events, _) = mpsc::channel();
            let (completed, _) = mpsc::channel();
            let result = spawn_io_threads(
                Box::new(FakeChild(counts.clone())),
                Box::new(FakeReader(counts)),
                events,
                Arc::new(AtomicBool::new(false)),
                completed,
                |name, task| {
                    if name == rejected {
                        Err(io::Error::other("injected thread creation failure"))
                    } else {
                        thread::Builder::new().name(name.into()).spawn(task)
                    }
                },
            );
            assert!(
                matches!(&result, Err(PtyError::CleanupUnconfirmed(_))),
                "rollback must retain uncertainty: {result:?}"
            );
        }
    }
    #[test]
    fn fallback_wait_can_prove_exit_after_kill_error_but_reader_panic_cannot() {
        for reader_panics in [false, true] {
            let counts = Arc::new(Counts::default());
            counts.fail_try_wait.store(true, Ordering::SeqCst);
            counts.fail_kill.store(true, Ordering::SeqCst);
            let (events, _) = mpsc::channel();
            let (completed, received) = mpsc::channel();
            let worker = spawn_io_threads(
                Box::new(FakeChild(counts.clone())),
                Box::new(FakeReader(counts.clone())),
                events,
                Arc::new(AtomicBool::new(false)),
                completed,
                |name, task| {
                    let panic = reader_panics && name == "lure-pty-reader";
                    thread::Builder::new().name(name.into()).spawn(move || {
                        task();
                        assert!(!panic, "injected reader panic");
                    })
                },
            )
            .unwrap();
            worker.join().unwrap();
            assert_eq!(
                received
                    .recv_timeout(Duration::from_secs(1))
                    .unwrap()
                    .is_ok(),
                !reader_panics
            );
            assert_eq!(counts.killed.load(Ordering::SeqCst), 1);
            assert_eq!(counts.waited.load(Ordering::SeqCst), 1);
        }
    }
}

#[cfg(test)]
mod process_tests;
#[cfg(all(test, unix))]
mod winsize_tests;
