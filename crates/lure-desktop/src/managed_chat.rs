//! 按 Pi 会话管理启动、工作状态、展示订阅与确认回收。
mod quota_status;

use crate::{
    bridge::BridgeError,
    chat_protocol::{ChatCommand, ChatEvent},
    display,
};
use lure_pi_runtime::{PiRun, PiRuntime, RunEvent, RunEventKind, RunEventSink, SessionTarget};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, Weak},
    time::{Duration, Instant},
};

const IDLE: Duration = Duration::from_secs(30);
const DEADLINE: Duration = Duration::from_secs(30);
const LIMIT: usize = 6;
const HANDSHAKE: &str = "lure:verify";
const FIRST_PROMPT: &str = "lure:first";
const PROBE: &str = "lure:work";

fn invalid(message: impl Into<String>) -> BridgeError {
    BridgeError::Invalid(message.into())
}

fn model_setting(kind: &str) -> bool {
    matches!(kind, "set_model" | "set_thinking_level")
}

fn submits_message(kind: &str) -> bool {
    matches!(kind, "prompt" | "steer")
}

#[derive(Default)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "模型生成、压缩和重试可独立重叠"
)]
struct Work {
    known: bool,
    agent: bool,
    compacting: bool,
    retrying: bool,
    queued: u64,
    tools: std::collections::HashSet<String>,
    idle: Option<Instant>,
}
impl Work {
    fn busy(&self) -> bool {
        !self.known
            || self.agent
            || self.compacting
            || self.retrying
            || self.queued > 0
            || !self.tools.is_empty()
    }
    fn update(&mut self, now: Instant, waiting: bool, activity: bool) {
        if self.busy() || waiting {
            self.idle = None;
        } else if activity || self.idle.is_none() {
            self.idle = Some(now);
        }
    }
    fn expired(&self, now: Instant) -> bool {
        self.idle
            .is_some_and(|since| now.saturating_duration_since(since) >= IDLE)
    }
    fn state(&mut self, data: &Value) -> bool {
        let Some(agent) = data["isStreaming"].as_bool() else {
            return false;
        };
        let Some(compacting) = data["isCompacting"].as_bool() else {
            return false;
        };
        let Some(queued) = data["pendingMessageCount"].as_u64() else {
            return false;
        };
        self.known = true;
        self.agent = agent;
        self.compacting = compacting;
        self.queued = queued;
        true
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Stop {
    Manual,
    Idle,
    Fault,
    Exit,
}
#[derive(Clone)]
struct FirstPrompt {
    draft: String,
    submission: crate::drafts::Submission,
    store: Arc<crate::drafts::Drafts>,
    storage: PathBuf,
    reported: Option<PathBuf>,
    queued: bool,
    checked: Instant,
}
impl FirstPrompt {
    fn confirm(&self, project: &Path) -> std::io::Result<Option<SessionTarget>> {
        let Some(path) = &self.reported else {
            return Ok(None);
        };
        lure_pi_runtime::confirm_first_prompt(
            project,
            &self.storage,
            path,
            &self.submission.pi_id,
            &self.submission.prompt,
        )
    }
}
struct Run {
    process: PiRun,
    project: PathBuf,
    reference: String,
    title: String,
    target: Option<SessionTarget>,
    first: Option<FirstPrompt>,
    created: Instant,
    ready: bool,
    stop: Option<Stop>,
    work: Work,
    codex_model: Option<String>,
    pending: HashMap<String, (String, Instant)>,
    probe: Option<Instant>,
    needs_probe: bool,
    control: VecDeque<Stamped>,
    fault: Option<String>,
}
// Pi 可能直到首次写入才创建默认存储目录；从最近存在的父目录核对范围。
fn canonical_pending(path: &Path) -> std::io::Result<PathBuf> {
    match path.canonicalize() {
        Ok(actual) => Ok(actual),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
                return Ok(canonical_pending(parent)?.join(name));
            }
            Err(error)
        }
        Err(error) => Err(error),
    }
}
impl Run {
    fn session_id(&self) -> &str {
        self.target.as_ref().map_or_else(
            || {
                self.first
                    .as_ref()
                    .map_or("", |first| first.submission.pi_id.as_str())
            },
            SessionTarget::id,
        )
    }
    fn first_handshake(&mut self, record: &Value) {
        let data = &record["data"];
        let Some(first) = self.first.as_mut() else {
            return;
        };
        let path = data["sessionFile"].as_str().map(PathBuf::from);
        let valid = path.as_ref().is_some_and(|path| {
            path.is_absolute()
                && path.extension().is_some_and(|ext| ext == "jsonl")
                && std::fs::symlink_metadata(path)
                    .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
                && path
                    .parent()
                    .and_then(|parent| canonical_pending(parent).ok())
                    .is_some_and(|parent| {
                        canonical_pending(&first.storage).is_ok_and(|storage| storage == parent)
                    })
        });
        if record["success"] != true
            || data["sessionId"] != first.submission.pi_id
            || !self.work.state(data)
            || self.work.busy()
            || data["messageCount"] != 0
            || !valid
        {
            self.fail("无法确认独立空会话，首条消息未发送".into());
            return;
        }
        first.reported = path;
        self.codex_model = codex_model(&data["model"]);
        match self
            .process
            .send_rpc(json!({"type":"prompt","id":FIRST_PROMPT,"message":first.submission.prompt}))
        {
            Ok(()) => {
                first.queued = true;
                self.work.known = false;
                self.pending
                    .insert(FIRST_PROMPT.into(), ("prompt".into(), Instant::now()));
            }
            Err(error) => self.fail(error.to_string()),
        }
    }
    fn stopping(&mut self, why: Stop) {
        if self.stop.is_none() {
            self.stop = Some(why);
            self.process.request_stop();
        }
    }
    fn fail(&mut self, message: String) {
        self.fault = Some(message);
        self.stopping(Stop::Fault);
    }
    fn push(&mut self, event: ChatEvent) {
        if self.control.len() >= 32 {
            self.fail("控制事件未能及时消费，连接已停止；已提交命令不可自动重发".into());
        } else {
            self.control.push_back(Stamped::new(event));
        }
    }
    #[expect(
        clippy::too_many_lines,
        reason = "同一 RPC 记录按顺序更新工作状态与命令回执"
    )]
    fn observes(&mut self, record: &Value) -> bool {
        let kind = record["type"].as_str().unwrap_or_default();
        match kind {
            "agent_start" => self.work.agent = true,
            "agent_end"
            | "agent_settled"
            | "auto_retry_end"
            | "auto_compaction_end"
            | "compaction_end" => {
                // 工作结束可能紧接队列、自动重试或压缩，先等权威状态。
                if kind == "auto_retry_end" {
                    self.work.retrying = false;
                }
                self.needs_probe = true;
                self.work.known = false;
            }
            "auto_retry_start" => self.work.retrying = true,
            "auto_compaction_start" | "compaction_start" => self.work.compacting = true,
            "tool_execution_start" => {
                if self.work.tools.len() >= 128
                    || record["toolCallId"]
                        .as_str()
                        .is_none_or(|id| id.len() > 512)
                {
                    self.fail("工具工作状态超限，无法确认连接状态".into());
                } else if let Some(id) = record["toolCallId"].as_str() {
                    self.work.tools.insert(id.to_owned());
                }
            }
            "tool_execution_end" => {
                if let Some(id) = record["toolCallId"].as_str() {
                    self.work.tools.remove(id);
                }
            }
            "extension_ui_request" => {
                // 可写隔离模式不启用扩展。非预期交互不得自动应答。
                self.fail("Pi 发出未预期的扩展交互，无法保证会话隔离".into());
            }
            _ => {}
        }
        if kind != "response" {
            return false;
        }
        let id = record["id"].as_str().unwrap_or_default();
        let command = record["command"].as_str().unwrap_or_default();
        if id == HANDSHAKE && self.first.is_some() {
            self.first_handshake(record);
            return true;
        }
        if id == FIRST_PROMPT && self.first.is_some() {
            self.pending.remove(id);
            if command != "prompt" || record["success"] != true {
                self.fail("Pi 首次提交没有给出成功回执，请核对是否已保存".into());
            }
            return true;
        }
        if command == "get_state" && record["success"] == true {
            let data = &record["data"];
            let reported = data["sessionFile"]
                .as_str()
                .and_then(|path| Path::new(path).canonicalize().ok());
            if data["sessionId"] != self.session_id()
                || reported.as_deref() != self.target.as_ref().map(SessionTarget::path)
                || !self.work.state(data)
            {
                self.fail("Pi 实际会话身份或工作状态与恢复目标不符".into());
                return true;
            }
            if let Some(name) = data["sessionName"]
                .as_str()
                .map(str::trim)
                .filter(|name| !name.is_empty())
            {
                self.title = name.chars().take(160).collect();
            }
            self.codex_model = codex_model(&data["model"]);
        }
        if id == HANDSHAKE {
            if command != "get_state"
                || record["success"] != true
                || self
                    .target
                    .as_ref()
                    .is_none_or(|target| target.verify(&self.project).is_err())
            {
                self.fail("无法确认 Pi 打开了原会话文件".into());
            } else {
                self.ready = true;
                self.push(ChatEvent::Started);
            }
            return true;
        }
        if id == PROBE {
            self.probe = None;
            if record["success"] != true {
                self.work.known = false;
            }
            return true;
        }
        let Some((expected, _)) = self.pending.remove(id) else {
            return true;
        };
        if expected != command {
            self.fail("Pi 回执与已提交的命令不符，状态未确认".into());
            return true;
        }
        if command == "steer" && record["success"] == true {
            self.work.queued = self.work.queued.max(1);
            self.needs_probe = true;
        }
        if command == "prompt" {
            self.needs_probe = true;
        }
        if command == "set_model" && record["success"] == true {
            self.codex_model = codex_model(&record["data"]);
        }
        false
    }
    fn tick(&mut self, now: Instant) {
        if self.stop.is_some() {
            return;
        }
        if !self.ready
            && self.first.as_ref().is_none_or(|first| !first.queued)
            && now.duration_since(self.created) >= DEADLINE
        {
            self.fail("恢复 Pi 会话超时".into());
            return;
        }
        if let Some((command, _)) = self.pending.values().find(|(kind, at)| {
            kind != "get_messages"
                && kind != "prompt"
                && now.saturating_duration_since(*at) >= DEADLINE
        }) {
            self.fail(format!("Pi 命令 {command} 响应超时，状态未确认"));
            return;
        }
        if self
            .probe
            .is_some_and(|at| now.duration_since(at) >= DEADLINE)
        {
            self.work.known = false;
            self.probe = None;
            self.push(ChatEvent::Error {
                message: "无法确认 Pi 工作状态；可显式停止连接".into(),
            });
        }
        if self.needs_probe && self.probe.is_none() && self.ready {
            self.needs_probe = false;
            if self
                .process
                .send_rpc(json!({"id": PROBE, "type":"get_state"}))
                .is_ok()
            {
                self.probe = Some(now);
            }
        }
        self.refresh_idle(now, false);
    }
    fn refresh_idle(&mut self, now: Instant, activity: bool) {
        self.work.update(
            now,
            !self.ready
                || self.pending.values().any(|(kind, _)| kind != "get_state")
                || self.probe.is_some()
                || self.needs_probe,
            activity,
        );
    }
}

