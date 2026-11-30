use crate::{RunEventKind, RuntimeError, StopFailure, directory::DirectoryLease, runtime::Events};
use std::{
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
pub(crate) const POLL_INTERVAL: Duration = Duration::from_millis(10);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);

pub(crate) struct WorkerCompletion {
    pub(crate) result: Result<(), RuntimeError>,
    pub(crate) lease: Option<DirectoryLease>,
}
pub(crate) struct Cleanup {
    pub(crate) worker: thread::JoinHandle<WorkerCompletion>,
    pub(crate) events: Events,
    pub(crate) started: Instant,
    pub(crate) timed_out: bool,
}
impl Cleanup {
    pub(crate) fn timeout_at(&mut self, now: Instant) -> bool {
        if self.timed_out || now.saturating_duration_since(self.started) < CLOSE_TIMEOUT {
            return false;
        }
        self.timed_out = true;
        true
    }
    fn finish(self) {
        match self.worker.join() {
            Ok(WorkerCompletion {
                result: Ok(()),
                lease,
            }) => {
                if let Some(lease) = lease {
                    lease.release_confirmed();
                }
                self.events.send(RunEventKind::Cleaned);
            }
            completion => {
                let error = match completion {
                    Ok(WorkerCompletion {
                        result: Err(error), ..
                    }) => error,
                    _ => RuntimeError::CleanupUnconfirmed("运行任务异常".into()),
                };
                self.events
                    .send(RunEventKind::StopFailed(StopFailure::CleanupUnconfirmed(
                        error,
                    )));
            }
        }
    }
}
/// The reaper outlives its runtime while it still owns any worker.
pub(crate) fn start() -> Result<mpsc::Sender<Cleanup>, RuntimeError> {
    let (sender, receiver) = mpsc::channel::<Cleanup>();
    thread::Builder::new()
        .name("lure-resource-reaper".into())
        .spawn(move || {
            let mut pending: Vec<Cleanup> = Vec::new();
            let mut connected = true;
            while connected || !pending.is_empty() {
                match receiver.recv_timeout(POLL_INTERVAL) {
                    Ok(cleanup) => pending.push(cleanup),
                    Err(mpsc::RecvTimeoutError::Disconnected) => connected = false,
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                }
                let mut index = 0;
                while index < pending.len() {
                    if pending[index].worker.is_finished() {
                        pending.swap_remove(index).finish();
                    } else {
                        let item = &mut pending[index];
                        if item.timeout_at(Instant::now()) {
                            item.events
                                .send(RunEventKind::StopFailed(StopFailure::DeadlineExceeded));
                        }
                        index += 1;
                    }
                }
                if !connected && !pending.is_empty() {
                    thread::sleep(POLL_INTERVAL);
                }
            }
        })
        .map_err(|e| RuntimeError::WorkerUnavailable(e.to_string()))?;
    Ok(sender)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::tests::event_channel;
    #[test]
    fn cleanup_deadline_reports_once_without_releasing_lease() {
        let directory = tempfile::tempdir().unwrap();
        let lease = DirectoryLease::acquire(directory.path()).unwrap();
        let (release, released) = mpsc::channel();
        let worker = thread::spawn(move || {
            released.recv().unwrap();
            WorkerCompletion {
                result: Ok(()),
                lease: Some(lease),
            }
        });
        let (events, receiver) = event_channel();
        let now = Instant::now();
        let mut cleanup = Cleanup {
            worker,
            events,
            started: now,
            timed_out: false,
        };
        assert!(
            !cleanup.timeout_at(
                (now + CLOSE_TIMEOUT)
                    .checked_sub(Duration::from_nanos(1))
                    .unwrap()
            )
        );
        assert!(cleanup.timeout_at(now + CLOSE_TIMEOUT));
        assert!(!cleanup.timeout_at(now + CLOSE_TIMEOUT * 2));
        assert!(DirectoryLease::acquire(directory.path()).is_err());
        release.send(()).unwrap();
        cleanup.finish();
        assert!(matches!(
            receiver.recv().unwrap().kind,
            RunEventKind::Cleaned
        ));
        DirectoryLease::acquire(directory.path())
            .unwrap()
            .release_confirmed();
    }
}
