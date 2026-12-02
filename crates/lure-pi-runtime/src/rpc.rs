//! Pi JSONL 通道；与 PTY 共用目录租约、运行代次和确认回收协议。
use crate::{
    RunEventKind, RuntimeError,
    runtime::{Command, Events},
};
use std::{process::Stdio, sync::mpsc, time::Duration};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

const MAX_FRAME: usize = 16 * 1024 * 1024;
const STOP_POLL: Duration = Duration::from_millis(20);

#[derive(Default)]
struct Framer {
    bytes: Vec<u8>,
}
impl Framer {
    fn push(&mut self, bytes: &[u8]) -> Result<Vec<serde_json::Value>, RuntimeError> {
        let mut frames = Vec::new();
        for byte in bytes {
            if *byte == b'\n' {
                if self.bytes.last() == Some(&b'\r') {
                    self.bytes.pop();
                }
                if !self.bytes.is_empty() {
                    let value = serde_json::from_slice(&self.bytes)
                        .map_err(|_| RuntimeError::Io("Pi RPC 返回了非 JSONL 数据".into()))?;
                    frames.push(value);
                }
                self.bytes.clear();
            } else {
                if self.bytes.len() >= MAX_FRAME {
                    return Err(RuntimeError::Io("Pi RPC 单条消息超过 16 MiB".into()));
                }
                self.bytes.push(*byte);
            }
        }
        Ok(frames)
    }
}
async fn read_output(
    mut stdout: impl AsyncRead + Unpin,
    events: Events,
) -> Result<(), RuntimeError> {
    let mut framer = Framer::default();
    let mut bytes = [0; 8192];
    loop {
        let length = stdout
            .read(&mut bytes)
            .await
            .map_err(|error| RuntimeError::Io(error.to_string()))?;
        if length == 0 {
            return if framer.bytes.is_empty() {
                Ok(())
            } else {
                Err(RuntimeError::Io("Pi RPC 帧意外中断".into()))
            };
        }
        for record in framer.push(&bytes[..length])? {
            if !record.is_object() || !record["type"].is_string() {
                return Err(RuntimeError::Io("Pi RPC 记录缺少 type 字段".into()));
            }
            events.send(RunEventKind::Rpc(record));
        }
    }
}
/// 仅在 worker 线程的 Tokio runtime 中调用；停止不依赖 stdin 队列排空。
pub(crate) async fn run(
    mut command: tokio::process::Command,
    commands: &mpsc::Receiver<Command>,
    events: &Events,
) -> Result<(), RuntimeError> {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            events.send(RunEventKind::StartFailed(RuntimeError::Io(format!(
                "无法启动 Pi RPC：{error}"
            ))));
            return Ok(());
        }
    };
    let Some(stdout) = child.stdout.take() else {
        child
            .kill()
            .await
            .map_err(|e| RuntimeError::CleanupUnconfirmed(e.to_string()))?;
        return Err(RuntimeError::Io("Pi RPC 缺少 stdout".into()));
    };
    let Some(mut stdin) = child.stdin.take() else {
        child
            .kill()
            .await
            .map_err(|e| RuntimeError::CleanupUnconfirmed(e.to_string()))?;
        return Err(RuntimeError::Io("Pi RPC 缺少 stdin".into()));
    };
    let mut stderr = child.stderr.take();
    let (writer_tx, mut writer_rx) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
    let writer = tokio::spawn(async move {
        while let Some(bytes) = writer_rx.recv().await {
            stdin.write_all(&bytes).await?;
            stdin.flush().await?;
        }
        Ok::<_, std::io::Error>(())
    });
    let reader = tokio::spawn(read_output(stdout, events.clone()));
    let drain = tokio::spawn(async move {
        if let Some(stderr) = stderr.as_mut() {
            let _ = tokio::io::copy(stderr, &mut tokio::io::sink()).await;
        }
    });
    events.send(RunEventKind::Started);
    let mut tasks = Tasks {
        reader,
        writer,
        drain,
        output_done: false,
        input_done: false,
    };
    let result = pump(&mut child, commands, events, &writer_tx, &mut tasks).await;
    tasks.finish(events).await;
    let status = result?;
    events.send(RunEventKind::Exited(crate::ExitStatus {
        exit_code: status
            .code()
            .and_then(|code| u32::try_from(code).ok())
            .unwrap_or(1),
        success: status.success(),
        signal: None,
    }));
    Ok(())
}