fn codex_model(model: &Value) -> Option<String> {
    (model["provider"] == "openai-codex")
        .then(|| model["id"].as_str())
        .flatten()
        .filter(|id| !id.is_empty() && id.len() <= 256)
        .map(str::to_owned)
}

struct Stamped(u64, ChatEvent);
impl Stamped {
    fn new(event: ChatEvent) -> Self {
        Self(Self::next(), event)
    }
    fn next() -> u64 {
        use std::sync::atomic::{AtomicU64, Ordering};
        static SEQUENCE: AtomicU64 = AtomicU64::new(0);
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    }
}

#[derive(Default)]
struct Registry {
    runs: HashMap<String, Run>,
    closed: VecDeque<(String, Stamped)>,
    view: Option<(String, u64)>,
    quota: quota_status::QuotaStatus,
    // 每实例只发出一个正文查询；视图切走也等旧响应排空。
    snapshot: Option<(String, String, u64, Instant)>,
    display: VecDeque<(Stamped, usize)>,
    display_bytes: usize,
    gap: bool,
    intents: HashMap<u64, PathBuf>,
    next_intent: u64,
    closing_projects: std::collections::HashSet<PathBuf>,
    closing: bool,
}
impl Registry {
    fn quota_uses_last_slot(&self) -> bool {
        self.runs.len() == LIMIT - 1 && self.quota.pending(None, None)
    }
    fn quota_view(&self) -> Option<quota_status::View> {
        let (owner, generation) = self.view.as_ref()?;
        let run = self.runs.get(owner)?;
        if self.closing || !run.ready || run.stop.is_some() {
            return None;
        }
        Some(quota_status::View {
            owner: owner.clone(),
            generation: *generation,
            project: run.project.clone(),
            model: run.codex_model.clone()?,
        })
    }
    fn clear_display(&mut self) {
        self.display.clear();
        self.display_bytes = 0;
        self.gap = false;
    }
    fn display(&mut self, mut record: Value, generation: u64) {
        if self.gap {
            return;
        }
        let sequence = Stamped::next();
        if let Some((Stamped(previous, ChatEvent::Rpc { record: old, epoch }), bytes)) =
            self.display.back()
            && previous.checked_add(1) == Some(sequence)
            && *epoch == generation
            && merge_update(old, &mut record)
        {
            self.display_bytes -= *bytes;
            self.display.pop_back();
        }
        let bytes =
            serde_json::to_vec(&record).map_or(2 * display::WINDOW, |data| data.len() + 128);
        if self.display.len() == 32 || self.display_bytes + bytes > display::WINDOW {
            self.clear_display();
            self.gap = true;
        } else {
            self.display.push_back((
                Stamped(
                    sequence,
                    ChatEvent::Rpc {
                        record,
                        epoch: generation,
                    },
                ),
                bytes,
            ));
            self.display_bytes += bytes;
        }
    }
}
fn merge_update(previous: &Value, next: &mut Value) -> bool {
    if previous["type"] != next["type"] {
        return false;
    }
    if next["type"] == "tool_execution_update" {
        return previous["toolCallId"].is_string() && previous["toolCallId"] == next["toolCallId"];
    }
    if next["type"] != "message_update" {
        return false;
    }
    let a = &previous["assistantMessageEvent"];
    let b = &mut next["assistantMessageEvent"];
    if a["type"] != b["type"]
        || a["contentIndex"] != b["contentIndex"]
        || !matches!(b["type"].as_str(), Some("text_delta" | "thinking_delta"))
    {
        return false;
    }
    let (Some(prefix), Some(suffix)) = (a["delta"].as_str(), b["delta"].as_str()) else {
        return false;
    };
    if prefix.len() + suffix.len() > 32 * 1024 {
        return false;
    }
    b["delta"] = Value::String(format!("{prefix}{suffix}"));
    true
}
type Shared = (Mutex<Registry>, Condvar);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ActiveRun {
    id: String,
    project: PathBuf,
    busy: bool,
    ready: bool,
    reference: String,
    title: String,
    is_draft: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Poll {
    active: Vec<ActiveRun>,
    snapshot_busy: bool,
    quota_status: Option<String>,
    events: Vec<(String, ChatEvent)>,
}

pub(crate) struct OpenIntent {
    id: u64,
    shared: Weak<Shared>,
}
impl Drop for OpenIntent {
    fn drop(&mut self) {
        if let Some(shared) = self.shared.upgrade()
            && let Ok(mut registry) = shared.0.lock()
        {
            registry.intents.remove(&self.id);
        }
    }
}

pub(crate) struct ManagedChats {
    shared: Arc<Shared>,
}
impl ManagedChats {
    #[expect(
        clippy::too_many_lines,
        reason = "后台单一时钟按运行代次确认落盘与回收"
    )]
    pub(crate) fn new() -> Result<Self, BridgeError> {
        let shared = Arc::new((Mutex::new(Registry::default()), Condvar::new()));
        let weak = Arc::downgrade(&shared);
        std::thread::Builder::new()
            .name("lure-idle".into())
            .spawn(move || {
                loop {
                    std::thread::sleep(Duration::from_millis(100));
                    let Some(shared) = weak.upgrade() else {
                        break;
                    };
                    let now = Instant::now();
                    let Ok(mut registry) = shared.0.lock() else {
                        break;
                    };
                    if let Some((id, _, _, started)) = registry.snapshot.as_ref()
                        && now.duration_since(*started) >= DEADLINE
                    {
                        let id = id.clone();
                        if let Some(run) = registry.runs.get_mut(&id) {
                            run.fail("Pi 正文请求超时；旧响应在回收前不会重试".into());
                        }
                        registry.snapshot = None;
                    }
                    registry.quota.expire(now);
                    let mut due = Vec::new();
                    let mut confirming = Vec::new();
                    for (id, run) in &mut registry.runs {
                        run.tick(now);
                        if run.stop.is_some() {
                            continue;
                        }
                        if let Some(first) = &mut run.first
                            && first.queued
                            && now.duration_since(first.checked) >= Duration::from_millis(400)
                        {
                            first.checked = now;
                            confirming.push((id.clone(), first.clone(), run.project.clone()));
                        }
                        if run.work.expired(now)
                            && let Some(target) = &run.target
                        {
                            due.push((id.clone(), target.clone(), run.project.clone()));
                        }
                    }
                    drop(registry);
                    for (id, first, project) in confirming {
                        match first.confirm(&project) {
                            Ok(None) => {}
                            checked => {
                                let Ok(mut registry) = shared.0.lock() else {
                                    break;
                                };
                                if let Some(run) = registry.runs.get_mut(&id)
                                    && run.stop.is_none()
                                    && run.first.is_some()
                                {
                                    match checked {
                                        Ok(Some(target)) => {
                                            if let Err(error) = first.store.finish(
                                                &first.draft,
                                                &first.submission,
                                                true,
                                            ) {
                                                run.fail(format!(
                                                    "已保存 Pi 会话，但草稿确认失败：{error}"
                                                ));
                                                continue;
                                            }
                                            run.reference = target.reference();
                                            run.target = Some(target);
                                            run.first = None;
                                            run.ready = true;
                                            run.needs_probe = true;
                                        }
                                        Err(error) => {
                                            run.fail(format!("无法确认首次会话保存：{error}"));
                                        }
                                        Ok(None) => {}
                                    }
                                }
                            }
                        }
                    }
                    for (id, target, project) in due {
                        let recovery = target.verify(&project);
                        let Ok(mut registry) = shared.0.lock() else {
                            break;
                        };
                        if let Some(run) = registry.runs.get_mut(&id)
                            && run.stop.is_none()
                            && run.work.expired(now)
                        {
                            match recovery {
                                Ok(()) => run.stopping(Stop::Idle),
                                Err(error) => run.fail(format!("保存的会话不可恢复：{error}")),
                            }
                        }
                    }
                }
            })
            .map_err(|error| invalid(error.to_string()))?;
        Ok(Self { shared })
    }
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Registry>, BridgeError> {
        self.shared.0.lock().map_err(|_| BridgeError::Poisoned)
    }
    pub(crate) fn prepare_open(&self, project: &Path) -> Result<OpenIntent, BridgeError> {
        let mut registry = self.lock()?;
        if registry.closing || registry.closing_projects.contains(project) {
            return Err(invalid("项目或应用正在关闭"));
        }
        if registry.intents.len() >= LIMIT * 2 {
            return Err(invalid("正在定位的会话过多，请稍后重试"));
        }
        registry.next_intent = registry
            .next_intent
            .checked_add(1)
            .ok_or_else(|| invalid("启动操作标识已用尽"))?;
        let id = registry.next_intent;
        registry.intents.insert(id, project.to_owned());
        Ok(OpenIntent {
            id,
            shared: Arc::downgrade(&self.shared),
        })
    }
    pub(crate) fn open(
        &self,
        runtime: &PiRuntime,
        intent: &OpenIntent,
        project: PathBuf,
        reference: String,
        target: SessionTarget,
    ) -> Result<String, BridgeError> {
        // 只投影一段可选标题；不持锁读文件，读取失败也不影响会话恢复。
        let title = target.display_title(&project).unwrap_or_default();
        let mut registry = self.lock()?;
        loop {
            if registry.closing || registry.intents.get(&intent.id) != Some(&project) {
                return Err(invalid("启动已取消：项目或应用已关闭"));
            }
            if let Some((id, run)) = registry
                .runs
                .iter()
                .find(|(_, run)| run.project == project && run.session_id() == target.id())
            {
                if run.stop.is_none() {
                    if run.reference != reference {
                        return Err(invalid("该会话的文件身份已改变"));
                    }
                    return Ok(id.clone());
                }
                let id = id.clone();
                registry = self.wait(registry, |registry| registry.runs.contains_key(&id))?;
                continue;
            }
            if registry.runs.len() >= LIMIT || registry.closed.len() > 256 {
                return Err(invalid("Pi 连接已达上限（6 个），请关闭一个会话后重试"));
            }
            if !registry.quota_uses_last_slot() {
                break;
            }
            registry = self.reclaim_quota_slot(registry)?;
        }
        let sink = Arc::new(Sink(Arc::downgrade(&self.shared)));
        let run = runtime.restore_rpc(project.clone(), target.clone(), sink)?;
        let id = run.id().to_string();
        registry.runs.insert(
            id.clone(),
            Run {
                process: run,
                project,
                target: Some(target),
                first: None,
                reference,
                title,
                created: Instant::now(),
                ready: false,
                stop: None,
                work: Work::default(),
                codex_model: None,
                pending: HashMap::new(),
                probe: None,
                needs_probe: false,
                control: VecDeque::new(),
                fault: None,
            },
        );
        Ok(id)
    }
    pub(crate) fn draft_in_progress(&self, draft: &str) -> Result<bool, BridgeError> {
        Ok(self
            .lock()?
            .runs
            .values()
            .any(|run| run.first.as_ref().is_some_and(|first| first.draft == draft)))
    }
    #[expect(
        clippy::too_many_arguments,
        reason = "启动同时携带项目范围、许可及首次提交"
    )]
    pub(crate) fn start_draft(
        &self,
        runtime: &PiRuntime,
        intent: &OpenIntent,
        project: PathBuf,
        storage: PathBuf,
        draft: &str,
        submission: &crate::drafts::Submission,
        store: Arc<crate::drafts::Drafts>,
    ) -> Result<(), BridgeError> {
        let mut registry = self.lock()?;
        loop {
            if registry.closing || registry.intents.get(&intent.id) != Some(&project) {
                return Err(invalid("启动已取消：项目或应用已关闭"));
            }
            if registry.runs.len() >= LIMIT || registry.closed.len() > 256 {
                return Err(invalid("Pi 连接已达上限"));
            }
            if registry.runs.values().any(|run| {
                run.project == project
                    && (run.session_id() == submission.pi_id
                        || run.first.as_ref().is_some_and(|first| first.draft == draft))
            }) {
                return Err(invalid("草稿已在启动中"));
            }
            if !registry.quota_uses_last_slot() {
                break;
            }
            registry = self.reclaim_quota_slot(registry)?;
        }
        let sink = Arc::new(Sink(Arc::downgrade(&self.shared)));
        let now = Instant::now();
        let process = runtime.create_rpc(
            project.clone(),
            submission.pi_id.clone(),
            storage.clone(),
            sink,
        )?;
        registry.runs.insert(
            process.id().to_string(),
            Run {
                process,
                project,
                reference: draft.to_owned(),
                title: submission.title.clone(),
                target: None,
                first: Some(FirstPrompt {
                    draft: draft.to_owned(),
                    submission: submission.clone(),
                    store,
                    storage,
                    reported: None,
                    queued: false,
                    checked: now,
                }),
                created: now,
                ready: false,
                stop: None,
                work: Work::default(),
                codex_model: None,
                pending: HashMap::new(),
                probe: None,
                needs_probe: false,
                control: VecDeque::new(),
                fault: None,
            },
        );
        Ok(())
    }
    pub(crate) fn send_at(
        &self,
        id: &str,
        command: ChatCommand,
        generation: Option<u64>,
        accepted_at: Instant,
    ) -> Result<(), BridgeError> {
        let record = command.into_record()?;
        let request = record["id"].as_str().unwrap_or_default().to_owned();
        let kind = record["type"].as_str().unwrap_or_default().to_owned();
        if request.starts_with("lure:") || kind == "extension_ui_response" {
            return Err(invalid("无效的会话命令"));
        }
        if kind == "prompt"
            && record["message"]
                .as_str()
                .is_some_and(|message| message.trim_start().starts_with('/'))
        {
            return Err(invalid("隔离会话不执行可能改变 Pi 会话身份的斜杠命令"));
        }
        // 文件核对在注册表锁外进行；随后按同一 RunId 重新检查是否开始回收。
        if submits_message(&kind) || model_setting(&kind) {
            let (target, project) = {
                let registry = self.lock()?;
                let run = registry
                    .runs
                    .get(id)
                    .ok_or_else(|| invalid("LURE_NO_WRITE: 会话连接不再存活"))?;
                (
                    run.target
                        .clone()
                        .ok_or_else(|| invalid("首次会话尚未确认落盘"))?,
                    run.project.clone(),
                )
            };
            if let Err(error) = target.verify(&project) {
                if let Some(run) = self.lock()?.runs.get_mut(id) {
                    run.fail(format!("原会话文件失效：{error}"));
                }
                return Err(invalid("原会话文件已失效，命令未写入"));
            }
        }
        let mut registry = self.lock()?;
        if accepted_at.elapsed() >= Duration::from_secs(28) {
            return Err(invalid("首次提交已超过期限，未写入 Pi"));
        }
        let snapshot = if kind == "get_messages" {
            let generation = generation.ok_or_else(|| invalid("正文订阅已失效"))?;
            if !registry
                .view
                .as_ref()
                .is_some_and(|(view, epoch)| view == id && *epoch == generation)
            {
                return Err(invalid("正文订阅已失效"));
            }
            if registry.snapshot.is_some() {
                return Err(invalid("上一份正文正在排空，请稍后重试"));
            }
            Some((id.to_owned(), request.clone(), generation, Instant::now()))
        } else {
            None
        };
        if registry.closing {
            return Err(invalid("应用正在关闭"));
        }
        let run = registry
            .runs
            .get_mut(id)
            .ok_or_else(|| invalid("LURE_NO_WRITE: 会话连接已关闭或休眠"))?;
        if !run.ready || run.stop.is_some() {
            return Err(invalid(if run.stop == Some(Stop::Idle) {
                "LURE_NO_WRITE: Pi 正在空闲回收"
            } else {
                "Pi 尚未就绪或正在回收"
            }));
        }
        if run.pending.len() >= 16 || run.pending.contains_key(&request) {
            return Err(invalid("待确认命令过多或标识重复"));
        }
        let pending_setting = run.pending.values().any(|(kind, _)| model_setting(kind));
        if model_setting(&kind)
            && (run.work.busy()
                || pending_setting
                || run.pending.values().any(|(kind, _)| submits_message(kind)))
        {
            return Err(invalid("请等待 Pi 空闲后再切换模型或推理强度"));
        }
        if submits_message(&kind) {
            if pending_setting {
                return Err(invalid("正在切换模型或推理强度，消息未写入"));
            }
            if !run.work.known {
                run.needs_probe = true;
                return Err(invalid("正在确认 Pi 工作状态，消息未写入，请稍后重试"));
            }
        }
        run.process.send_rpc(record)?;
        if kind == "prompt" {
            run.work.known = false;
        }
        run.pending.insert(request, (kind, Instant::now()));
        run.refresh_idle(Instant::now(), false);
        if snapshot.is_some() {
            registry.snapshot = snapshot;
        }
        Ok(())
    }
    pub(crate) fn touch(&self, id: &str) -> Result<(), BridgeError> {
        let mut registry = self.lock()?;
        if let Some(run) = registry.runs.get_mut(id)
            && run.stop.is_none()
        {
            run.refresh_idle(Instant::now(), true);
        }
        Ok(())
    }
    #[cfg(all(test, unix))]
    pub(crate) fn test_terminal_messages(&self, runtime: &PiRuntime) -> Vec<String> {
        self.poll(runtime, None)
            .unwrap()
            .events
            .into_iter()
            .filter_map(|(_, event)| match event {
                ChatEvent::Error { message } => Some(message),
                _ => None,
            })
            .collect()
    }
    pub(crate) fn poll(
        &self,
        runtime: &PiRuntime,
        view: Option<(String, u64)>,
    ) -> Result<Poll, BridgeError> {
        let mut registry = self.lock()?;
        if registry.view != view {
            registry.view = view;
            registry.clear_display();
        }
        let quota_view = registry.quota_view();
        registry.quota.set_view(quota_view);
        if registry.runs.len() < LIMIT && registry.intents.is_empty() {
            registry.quota.start(|view| {
                let sink = Arc::new(Sink(Arc::downgrade(&self.shared)));
                runtime
                    .start_codex_quota(view.project.clone(), view.model.clone(), sink)
                    .ok()
            });
        }
        let mut events = registry.closed.drain(..).collect::<Vec<_>>();
        let mut active = Vec::new();
        for (id, run) in &mut registry.runs {
            events.extend(run.control.drain(..).map(|event| (id.clone(), event)));
            active.push(ActiveRun {
                id: id.clone(),
                project: run.project.clone(),
                busy: run.stop.is_none() && (run.first.is_some() || (run.ready && run.work.busy())),
                ready: run.ready && run.stop.is_none(),
                reference: run.reference.clone(),
                title: run.title.clone(),
                is_draft: run.first.is_some(),
            });
        }
        if let Some((view, _)) = registry.view.clone() {
            events.extend(
                registry
                    .display
                    .drain(..)
                    .map(|(event, _)| (view.clone(), event)),
            );
            if registry.gap {
                events.push((
                    view,
                    Stamped::new(ChatEvent::Warning {
                        message: "展示更新有缺段，请重新同步当前会话".into(),
                    }),
                ));
            }
        }
        registry.clear_display();
        active.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(Poll {
            active,
            events: {
                events.sort_unstable_by_key(|(_, event)| event.0);
                events
                    .into_iter()
                    .map(|(id, event)| (id, event.1))
                    .collect()
            },
            snapshot_busy: registry.snapshot.is_some(),
            quota_status: registry.quota.text().map(str::to_owned),
        })
    }
    fn reclaim_quota_slot<'a>(
        &self,
        mut registry: std::sync::MutexGuard<'a, Registry>,
    ) -> Result<std::sync::MutexGuard<'a, Registry>, BridgeError> {
        // 对话优先使用进程名额，辅助查询也必须确认回收后才能让出名额。
        registry.quota.yield_slot();
        self.wait(registry, |registry| registry.quota.pending(None, None))
    }
    fn wait<'a>(
        &self,
        guard: std::sync::MutexGuard<'a, Registry>,
        pending: impl Fn(&mut Registry) -> bool,
    ) -> Result<std::sync::MutexGuard<'a, Registry>, BridgeError> {
        let (mut guard, _) = self
            .shared
            .1
            .wait_timeout_while(guard, Duration::from_secs(5), &pending)
            .map_err(|_| BridgeError::Poisoned)?;
        if pending(&mut guard) {
            let ids = guard
                .runs
                .iter()
                .filter(|(_, run)| run.stop.is_some())
                .map(|(_, run)| run.session_id())
                .chain(guard.quota.reaping().then_some("订阅额度查询"))
                .collect::<Vec<_>>()
                .join("、");
            return Err(invalid(format!("回收未确认：{ids}")));
        }
        Ok(guard)
    }
    pub(crate) fn close(
        &self,
        id: Option<&str>,
        project: Option<&Path>,
    ) -> Result<(), BridgeError> {
        let mut registry = self.lock()?;
        if let Some(project) = project {
            registry.closing_projects.insert(project.to_owned());
            registry.intents.retain(|_, pending| pending != project);
        }
        if id.is_none() && project.is_none() {
            registry.closing = true;
            registry.intents.clear();
        }
        let matches = |key: &str, run: &Run| {
            id.is_none_or(|id| id == key) && project.is_none_or(|p| p == run.project)
        };
        for (key, run) in &mut registry.runs {
            if matches(key, run) {
                run.stopping(Stop::Manual);
            }
        }
        if registry.quota.pending(id, project) {
            registry.quota.stop();
        }
        let result = self.wait(registry, |registry| {
            registry.runs.iter().any(|(key, run)| matches(key, run))
                || registry.quota.pending(id, project)
        });
        match result {
            Ok(mut registry) => {
                if let Some(project) = project {
                    registry.closing_projects.remove(project);
                }
                Ok(())
            }
            Err(error) => {
                if let Some(project) = project {
                    self.lock()?.closing_projects.remove(project);
                }
                Err(error)
            }
        }
    }
    pub(crate) fn apply_proxy(
        &self,
        runtime: &PiRuntime,
        enabled: bool,
    ) -> Result<(), BridgeError> {
        let mut registry = self.lock()?;
        if !registry.runs.is_empty() || registry.quota.pending(None, None) {
            return Err(invalid("请先等待所有 Pi 进程回收"));
        }
        runtime.set_proxy_enabled(enabled);
        registry.closing = false;
        Ok(())
    }
    pub(crate) fn quiesce(&self) -> bool {
        self.lock().map_or(true, |mut registry| {
            registry.closing = true;
            registry
                .runs
                .values()
                .any(|run| run.stop.is_none() && (run.work.busy() || !run.pending.is_empty()))
        })
    }
    pub(crate) fn resume(&self) {
        if let Ok(mut registry) = self.lock() {
            registry.closing = false;
        }
    }
}

