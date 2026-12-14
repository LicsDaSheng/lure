//! 当前会话的订阅状态。独立、无会话的 Pi 进程只读出额度状态行。
use lure_pi_runtime::{PiRun, RunEventKind, RunId};
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    time::Instant,
};

#[derive(Clone, PartialEq, Eq)]
pub(super) struct View {
    pub(super) owner: String,
    pub(super) generation: u64,
    pub(super) project: PathBuf,
    pub(super) model: String,
}

struct Query {
    view: View,
    run: PiRun,
    stopping: bool,
    started: Instant,
    text: Option<String>,
}

#[derive(Default)]
pub(super) struct QuotaStatus {
    view: Option<View>,
    tried: bool,
    query: Option<Query>,
}

impl QuotaStatus {
    pub(super) fn set_view(&mut self, view: Option<View>) {
        if self.view != view {
            self.stop();
            self.view = view;
            self.tried = false;
        }
    }

    pub(super) fn start(&mut self, launch: impl FnOnce(&View) -> Option<PiRun>) {
        if let Some(view) = &self.view
            && self.query.is_none()
            && !self.tried
        {
            self.tried = true;
            if let Some(run) = launch(view) {
                self.query = Some(Query {
                    view: view.clone(),
                    run,
                    stopping: false,
                    started: Instant::now(),
                    text: None,
                });
            }
        }
    }

    pub(super) fn text(&self) -> Option<&str> {
        self.query
            .as_ref()
            .filter(|query| !query.stopping)
            .and_then(|query| query.text.as_deref())
    }

    pub(super) fn pending(&self, owner: Option<&str>, project: Option<&Path>) -> bool {
        self.query.as_ref().is_some_and(|query| {
            owner.is_none_or(|owner| owner == query.view.owner)
                && project.is_none_or(|project| project == query.view.project)
        })
    }

    pub(super) fn reaping(&self) -> bool {
        self.query.as_ref().is_some_and(|query| query.stopping)
    }

    pub(super) fn stop(&mut self) {
        if let Some(query) = &mut self.query {
            query.text = None;
            query.stopping = true;
            query.run.request_stop();
        }
    }

    pub(super) fn yield_slot(&mut self) {
        self.stop();
        self.tried = false;
    }

    pub(super) fn expire(&mut self, now: Instant) {
        if self.query.as_ref().is_some_and(|query| {
            !query.stopping
                && query.text.is_none()
                && now.saturating_duration_since(query.started) >= super::DEADLINE
        }) {
            self.stop();
        }
    }

    pub(super) fn owns(&self, run: RunId) -> bool {
        self.query
            .as_ref()
            .is_some_and(|query| query.run.id() == run)
    }

    pub(super) fn observe(&mut self, kind: RunEventKind) {
        match kind {
            RunEventKind::Cleaned => self.query = None,
            RunEventKind::Exited(_)
            | RunEventKind::IoFailed { .. }
            | RunEventKind::StartFailed(_) => {
                self.stop();
            }
            RunEventKind::Rpc(record) => {
                if let Some(query) = &mut self.query
                    && !query.stopping
                {
                    apply_status(&mut query.text, &record);
                }
            }
            _ => {}
        }
    }
}

fn apply_status(text: &mut Option<String>, record: &Value) {
    if record["type"] != "extension_ui_request"
        || record["method"] != "setStatus"
        || record["statusKey"] != "codex-quota"
    {
        return;
    }
    match &record["statusText"] {
        Value::String(status) if status.len() <= 1024 => {
            *text = (!status.trim().is_empty()).then(|| status.clone());
        }
        Value::String(_) => *text = Some("订阅额度状态过长，未显示".into()),
        Value::Null => *text = None,
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn quota_status_is_bounded_replaceable_and_accepts_only_the_quota_line() {
        let mut text = None;
        let status = "Codex 5小时[75% - 2小时] 周[51% - 周五 09:00]";
        let record = |key, method, text: Value| {
            json!({
                "type": "extension_ui_request", "statusKey": key, "method": method, "statusText": text,
            })
        };
        apply_status(
            &mut text,
            &record("codex-quota", "setStatus", json!(status)),
        );
        for (key, method) in [("other", "setStatus"), ("codex-quota", "confirm")] {
            apply_status(&mut text, &record(key, method, json!("不相关请求")));
        }
        assert_eq!(text.as_deref(), Some(status));
        apply_status(
            &mut text,
            &record("codex-quota", "setStatus", json!("界".repeat(1024))),
        );
        assert_eq!(text.as_deref(), Some("订阅额度状态过长，未显示"));
        apply_status(&mut text, &record("codex-quota", "setStatus", Value::Null));
        assert!(text.is_none());
    }
}
