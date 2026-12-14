//! 将 Pi 正文投影到有限的 IPC 展示窗口，不搬运原图和累计工具输出。
use serde_json::{Value, json};

pub(crate) const WINDOW: usize = 1024 * 1024;
const ITEM: usize = 128 * 1024;
const TOOL: usize = 32 * 1024;
const CONTROL: usize = 64 * 1024;
const MODEL_COUNT: usize = 1024;
const MODEL_FIELD: usize = 512;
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

fn model_catalog(record: &Value) -> Value {
    let Some(models) = record["data"]["models"].as_array() else {
        return json!({"type":"response","command":"get_available_models","id":record["id"],"success":false,"error":"Pi 返回的模型列表格式无效"});
    };
    let mut output = Vec::new();
    let mut truncated = false;
    // 预留请求标识、回执外层和截断标志；每项按 JSON 编码后的字节计算。
    let mut remaining = CONTROL - 4 * 1024;
    for model in models {
        let identity = |key: &str| {
            model[key]
                .as_str()
                .filter(|value| !value.trim().is_empty() && value.len() <= MODEL_FIELD)
        };
        let provider = identity("provider");
        if provider.is_some_and(|provider| provider.trim().eq_ignore_ascii_case("radius")) {
            continue;
        }
        let (Some(provider), Some(id)) = (provider, identity("id")) else {
            truncated = true;
            continue;
        };
        let name = identity("name").unwrap_or(id);
        let projected = json!({"provider":provider,"id":id,"name":name});
        let bytes = serde_json::to_vec(&projected).map_or(CONTROL, |value| value.len() + 1);
        if output.len() >= MODEL_COUNT || bytes > remaining {
            truncated = true;
            break;
        }
        remaining -= bytes;
        output.push(projected);
    }
    json!({"type":"response","command":"get_available_models","id":record["id"],"success":true,"data":{"models":output,"truncated":truncated}})
}

/// 将非正文 RPC 回执限制在单条控制消息的预算内。
pub(crate) fn control(record: &mut Value) -> bool {
    if record["type"] == "response"
        && record["command"] == "get_available_models"
        && record["success"] == true
    {
        *record = model_catalog(record);
    } else if let Some(fields) = record.as_object_mut() {
        fields.remove("messages");
    }
    if serde_json::to_vec(record).is_ok_and(|value| value.len() <= CONTROL) {
        return true;
    }
    if record["type"] != "response" {
        return false;
    }
    *record = json!({"type":"response","command":record["command"],"id":record["id"],"success":false,"error":"Pi 控制响应超过 64 KiB"});
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn large_pi_catalog_keeps_selectable_models_instead_of_rejecting_the_whole_list() {
        let models: Vec<_> = (0..500)
            .map(|index| json!({"provider":"test","id":format!("model-{index}"),"name":"模型", "compat": "x".repeat(512)}))
            .collect();
        let mut reply = json!({"type":"response","id":"test-id","command":"get_available_models","success":true,"data":{"models":models}});
        assert!(serde_json::to_vec(&reply).unwrap().len() > 64 * 1024);
        assert!(control(&mut reply));
        assert_eq!(reply["success"], true);
        assert_eq!(reply["id"], "test-id");
        assert_eq!(reply["data"]["truncated"], false);
        let models = reply["data"]["models"].as_array().unwrap();
        assert_eq!(models.len(), 500);
        assert_eq!(
            models[499],
            json!({"provider":"test","id":"model-499","name":"模型"})
        );
    }

    #[test]
    fn model_catalog_hides_radius_without_using_the_list_budget() {
        let mut models =
            vec![json!({"provider":"radius","id":"hidden","name":"隐藏"}); MODEL_COUNT];
        models.push(json!({"provider":"Radius","id":"also-hidden"}));
        models.push(json!({"provider":"openrouter","id":"radius/visible","name":"保留"}));
        let mut reply = json!({"type":"response","id":"test-id","command":"get_available_models","success":true,"data":{"models":models}});
        assert!(control(&mut reply));
        assert_eq!(
            reply["data"],
            json!({"truncated":false,"models":[{"provider":"openrouter","id":"radius/visible","name":"保留"}]})
        );
    }

    #[test]
    fn projected_catalog_over_budget_marks_partial_results() {
        let models: Vec<_> = (0..1200)
            .map(|index| json!({"provider":"test","id":format!("model-{index}"),"name":"界".repeat(80)}))
            .collect();
        let mut reply = json!({"type":"response","id":"test-id","command":"get_available_models","success":true,"data":{"models":models}});
        assert!(control(&mut reply));
        assert!(serde_json::to_vec(&reply).unwrap().len() <= 64 * 1024);
        assert_eq!(reply["success"], true);
        assert_eq!(reply["data"]["truncated"], true);
        let shown = reply["data"]["models"].as_array().unwrap().len();
        assert!(shown > 0 && shown < 1200);
    }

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