struct Sink(Weak<Shared>);
impl RunEventSink for Sink {
    fn is_closed(&self) -> bool {
        self.0.strong_count() == 0
    }
    #[expect(
        clippy::too_many_lines,
        reason = "运行代次的控制状态和展示路由必须按同一事件顺序更新"
    )]
    fn send(&self, event: RunEvent) -> bool {
        let Some(shared) = self.0.upgrade() else {
            return false;
        };
        let Ok(mut registry) = shared.0.lock() else {
            return false;
        };
        let cleaned = matches!(event.kind, RunEventKind::Cleaned);
        if registry.quota.owns(event.run) {
            registry.quota.observe(event.kind);
            if cleaned {
                shared.1.notify_all();
            }
            return true;
        }
        let id = event.run.to_string();
        if cleaned {
            if let Some(mut run) = registry.runs.remove(&id) {
                if registry.quota.pending(Some(&id), None) {
                    registry.quota.stop();
                }
                if registry
                    .snapshot
                    .as_ref()
                    .is_some_and(|(key, _, _, _)| key == &id)
                {
                    registry.snapshot = None;
                }
                if registry.view.as_ref().is_some_and(|(key, _)| key == &id) {
                    registry.clear_display();
                }
                if let Some(first) = &run.first
                    && !first.queued
                {
                    let _ = first.store.finish(&first.draft, &first.submission, false);
                }
                let terminal = if let Some(message) = run.fault.take() {
                    ChatEvent::Error { message }
                } else if run.stop == Some(Stop::Idle) {
                    match run
                        .target
                        .as_ref()
                        .ok_or_else(|| std::io::Error::other("会话尚未持久化"))
                        .and_then(|target| target.verify(&run.project))
                    {
                        Ok(()) => ChatEvent::Sleeping,
                        Err(error) => ChatEvent::Error {
                            message: format!("原会话已不可恢复：{error}"),
                        },
                    }
                } else {
                    ChatEvent::Cleaned
                };
                registry
                    .closed
                    .extend(run.control.drain(..).map(|event| (id.clone(), event)));
                registry.closed.push_back((id, Stamped::new(terminal)));

                shared.1.notify_all();
            }
            return true;
        }
        let Some(run) = registry.runs.get_mut(&id) else {
            return false;
        };
        match event.kind {
            RunEventKind::Started => {
                if run.stop.is_none()
                    && let Err(error) = run
                        .process
                        .send_rpc(json!({"type":"get_state","id":HANDSHAKE}))
                {
                    run.fail(error.to_string());
                }
            }
            RunEventKind::StartFailed(error) | RunEventKind::IoFailed { error, .. } => {
                run.fail(error.to_string());
            }
            RunEventKind::StopFailed(error) => run.push(ChatEvent::Error {
                message: format!("资源回收未确认：{error:?}"),
            }),
            RunEventKind::Exited(status) => {
                if run.stop.is_none() {
                    run.push(ChatEvent::Exited {
                        code: status.exit_code,
                    });
                    run.stopping(Stop::Exit);
                }
            }
            RunEventKind::Rpc(mut record) if run.stop.is_none() => {
                let consumed = run.observes(&record);
                run.refresh_idle(Instant::now(), false);
                if consumed {
                    return true;
                }
                let kind = record["type"].as_str().unwrap_or_default();
                let is_response = kind == "response";
                let snapshot = is_response && record["command"] == "get_messages";
                if matches!(
                    kind,
                    "agent_start"
                        | "agent_end"
                        | "agent_settled"
                        | "auto_compaction_start"
                        | "auto_compaction_end"
                        | "compaction_start"
                        | "compaction_end"
                        | "auto_retry_start"
                        | "auto_retry_end"
                ) || kind == "response" && !snapshot
                {
                    if !display::control(&mut record) {
                        run.fail("Pi 控制事件超限".into());
                        return true;
                    }
                    run.push(ChatEvent::Rpc { record, epoch: 0 });
                } else if snapshot {
                    let Some((key, request, generation, _)) = registry.snapshot.take() else {
                        return true;
                    };
                    if key == id
                        && record["id"] == request
                        && registry
                            .view
                            .as_ref()
                            .is_some_and(|(view, epoch)| view == &id && *epoch == generation)
                    {
                        display::history(&mut record);
                        registry.display(record, generation);
                    }
                } else if matches!(
                    kind,
                    "message_start"
                        | "message_end"
                        | "message_update"
                        | "tool_execution_start"
                        | "tool_execution_update"
                        | "tool_execution_end"
                ) && let Some((view, generation)) = &registry.view
                    && view == &id
                {
                    let generation = *generation;
                    display::event(&mut record);
                    registry.display(record, generation);
                }
            }
            _ => {}
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn idle_deadline_starts_when_work_and_pending_requests_end() {
        let t = Instant::now();
        let mut work = Work {
            known: true,
            agent: true,
            ..Work::default()
        };
        work.update(t, false, true);
        assert!(!work.expired(t + IDLE * 2));
        work.agent = false;
        work.update(t + IDLE, true, false);
        assert!(!work.expired(t + IDLE * 2));
        work.update(t + IDLE * 2, false, false);
        work.update(t + IDLE * 2 + Duration::from_secs(20), false, false);
        assert!(!work.expired((t + IDLE * 3).checked_sub(Duration::from_nanos(1)).unwrap()));
        assert!(work.expired(t + IDLE * 3));
        work.update(t + IDLE * 3, false, true);
        assert!(!work.expired(t + IDLE * 3));
        work.known = false;
        work.update(t + IDLE * 4, false, false);
        assert!(!work.expired(t + IDLE * 5));
    }
    #[test]
    fn quiet_tool_retry_compaction_and_queue_all_prevent_reaping() {
        let now = Instant::now();
        let mut work = Work {
            known: true,
            ..Work::default()
        };
        work.tools.insert("静默工具".into());
        work.update(now, false, false);
        assert!(!work.expired(now + IDLE * 2));
        work.tools.clear();
        work.retrying = true;
        work.update(now + IDLE * 2, false, true);
        assert!(!work.expired(now + IDLE * 3));
        work.compacting = true;
        work.retrying = false;
        work.update(now + IDLE * 3, false, false);
        assert!(!work.expired(now + IDLE * 4));
        work.compacting = false;
        work.queued = 1;
        work.update(now + IDLE * 4, false, false);
        assert!(!work.expired(now + IDLE * 5));
        work.queued = 0;
        work.update(now + IDLE * 5, false, false);
        assert!(work.expired(now + IDLE * 6));
    }

    #[test]
    fn display_flood_coalesces_compatible_events_and_marks_unrecoverable_gaps() {
        let mut registry = Registry::default();
        for _ in 0..400 {
            registry.display(json!({"type":"message_update", "assistantMessageEvent":{"type":"text_delta", "contentIndex":0, "delta":"好"}}), 7);
        }
        assert!(!registry.gap);
        assert!(registry.display.len() < 32);
        for index in 0..100 {
            registry.display(
                json!({"type":"message_end", "message":{"content":format!("不同消息 {index}")}}),
                7,
            );
        }
        assert!(registry.gap);
        assert!(registry.display.is_empty());
        assert_eq!(registry.display_bytes, 0);
    }
}

#[cfg(all(test, unix))]
mod integration {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt as _, process::Command};

    fn wait_for<T>(mut result: impl FnMut() -> Option<T>) -> T {
        let until = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(value) = result() {
                return value;
            }
            assert!(Instant::now() < until, "等待真实 Pi 状态超时");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    #[ignore = "需要已安装 Pi；使用隔离配置、合成历史与真实进程，不发送模型请求"]
    #[expect(
        clippy::too_many_lines,
        reason = "真实进程测试覆盖恢复、切换、回收和重入"
    )]
    fn real_pi_restores_independent_sessions_and_wakes_same_identity() {
        if std::env::var_os("LURE_MANAGED_TEST_CHILD").is_none() {
            let real = std::env::var_os("LURE_REAL_PI_PATH").expect("设置 LURE_REAL_PI_PATH");
            let root = tempfile::tempdir().unwrap();
            let executable = root.path().join("fixture-pi");
            let agent = root.path().join("agent");
            fs::create_dir_all(agent.join("extensions")).unwrap();
            fs::write(
                agent.join("extensions/codex-quota.ts"),
                r#"export default function (pi) {
                  pi.on("session_start", (_event, ctx) => {
                    if (ctx.sessionManager.getSessionFile()) throw new Error("状态扩展进入了可写会话");
                    ctx.ui.setStatus("codex-quota", "Codex 5小时[75% - 2小时] 周[51% - 周五 09:00]");
                  });
                }"#,
            )
            .unwrap();
            fs::write(&executable, "#!/bin/sh\nexec \"$LURE_REAL_PI_PATH\" --offline --no-mcp --provider openai-codex --model gpt-5.3-codex \"$@\"\n").unwrap();
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
            let output = Command::new(std::env::current_exe().unwrap()).args(["--exact", "managed_chat::integration::real_pi_restores_independent_sessions_and_wakes_same_identity", "--ignored", "--nocapture"])
                .env("LURE_MANAGED_TEST_CHILD", "1").env("LURE_REAL_PI_PATH", real)
                .env_remove("SHELL").env("PI_CODING_AGENT_DIR", agent)
                .env("LURE_PI_PATH", executable).output().unwrap();
            assert!(
                output.status.success(),
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap();
        let storage = project.join("history");
        fs::create_dir(&storage).unwrap();
        for id in ["A", "B", "C", "D", "E", "F"] {
            let header = json!({"type":"session","version":3,"id":id,"cwd":project,"timestamp":"2026-01-01T00:00:00.000Z"});
            let message = json!({"type":"message","id":"001","parentId":null,"timestamp":"2026-01-01T00:00:00.000Z","message":{"role":"user","content":format!("历史 {id}"),"timestamp":0}});
            fs::write(
                storage.join(format!("{id}.jsonl")),
                format!("{header}\n{message}\n"),
            )
            .unwrap();
        }
        let runtime = PiRuntime::new().unwrap();
        let managed = ManagedChats::new().unwrap();
        let page = lure_pi_runtime::session_page(&project, &storage, None).unwrap();
        let open = |name| {
            let reference = &page
                .sessions
                .iter()
                .find(|entry| entry.id == name)
                .unwrap()
                .reference;
            let target = lure_pi_runtime::resolve_session(&project, &storage, reference).unwrap();
            managed
                .open(
                    &runtime,
                    &managed.prepare_open(&project).unwrap(),
                    project.clone(),
                    reference.clone(),
                    target,
                )
                .unwrap()
        };
        let a = open("A");
        let b = open("B");
        assert_ne!(a, b);
        assert_eq!(a, open("A"));
        let snapshot = |id: &String, expected: &str, generation| {
            let view = || Some((id.clone(), generation));
            wait_for(|| {
                let poll = managed.poll(&runtime, view()).unwrap();
                for (_, event) in poll.events {
                    if let ChatEvent::Error { message } = event {
                        panic!("{message}");
                    }
                }
                poll.active
                    .iter()
                    .any(|run| &run.id == id && run.ready)
                    .then_some(())
            });
            managed
                .send_at(
                    id,
                    ChatCommand::GetMessages {
                        id: "snapshot".into(),
                    },
                    Some(generation),
                    Instant::now(),
                )
                .unwrap();
            wait_for(|| {
                managed
                    .poll(&runtime, view())
                    .unwrap()
                    .events
                    .into_iter()
                    .find_map(|(owner, event)| match event {
                        ChatEvent::Rpc { record, epoch }
                            if owner == *id && record["id"] == "snapshot" =>
                        {
                            assert_eq!(epoch, generation);
                            assert_eq!(record["data"]["messages"][0]["content"], expected);
                            Some(())
                        }
                        ChatEvent::Error { message } => panic!("{message}"),
                        _ => None,
                    })
            });
        };
        let quota_visible = |id: &str, generation| {
            wait_for(|| {
                let poll = managed
                    .poll(&runtime, Some((id.to_owned(), generation)))
                    .unwrap();
                (poll.quota_status.as_deref()
                    == Some("Codex 5小时[75% - 2小时] 周[51% - 周五 09:00]"))
                .then_some(())
            });
        };
        snapshot(&a, "历史 A", 1);
        quota_visible(&a, 1);
        snapshot(&b, "历史 B", 2);
        let poll = managed.poll(&runtime, None).unwrap();
        assert!(poll.quota_status.is_none());
        let first = poll.active.iter().find(|run| run.id == a).unwrap();
        assert_eq!(first.title, "历史 A");
        assert!(!first.is_draft);
        assert!(!first.busy);
        // 回拨单调时间锚点，不用真实等待 30 秒；回收与进程退出仍是真实的。
        managed.lock().unwrap().runs.get_mut(&a).unwrap().work.idle =
            Instant::now().checked_sub(IDLE);
        wait_for(|| {
            let poll = managed.poll(&runtime, None).unwrap();
            assert!(poll.active.iter().any(|run| run.id == b && run.ready));
            poll.events
                .into_iter()
                .any(|(id, event)| id == a && matches!(event, ChatEvent::Sleeping))
                .then_some(())
        });
        let reconnected = open("A");
        assert_ne!(a, reconnected);
        snapshot(&reconnected, "历史 A", 3);
        quota_visible(&reconnected, 3);
        for id in ["C", "D", "E"] {
            open(id);
        }
        assert_eq!(open("A"), reconnected);
        assert!(
            managed.lock().unwrap().quota.pending(None, None),
            "复用会话不应抢占额度进程"
        );
        let last = open("F");
        assert!(
            !managed.lock().unwrap().quota.pending(None, None),
            "新会话优先获得最后一个进程名额"
        );
        managed.close(Some(&last), None).unwrap();
        quota_visible(&reconnected, 3);
        managed.close(None, Some(&project)).unwrap();
        assert!(!managed.lock().unwrap().quota.pending(None, None));
        assert!(managed.poll(&runtime, None).unwrap().active.is_empty());
        assert_eq!(fs::read_dir(storage).unwrap().count(), 6);
    }
}
