//! 每个 RPC 进程的内存会话索引、请求关联与操作互斥。
use crate::bridge::{BridgeError, Desktop};
use lure_pi_runtime::{SessionIndex, SessionList};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

#[derive(Default)]
pub(crate) struct ChatControl {
    pub(crate) operation: Mutex<()>,
    pub(crate) epoch: AtomicU64,
    pub(crate) changing: AtomicBool,
    pub(crate) cancelled: AtomicBool,
    pub(crate) blocked: AtomicBool,
    index: Mutex<SessionIndex>,
    storage: Mutex<Option<PathBuf>>,
    current: Mutex<Option<PathBuf>>,
    waiters: Mutex<HashMap<String, mpsc::Sender<Value>>>,
    serial: AtomicU64,
    retrying: AtomicBool,
}
impl ChatControl {
    // 内部响应不转发到 UI；迟到的内部响应也不能覆盖 UI 状态。
    pub(crate) fn observe(&self, record: &Value) -> bool {
        if record["type"] == "auto_retry_start" {
            self.retrying.store(true, Ordering::Release);
        }
        if record["type"] == "auto_retry_end" {
            self.retrying.store(false, Ordering::Release);
        }
        if record["type"] != "response" {
            return false;
        }
        if record["command"] == "get_state" && record["success"] == true {
            if let Ok(mut current) = self.current.lock() {
                *current = record["data"]["sessionFile"].as_str().map(PathBuf::from);
            }
            if let Some(parent) = record["data"]["sessionFile"]
                .as_str()
                .and_then(|s| std::path::Path::new(s).parent())
                && let Ok(mut storage) = self.storage.lock()
            {
                *storage = Some(parent.to_owned());
            }
        }
        let Some(id) = record["id"]
            .as_str()
            .filter(|id| id.starts_with("lure-session:"))
        else {
            return false;
        };
        if let Ok(mut waiters) = self.waiters.lock()
            && let Some(sender) = waiters.remove(id)
        {
            let _ = sender.send(record.clone());
        }
        true
    }
    fn storage(&self) -> Result<PathBuf, BridgeError> {
        self.storage
            .lock()
            .map_err(|_| BridgeError::Poisoned)?
            .clone()
            .ok_or_else(|| {
                BridgeError::Invalid("暂时无法获取历史列表：Pi 尚未提供会话存储范围".into())
            })
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionSnapshot {
    epoch: u64,
    cancelled: bool,
    state: Value,
    messages: Option<Value>,
    error: Option<String>,
}
struct Reset<'a>(&'a AtomicBool);
impl Drop for Reset<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl Desktop {
    pub(crate) fn list_chat_sessions(&self, id: &str) -> Result<SessionList, BridgeError> {
        let (control, project) = self.chat_control(id)?;
        let storage = control.storage()?;
        let mut index = control.index.lock().map_err(|_| BridgeError::Poisoned)?;
        let mut result = index
            .list(&project, &storage, &control.cancelled)
            .map_err(|e| BridgeError::Invalid(format!("无法读取历史列表：{e}")))?;
        if let Some(current) = control
            .current
            .lock()
            .map_err(|_| BridgeError::Poisoned)?
            .as_ref()
            .and_then(|p| p.canonicalize().ok())
        {
            result.current_reference = index.reference_for_path(&current);
        }
        Ok(result)
    }
    fn session_rpc(
        &self,
        id: &str,
        control: &ChatControl,
        mut command: Value,
    ) -> Result<Value, BridgeError> {
        let request = format!(
            "lure-session:{}",
            control.serial.fetch_add(1, Ordering::Relaxed)
        );
        command["id"] = Value::String(request.clone());
        let (sender, receiver) = mpsc::channel();
        control
            .waiters
            .lock()
            .map_err(|_| BridgeError::Poisoned)?
            .insert(request.clone(), sender);
        let result = (|| {
            self.send_session_rpc(id, command)?;
            let response = receiver
                .recv_timeout(Duration::from_secs(30))
                .map_err(|_| {
                    BridgeError::Invalid("会话请求超时，结果尚未确认；不会自动重试".into())
                })?;
            if response["success"] != true {
                return Err(BridgeError::Invalid(
                    response["error"]
                        .as_str()
                        .unwrap_or("Pi 拒绝会话请求")
                        .into(),
                ));
            }
            Ok(response["data"].clone())
        })();
        control
            .waiters
            .lock()
            .map_err(|_| BridgeError::Poisoned)?
            .remove(&request);
        result
    }
    #[expect(
        clippy::too_many_lines,
        reason = "会话事务集中处理停止、校验、取消与不确定结果"
    )]
    pub(crate) fn change_chat_session(
        &self,
        id: &str,
        reference: Option<&str>,
        stop: bool,
    ) -> Result<SessionSnapshot, BridgeError> {
        let (control, project) = self.chat_control(id)?;
        let _operation = control
            .operation
            .try_lock()
            .map_err(|_| BridgeError::Invalid("已有会话操作正在执行".into()))?;
        control.changing.store(true, Ordering::Release);
        let epoch = control.epoch.fetch_add(1, Ordering::AcqRel) + 1;
        let _reset = Reset(&control.changing);
        let rpc = |command| self.session_rpc(id, &control, command);
        let was_blocked = control.blocked.load(Ordering::Acquire);
        let before = rpc(json!({"type":"get_state"}))?;
        let target = reference
            .map(|reference| {
                control
                    .index
                    .lock()
                    .map_err(|_| BridgeError::Poisoned)?
                    .resolve(reference, &project, &control.storage()?)
                    .map_err(|e| BridgeError::Invalid(format!("目标会话不可用，请刷新列表：{e}")))
            })
            .transpose()?;
        let same = target.as_ref().is_some_and(|target| {
            before["sessionFile"]
                .as_str()
                .and_then(|p| std::path::Path::new(p).canonicalize().ok())
                .as_ref()
                == Some(target)
        });
        if !same {
            let busy = |state: &Value| {
                state["isStreaming"] == true
                    || state["isCompacting"] == true
                    || state["pendingMessageCount"].as_u64().unwrap_or(0) > 0
                    || control.retrying.load(Ordering::Acquire)
            };
            if busy(&before) {
                if !stop {
                    return Err(BridgeError::Invalid(
                        "Pi 正在工作，请确认停止后再切换".into(),
                    ));
                }
                rpc(json!({"type":"clear_queue"}))?;
                rpc(json!({"type":"abort_retry"}))?;
                rpc(json!({"type":"abort"}))?;
                let deadline = Instant::now() + Duration::from_secs(10);
                loop {
                    let state = rpc(json!({"type":"get_state"}))?;
                    if !busy(&state) {
                        break;
                    }
                    if Instant::now() >= deadline {
                        return Err(BridgeError::Invalid("未确认 Pi 空闲，未切换会话".into()));
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
            // 停止任务可能耗时，提交前再次确认引用没有被移动或替换。
            if let Some(reference) = reference {
                control
                    .index
                    .lock()
                    .map_err(|_| BridgeError::Poisoned)?
                    .resolve(reference, &project, &control.storage()?)
                    .map_err(|e| {
                        BridgeError::Invalid(format!("目标会话不可用，请刷新列表：{e}"))
                    })?;
            }
            // 操作发出以后，任何不确定结果都阻止继续向旧界面发送。
            control.blocked.store(true, Ordering::Release);
            let command = target.map_or_else(
                || json!({"type":"new_session"}),
                |target| json!({"type":"switch_session","sessionPath":target}),
            );
            match rpc(command) {
                Ok(data) if data["cancelled"] == true => {
                    let state = rpc(json!({"type":"get_state"}))?;
                    let messages = rpc(json!({"type":"get_messages"}));
                    control
                        .blocked
                        .store(was_blocked || messages.is_err(), Ordering::Release);
                    let error = messages.as_ref().err().map(ToString::to_string);
                    return Ok(SessionSnapshot {
                        epoch,
                        cancelled: true,
                        state,
                        messages: messages.ok().map(|v| v["messages"].clone()),
                        error,
                    });
                }
                Ok(_) => {}
                Err(error) => {
                    // 超时不重发；重新确认当前会话并返回权威快照。
                    let state = rpc(json!({"type":"get_state"}))?;
                    let messages = rpc(json!({"type":"get_messages"}));
                    // 即便查询成功，也不能证明超时操作不会稍后完成。
                    // 保留阻塞状态，用户必须显式恢复；绝不再次发送 new_session。
                    let _ = messages;
                    return Ok(SessionSnapshot {
                        epoch,
                        cancelled: false,
                        state,
                        messages: None,
                        error: Some(error.to_string()),
                    });
                }
            }
        }
        let state = rpc(json!({"type":"get_state"}))?;
        let messages = rpc(json!({"type":"get_messages"}));
        control.blocked.store(messages.is_err(), Ordering::Release);
        let error = messages.as_ref().err().map(ToString::to_string);
        Ok(SessionSnapshot {
            epoch,
            cancelled: false,
            state,
            messages: messages.ok().map(|v| v["messages"].clone()),
            error,
        })
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::chat_protocol::ChatCommand;
    use std::{fs, os::unix::fs::PermissionsExt, process::Command, sync::Arc};
    use tauri::ipc::Channel;

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "隔离子进程夹具覆盖完整的 IPC 操作序列"
    )]
    fn operations_are_scoped_serialized_and_cancel_safe() {
        if std::env::var_os("LURE_SESSION_TEST_CHILD").is_none() {
            let root = tempfile::tempdir().unwrap();
            let executable = root.path().join("pi-fixture");
            fs::write(&executable, r#"#!/usr/bin/python3
import os, sys, json
root = os.getcwd()
storage = os.path.join(root, "custom")
os.makedirs(storage, exist_ok=True)
current = os.path.join(storage, "first.jsonl")
serial = 0
def create(path, sid):
    with open(path, "w") as f:
        f.write(json.dumps(dict(type="session", version=3, id=sid, cwd=root, timestamp="2026-01-01"))+"\n")
def emit(record):
    print(json.dumps(record), flush=True)
create(current, "first")
create(os.path.join(storage, "target.jsonl"), "target")
for line in sys.stdin:
    q = json.loads(line)
    kind = q["type"]
    data = {}
    success = True
    if kind == "get_state":
        data = dict(sessionFile=current, sessionId=os.path.basename(current), isStreaming=os.path.exists("busy"), isCompacting=False, pendingMessageCount=0)
    elif kind == "get_messages":
        success = not os.path.exists("fail-messages")
        data = dict(messages=[dict(role="user",content=os.path.basename(current))])
    elif kind in ("new_session","switch_session"):
        with open("operations", "a") as f: f.write(kind+"\n")
        emit(dict(type="extension_ui_request",id="confirm",method="confirm",title="确认切换"))
        answer = json.loads(sys.stdin.readline())
        if answer.get("confirmed") is not True:
            data = dict(cancelled=True)
        else:
            serial += 1
            current = q.get("sessionPath", os.path.join(storage, str(serial)+".jsonl"))
            if not os.path.exists(current): create(current, str(serial))
            data = dict(cancelled=False)
    elif kind == "abort" and os.path.exists("busy"):
        os.rename("busy","stopped")
    emit(dict(type="response",id=q["id"],command=kind,success=success,data=data,error="模拟恢复失败"))
"#).unwrap();
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
            let output = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "chat_sessions::tests::operations_are_scoped_serialized_and_cancel_safe",
                    "--nocapture",
                ])
                .env("LURE_SESSION_TEST_CHILD", "1")
                .env("LURE_PI_PATH", executable)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let desktop = Arc::new(Desktop::new().unwrap());
        let (sender, events) = mpsc::channel();
        desktop
            .start_chat(
                "chat".into(),
                root.path(),
                Channel::new(move |body| {
                    sender.send(body.deserialize::<Value>().unwrap()).unwrap();
                    Ok(())
                }),
            )
            .unwrap();
        assert!(desktop.list_chat_sessions("chat").is_err());
        while events.recv_timeout(Duration::from_secs(15)).unwrap()["kind"] != "started" {}
        desktop
            .send_chat(
                "chat",
                ChatCommand::GetState {
                    id: "initial".into(),
                },
            )
            .unwrap();
        while events.recv_timeout(Duration::from_secs(15)).unwrap()["kind"] != "rpc" {}
        let list = desktop.list_chat_sessions("chat").unwrap();
        assert_eq!(list.sessions.len(), 2);
        let target = list
            .sessions
            .iter()
            .find(|s| s.id == "target")
            .unwrap()
            .reference
            .clone();
        let current = list.current_reference.unwrap();
        let initial = desktop
            .change_chat_session("chat", Some(&current), false)
            .unwrap();
        assert!(initial.messages.is_some());
        assert!(!root.path().join("operations").exists());
        let change = |reference: Option<String>, confirmed: bool, stop| {
            let worker = desktop.clone();
            let task = std::thread::spawn(move || {
                worker.change_chat_session("chat", reference.as_deref(), stop)
            });
            loop {
                let event = events.recv_timeout(Duration::from_secs(15)).unwrap();
                if event["record"]["type"] == "extension_ui_request" {
                    break;
                }
            }
            assert!(desktop.change_chat_session("chat", None, false).is_err());
            assert!(
                desktop
                    .send_chat(
                        "chat",
                        ChatCommand::Prompt {
                            id: "blocked".into(),
                            message: "不能发送".into()
                        }
                    )
                    .is_err()
            );
            desktop
                .send_chat(
                    "chat",
                    ChatCommand::ExtensionUiResponse {
                        id: "confirm".into(),
                        value: None,
                        confirmed: Some(confirmed),
                        cancelled: None,
                    },
                )
                .unwrap();
            task.join().unwrap().unwrap()
        };
        let cancelled = change(Some(target.clone()), false, false);
        assert!(cancelled.cancelled);
        assert_eq!(cancelled.state["sessionId"], "first.jsonl");
        fs::write(root.path().join("busy"), "").unwrap();
        assert!(
            desktop
                .change_chat_session("chat", Some(&target), false)
                .is_err()
        );
        let switched = change(Some(target.clone()), true, true);
        assert_eq!(switched.state["sessionId"], "target.jsonl");
        assert!(root.path().join("stopped").exists());
        fs::write(root.path().join("fail-messages"), "").unwrap();
        let failed = change(None, true, false);
        assert!(failed.messages.is_none());
        assert!(failed.error.is_some());
        assert!(
            desktop
                .send_chat(
                    "chat",
                    ChatCommand::Prompt {
                        id: "blocked".into(),
                        message: "不能发送".into()
                    }
                )
                .is_err()
        );
        // 目标在列表生成后迁移，不能根据旧引用恢复。
        fs::rename(
            root.path().join("custom/target.jsonl"),
            root.path().join("moved.jsonl"),
        )
        .unwrap();
        assert!(
            desktop
                .change_chat_session("chat", Some(&target), false)
                .is_err()
        );
        desktop.stop("chat").unwrap();
    }
}