struct Tasks {
    reader: tokio::task::JoinHandle<Result<(), RuntimeError>>,
    writer: tokio::task::JoinHandle<Result<(), std::io::Error>>,
    drain: tokio::task::JoinHandle<()>,
    output_done: bool,
    input_done: bool,
}
impl Tasks {
    async fn finish(mut self, events: &Events) {
        // 子进程结束后排空 stdout；持有管道的后代不应让 reader 永远无法回收。
        if !self.output_done {
            match tokio::time::timeout(Duration::from_secs(1), &mut self.reader).await {
                Ok(Ok(Ok(()))) => {}
                Ok(Ok(Err(error))) => events.send(RunEventKind::IoFailed {
                    operation: crate::IoOperation::Read,
                    error,
                }),
                Ok(Err(error)) => events.send(RunEventKind::IoFailed {
                    operation: crate::IoOperation::Read,
                    error: RuntimeError::Io(error.to_string()),
                }),
                Err(_) => {
                    self.reader.abort();
                    let _ = self.reader.await;
                }
            }
        }
        if !self.input_done {
            self.writer.abort();
            let _ = self.writer.await;
        }
        self.drain.abort();
        let _ = self.drain.await;
    }
}
async fn pump(
    child: &mut tokio::process::Child,
    commands: &mpsc::Receiver<Command>,
    events: &Events,
    writer_tx: &tokio::sync::mpsc::UnboundedSender<Vec<u8>>,
    tasks: &mut Tasks,
) -> Result<std::process::ExitStatus, RuntimeError> {
    let mut tick = tokio::time::interval(STOP_POLL);
    let mut output_closed_at: Option<std::time::Instant> = None;
    let mut stopping = false;
    loop {
        tokio::select! {
            status = child.wait() => break status.map_err(|error| RuntimeError::CleanupUnconfirmed(error.to_string())),
            output = &mut tasks.reader, if !tasks.output_done => {
                tasks.output_done = true;
                if let Err(error) = output.map_err(|error| RuntimeError::Io(error.to_string())).and_then(std::convert::identity) {
                    events.send(RunEventKind::IoFailed { operation: crate::IoOperation::Read, error });
                    stopping = true;
                    let _ = child.start_kill();
                } else {
                    output_closed_at = Some(std::time::Instant::now());
                }
            }
            input = &mut tasks.writer, if !tasks.input_done => {
                tasks.input_done = true;
                if let Err(error) = input.map_err(|error| RuntimeError::Io(error.to_string())).and_then(|r| r.map_err(|error| RuntimeError::Io(error.to_string()))) {
                    events.send(RunEventKind::IoFailed { operation: crate::IoOperation::Write, error });
                }
                stopping = true;
                let _ = child.start_kill();
            }
            _ = tick.tick() => {
                if events.is_stopped() { stopping = true; let _ = child.start_kill(); }
                if !stopping && output_closed_at.is_some_and(|at| at.elapsed() > Duration::from_millis(200)) {
                    events.send(RunEventKind::IoFailed {operation:crate::IoOperation::Read,error:RuntimeError::Io("Pi RPC 输出通道已关闭".into())});
                    stopping = true; let _ = child.start_kill();
                }
                if stopping { continue; }
                // 限制每轮处理量，输出洪峰或输入洪峰不得阻塞停止信号。
                for _ in 0..64 {
                    match commands.try_recv() {
                        Ok(Command::Rpc(value)) => {
                            let mut bytes = serde_json::to_vec(&value).map_err(|e| RuntimeError::Io(e.to_string()))?;
                            bytes.push(b'\n');
                            if writer_tx.send(bytes).is_err() { stopping = true; let _ = child.start_kill(); break; }
                        }
                        Ok(Command::Write(_) | Command::Resize(_)) => {
                            events.send(RunEventKind::IoFailed { operation: crate::IoOperation::Write, error: RuntimeError::Io("对话模式不接受终端输入".into()) });
                        }
                        Err(mpsc::TryRecvError::Empty) => break,
                        Err(mpsc::TryRecvError::Disconnected) => { stopping = true; let _ = child.start_kill(); break; }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn jsonl_preserves_split_utf8_and_unicode_line_separators() {
        let mut framer = Framer::default();
        let mut records = Vec::new();
        for byte in "{\"text\":\"中文\u{2028}内容\"}\r\n\n".as_bytes() {
            records.extend(framer.push(&[*byte]).unwrap());
        }
        assert_eq!(records.len(), 1);
        assert_eq!(records[0]["text"], "中文\u{2028}内容");
    }
    #[test]
    fn invalid_and_oversized_records_fail_closed() {
        assert!(Framer::default().push(b"not-json\n").is_err());
        let mut framer = Framer {
            bytes: vec![b' '; MAX_FRAME],
        };
        assert!(framer.push(b"x").is_err());
    }
}
