//! 将 Pi 正文投影到有限的 IPC 展示窗口，不搬运原图和累计工具输出。
use serde_json::{Value, json};

pub(crate) const WINDOW: usize = 1024 * 1024;
const ITEM: usize = 128 * 1024;
const TOOL: usize = 32 * 1024;
const OMITTED: &str = "\n…（仅显示片段，已省略其余内容）";

fn clip(value: &mut String, limit: usize) {
    if value.len() > limit {
        value.truncate(value.floor_char_boundary(limit.saturating_sub(OMITTED.len())));
        value.push_str(OMITTED);
        value.shrink_to_fit();
    }
}

fn project(value: &mut Value, remaining: &mut usize, depth: usize) {
    match value {
        Value::String(text) => {
            if *remaining <= OMITTED.len() {
                *value = Value::Null;
                return;
            }
            clip(text, *remaining);
            *remaining -= text.len();
        }
        Value::Array(values) => {
            if values.len() > 128 {
                values.truncate(128);
                values.shrink_to_fit();
            }
            for value in values {
                project(value, remaining, depth + 1);
            }
        }
        Value::Object(fields) => {
            // 内联图只保留类型和 MIME；流式事件的 partial 也不是增量。
            fields.remove("partial");
            if fields.get("type").is_some_and(|v| v == "image") {
                fields.retain(|key, _| matches!(key.as_str(), "type" | "mimeType"));
            }
            if depth > 12 || fields.len() > 128 || fields.keys().any(|key| key.len() > 256) {
                *value = json!("（详情过大，已省略）");
                return;
            }
            for value in fields.values_mut() {
                project(value, remaining, depth + 1);
            }
        }
        _ => {}
    }
}

fn message_images(message: &mut Value) {
    if let Some(content) = message.get_mut("content").and_then(Value::as_array_mut) {
        for block in content {
            if block["type"] == "image" {
                *block = json!({"type":"text", "text":"[内联图片不可预览]"});
            }
        }
    }
}

pub(crate) fn history(record: &mut Value) {
    let Some(messages) = record
        .get_mut("data")
        .and_then(|data| data.get_mut("messages"))
        .and_then(Value::as_array_mut)
    else {
        return;
    };
    let mut remaining = WINDOW - 1024;
    let count = messages.len();
    let mut latest = Vec::new();
    for mut message in std::mem::take(messages).into_iter().rev().take(100) {
        let mut bytes = if message["role"] == "toolResult" {
            TOOL
        } else {
            ITEM
        };
        if message["role"] != "toolResult" {
            message_images(&mut message);
        }
        project(&mut message, &mut bytes, 0);
        let encoded = serde_json::to_vec(&message).map_or(WINDOW, |encoded| encoded.len() + 1);
        if encoded > remaining {
            break;
        }
        remaining -= encoded;
        latest.push(message);
    }
    latest.reverse();
    record["data"]["truncated"] = json!(latest.len() < count);
    record["data"]["messages"] = Value::Array(latest);
}

pub(crate) fn event(record: &mut Value) {
    let kind = record["type"].as_str().unwrap_or_default();
    let mut budget = if kind.starts_with("tool_execution") {
        TOOL
    } else {
        ITEM
    };
    let has_message = matches!(kind, "message_start" | "message_end");
    if kind == "message_update"
        && let Some(fields) = record.as_object_mut()
    {
        fields.remove("message");
    }
    if has_message && let Some(message) = record.get_mut("message") {
        message_images(message);
    }
    project(record, &mut budget, 0);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snapshot_preserves_recent_items_without_moving_inline_image_bytes() {
        let mut messages = vec![json!({"role":"user","content":"历史"}); 105];
        messages.push(json!({"role":"toolResult","content":[{"type":"image","data":"a".repeat(1024 * 1024),"mimeType":"image/png"},{"type":"text","text":"界".repeat(20_000)}]}));
        let mut value = json!({"data":{"messages":messages}});
        history(&mut value);
        assert_eq!(value["data"]["truncated"], true);
        let messages = value["data"]["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 100);
        let result = &messages[99]["content"];
        assert_eq!(result[0]["type"], "image");
        assert!(result[0]["data"].is_null());
        assert!(result[1]["text"].as_str().unwrap().ends_with(OMITTED));
    }
}
