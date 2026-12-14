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
    Sleeping,
    Warning { message: String },
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ThinkingLevel {
    Off,
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum ChatCommand {
    Prompt {
        id: String,
        message: String,
    },
    Steer {
        id: String,
        message: String,
    },
    Abort {
        id: String,
    },
    GetState {
        id: String,
    },
    GetAvailableModels {
        id: String,
    },
    SetModel {
        id: String,
        provider: String,
        #[serde(rename = "modelId")]
        model_id: String,
    },
    GetAvailableThinkingLevels {
        id: String,
    },
    SetThinkingLevel {
        id: String,
        level: ThinkingLevel,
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
            Self::Prompt { id, message } => message_record("prompt", &id, &message)?,
            Self::Steer { id, message } => message_record("steer", &id, &message)?,
            Self::Abort { id } => json!({"type":"abort","id":id}),
            Self::GetState { id } => json!({"type":"get_state","id":id}),
            Self::GetAvailableModels { id } => json!({"type":"get_available_models","id":id}),
            Self::SetModel {
                id,
                provider,
                model_id,
            } => {
                if provider.trim().is_empty() || model_id.trim().is_empty() {
                    return Err(BridgeError::Invalid("模型供应商和标识不能为空".into()));
                }
                json!({"type":"set_model","id":id,"provider":provider,"modelId":model_id})
            }
            Self::GetAvailableThinkingLevels { id } => {
                json!({"type":"get_available_thinking_levels","id":id})
            }
            Self::SetThinkingLevel { id, level } => {
                json!({"type":"set_thinking_level","id":id,"level":level})
            }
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
fn message_record(kind: &str, id: &str, message: &str) -> Result<Value, BridgeError> {
    if message.trim().is_empty() || message.len() > 1024 * 1024 {
        return Err(BridgeError::Invalid("消息为空或超过 1 MiB".into()));
    }
    Ok(json!({"type":kind,"id":id,"message":message}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn steer_preserves_rpc_fields_and_rejects_invalid_messages() {
        let value = json!({"type":"steer","id":"steer-1","message":"补充\n要求"});
        let command: ChatCommand = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(command.into_record().unwrap(), value);
        for message in [" \n".into(), "界".repeat(350_000)] {
            let command: ChatCommand =
                serde_json::from_value(json!({"type":"steer","id":"x","message":message})).unwrap();
            assert!(command.into_record().is_err());
        }
    }

    #[test]
    fn model_commands_preserve_rpc_fields_and_reject_empty_identity() {
        for value in [
            json!({"type":"get_available_models","id":"list-1"}),
            json!({"type":"set_model","id":"model-1","provider":"one","modelId":"same"}),
        ] {
            let command: ChatCommand = serde_json::from_value(value.clone()).unwrap();
            assert_eq!(command.into_record().unwrap(), value);
        }
        let command: ChatCommand = serde_json::from_value(
            json!({"type":"set_model","id":"x","provider":"","modelId":"same"}),
        )
        .unwrap();
        assert!(command.into_record().is_err());
        assert!(
            serde_json::from_value::<ChatCommand>(
                json!({"type":"set_model","id":"x","provider":"one"}),
            )
            .is_err()
        );
    }
    #[test]
    fn thinking_commands_allow_only_pi_rpc_levels() {
        for value in [
            json!({"type":"get_available_thinking_levels","id":"levels-1"}),
            json!({"type":"set_thinking_level","id":"level-1","level":"xhigh"}),
            json!({"type":"set_thinking_level","id":"level-2","level":"max"}),
        ] {
            let command: ChatCommand = serde_json::from_value(value.clone()).unwrap();
            assert_eq!(command.into_record().unwrap(), value);
        }
        assert!(
            serde_json::from_value::<ChatCommand>(
                json!({"type":"set_thinking_level","id":"x","level":"unknown"})
            )
            .is_err()
        );
    }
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
