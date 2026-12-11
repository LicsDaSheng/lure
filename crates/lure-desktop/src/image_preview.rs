//! 提供受限的本地位图预览，并将对话附件写入应用数据目录。
use crate::opener::{LinkKind, OpenTarget, resolve_link};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::{ImageReader, Limits};
use std::{
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
};

#[cfg(test)]
use std::io::Write;

const MAX_BYTES: u64 = 16 * 1024 * 1024;
pub(crate) fn mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else if bytes.starts_with(b"BM") {
        Some("image/bmp")
    } else {
        None
    }
}
fn image_path(project: &Path, target: &str) -> Result<PathBuf, String> {
    if target.starts_with("//") || target.starts_with(r"\\") || target.contains("://") {
        return Err("只支持本地图片路径".into());
    }
    let OpenTarget::File(path) =
        resolve_link(LinkKind::Path, target, project).map_err(|e| e.message())?
    else {
        return Err("不是文件路径".into());
    };
    Ok(path)
}
fn preview(project: &Path, target: &str) -> Result<String, String> {
    thumbnail(&image_path(project, target)?)
}
pub(crate) fn thumbnail(path: &Path) -> Result<String, String> {
    // 同时仅允许一个原生解码。前端最多持有四个已解码的小图。
    static DECODE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = DECODE.lock().map_err(|_| "缩略图服务不可用")?;
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Err("图片必须是 16 MiB 以内的普通文件".into());
    }
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    (&mut file)
        .take(12)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let mime = mime(&bytes).ok_or("不支持的图片格式")?;
    file.take(MAX_BYTES + 1 - bytes.len() as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("图片超过 16 MiB".into());
    }
    let format = match mime {
        "image/png" => image::ImageFormat::Png,
        "image/jpeg" => image::ImageFormat::Jpeg,
        "image/gif" => image::ImageFormat::Gif,
        "image/webp" => image::ImageFormat::WebP,
        "image/bmp" => image::ImageFormat::Bmp,
        _ => return Err("不支持的图片格式".into()),
    };
    let mut dimensions_reader = ImageReader::with_format(Cursor::new(&bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(16 * 1024 * 1024);
    dimensions_reader.limits(limits.clone());
    let (width, height) = dimensions_reader
        .into_dimensions()
        .map_err(|error| error.to_string())?;
    if u64::from(width) * u64::from(height) > 1_048_576 {
        return Err("图片像素超过有界解码预算".into());
    }
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    reader.limits(limits);
    let thumbnail = reader
        .decode()
        .map_err(|error| error.to_string())?
        .thumbnail(256, 256);
    let mut png = Cursor::new(Vec::new());
    thumbnail
        .write_to(&mut png, image::ImageFormat::Png)
        .map_err(|error| error.to_string())?;
    Ok(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(png.into_inner())
    ))
}
#[tauri::command]
pub(crate) async fn read_image_preview(project: PathBuf, file: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || preview(&project, &file))
        .await
        .map_err(|e| e.to_string())?
}
#[cfg(test)]
fn save_pasted_image(directory: &Path, data: &str) -> Result<PathBuf, String> {
    if data.len() as u64 > MAX_BYTES.div_ceil(3) * 4 {
        return Err("图片超过 16 MiB".into());
    }
    let bytes = STANDARD.decode(data).map_err(|_| "图片数据无效")?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("图片超过 16 MiB".into());
    }
    let extension = mime(&bytes)
        .and_then(|kind| kind.strip_prefix("image/"))
        .ok_or("不支持的图片格式")?;
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let mut file = tempfile::Builder::new()
        .prefix("clipboard-")
        .suffix(&format!(".{extension}"))
        .tempfile_in(directory)
        .map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    let (_, path) = file.keep().map_err(|e| e.to_string())?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pasted_images_are_written_as_unique_files_with_the_detected_extension() {
        let root = tempfile::tempdir().unwrap();
        let bytes = b"\x89PNG\r\n\x1a\nfixture";
        let encoded = STANDARD.encode(bytes);
        let first = save_pasted_image(root.path(), &encoded).unwrap();
        let second = save_pasted_image(root.path(), &encoded).unwrap();
        assert!(first.is_absolute() && first.starts_with(root.path()));
        assert_eq!(first.extension().unwrap(), "png");
        assert_ne!(first, second);
        assert_eq!(fs::read(first).unwrap(), bytes);
        assert!(save_pasted_image(root.path(), &STANDARD.encode(b"<svg/>")).is_err());
        assert!(save_pasted_image(root.path(), "!").is_err());
    }
    #[test]
    fn relative_and_absolute_image_paths_are_literal_and_content_checked() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("图#1.bin");
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(320, 120)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        fs::write(&file, png.into_inner()).unwrap();
        assert_eq!(
            preview(root.path(), "图#1.bin").unwrap(),
            preview(root.path(), file.to_str().unwrap()).unwrap()
        );
        assert!(
            preview(root.path(), "图#1.bin")
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        fs::write(root.path().join("fake.png"), "<svg/>").unwrap();
        for name in [
            "fake.png",
            "missing.png",
            "https://example.com/a.png",
            "//host/share.png",
        ] {
            assert!(preview(root.path(), name).is_err());
        }
        fs::File::create(file)
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        assert!(preview(root.path(), "图#1.bin").is_err());
    }
    #[test]
    fn thumbnail_limits_dimensions_and_rejects_excessive_pixel_count() {
        let root = tempfile::tempdir().unwrap();
        let small = root.path().join("wide.png");
        image::DynamicImage::new_rgb8(800, 320)
            .save(&small)
            .unwrap();
        let thumb = thumbnail(&small).unwrap();
        let data = STANDARD.decode(thumb.split_once(',').unwrap().1).unwrap();
        let decoded = image::load_from_memory(&data).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (256, 102));
        let large = root.path().join("large.png");
        image::DynamicImage::new_rgb8(1600, 800)
            .save(&large)
            .unwrap();
        assert!(thumbnail(&large).unwrap_err().contains("像素"));
    }
}
