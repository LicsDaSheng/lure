//! 对话 IPC 的命令白名单与结构化事件；不提供任意进程命令入口。
use crate::bridge::BridgeError;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum ChatEvent {
    Started,
    Rpc { record: Value, epoch: u64 },
    Exited { code: u32 },
    Error { message: String },
    Cleaned,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum ChatCommand {
    Prompt {
        id: String,
        message: String,
    },
    Abort {
        id: String,
    },
    GetState {
        id: String,
    },
    GetMessages {
        id: String,
    },
    ExtensionUiResponse {
        id: String,
        value: Option<String>,
        confirmed: Option<bool>,
        cancelled: Option<bool>,
    },
}
impl ChatCommand {
    pub(crate) fn into_record(self) -> Result<Value, BridgeError> {
        let record = match self {
            Self::Prompt { id, message } => {
                if message.trim().is_empty() || message.len() > 1024 * 1024 {
                    return Err(BridgeError::Invalid("消息为空或超过 1 MiB".into()));
                }
                json!({"type":"prompt","id":id,"message":message})
            }
            Self::Abort { id } => json!({"type":"abort","id":id}),
            Self::GetState { id } => json!({"type":"get_state","id":id}),
            Self::GetMessages { id } => json!({"type":"get_messages","id":id}),
            Self::ExtensionUiResponse {
                id,
                value,
                confirmed,
                cancelled,
            } => {
                if usize::from(value.is_some())
                    + usize::from(confirmed.is_some())
                    + usize::from(cancelled == Some(true))
                    != 1
                {
                    return Err(BridgeError::Invalid("扩展交互只能提交一种回答".into()));
                }
                let mut result = json!({"type":"extension_ui_response","id":id});
                if let Some(value) = value {
                    result["value"] = Value::String(value);
                }
                if let Some(value) = confirmed {
                    result["confirmed"] = Value::Bool(value);
                }
                if cancelled == Some(true) {
                    result["cancelled"] = Value::Bool(true);
                }
                result
            }
        };
        if record["id"]
            .as_str()
            .is_none_or(|id| id.is_empty() || id.len() > 512)
        {
            return Err(BridgeError::Invalid("请求标识无效".into()));
        }
        Ok(record)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn command_boundary_rejects_unknown_operations_and_ambiguous_answers() {
        assert!(
            serde_json::from_value::<ChatCommand>(
                json!({"type":"bash","id":"a","command":"whoami"})
            )
            .is_err()
        );
        assert!(
            ChatCommand::Prompt {
                id: "a".into(),
                message: " ".into()
            }
            .into_record()
            .is_err()
        );
        assert!(
            ChatCommand::ExtensionUiResponse {
                id: "q".into(),
                value: Some("x".into()),
                confirmed: Some(true),
                cancelled: None
            }
            .into_record()
            .is_err()
        );
        let record = ChatCommand::ExtensionUiResponse {
            id: "q".into(),
            value: None,
            confirmed: Some(false),
            cancelled: None,
        }
        .into_record()
        .unwrap();
        assert_eq!(
            record,
            json!({"type":"extension_ui_response","id":"q","confirmed":false})
        );
    }
}
