//! Images attached in the AI panel. Each one is checked, decoded and shrunk
//! once, off the UI thread, and stored by content hash, so a conversation keeps
//! only the image's id and a small thumbnail. Each request then gets the stored
//! copy in the size its provider takes. Image bytes are never logged.

use std::fs;
use std::io::{Cursor, Read as _, Write as _};
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder as _, ImageError, ImageFormat, ImageReader};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::ipc::Request;
use tauri::Manager;
use tokio::sync::Semaphore;

use super::ai_providers::call::{Call, Message, Part};
use super::ipc_body;

/// Largest file accepted; a 48-megapixel phone photo is about 20 MB.
const MAX_FILE_BYTES: usize = 30 * 1024 * 1024;
const THUMB_SIDE: u32 = 160;
/// A too-heavy image is not shrunk below this; it goes as it is then.
const MIN_SIDE: u32 = 256;
const SUPPORTED: [ImageFormat; 4] = [ImageFormat::Png, ImageFormat::Jpeg, ImageFormat::WebP, ImageFormat::Gif];
/// Names that mean an image, so a renamed file is refused rather than read as text.
const IMAGE_NAMES: [&str; 14] = ["png", "jpg", "jpeg", "jfif", "webp", "gif", "bmp", "tif", "tiff", "heic", "heif", "avif", "ico", "svg"];
const UNSUPPORTED: &str = "it isn't a PNG, JPEG, WebP or GIF image.";

/// A big photo takes a few hundred MB to decode; ten attached at once take turns.
static DECODING: Semaphore = Semaphore::const_new(2);

/// The largest side and file size a provider takes.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Fit {
    side: u32,
    bytes: usize,
}

/// What is stored: OpenAI's high detail, the most any provider uses, stops at 2048 px.
const STORED: Fit = Fit { side: 2048, bytes: 8_000_000 };

/// From each provider's docs, checked 2026-12-11.
fn fit_for(provider: &str) -> Fit {
    match provider {
        "openai" => STORED,
        // 20 MB per request, every image and the text included.
        "google" => Fit { side: 2048, bytes: 3_000_000 },
        // The hosted API takes base64 images under 180 KB.
        "nvidia" => Fit { side: 1024, bytes: 130_000 },
        // Claude scales anything over 1568 px down and some routes (OpenRouter
        // too) cap an image at 5 MB of base64; safe for any other server.
        _ => Fit { side: 1568, bytes: 3_700_000 },
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Attached {
    id: String,
    media_type: &'static str,
    /// A small data URL: the only form of the image the webview draws.
    thumb: String,
}

// shortcut: stored images are never deleted (chats share them by hash); add a sweep against saved chats if the folder grows large.
pub fn dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("ai-images"))
}

/// Which of `paths` go the image way: their first bytes or their name say image.
#[tauri::command]
pub async fn ai_image_sniff(paths: Vec<String>) -> Result<Vec<bool>, String> {
    tauri::async_runtime::spawn_blocking(move || paths.iter().map(|p| looks_like_image(Path::new(p))).collect())
        .await
        .map_err(|e| e.to_string())
}

fn looks_like_image(path: &Path) -> bool {
    let ext = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase);
    let mut head = [0u8; 32];
    let read = fs::File::open(path).and_then(|mut f| f.read(&mut head)).unwrap_or(0);
    ext.is_some_and(|e| IMAGE_NAMES.contains(&e.as_str())) || image::guess_format(&head[..read]).is_ok_and(|f| SUPPORTED.contains(&f))
}

#[tauri::command]
pub async fn ai_image_attach_path(app: tauri::AppHandle, path: String) -> Result<Attached, String> {
    let dir = dir(&app)?;
    let _turn = DECODING.acquire().await.map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let size = fs::metadata(&path).map_err(|e| e.to_string())?.len();
        if size > MAX_FILE_BYTES as u64 {
            return Err(too_big());
        }
        attach(&dir, &fs::read(&path).map_err(|e| e.to_string())?)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Body: the image's bytes (a pasted screenshot).
#[tauri::command]
pub async fn ai_image_attach_bytes(app: tauri::AppHandle, request: Request<'_>) -> Result<Attached, String> {
    let dir = dir(&app)?;
    let bytes = ipc_body::bytes_of(request.body(), MAX_FILE_BYTES, ipc_body::JSON_FALLBACK_MAX_BYTES)?.into_owned();
    let _turn = DECODING.acquire().await.map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || attach(&dir, &bytes)).await.map_err(|e| e.to_string())?
}

/// The stored copy, for the enlarged view.
#[tauri::command]
pub async fn ai_image_preview(app: tauri::AppHandle, id: String) -> Result<tauri::ipc::Response, String> {
    let path = dir(&app)?.join(checked(&id).ok_or("unknown image")?);
    tauri::async_runtime::spawn_blocking(move || fs::read(path).map(tauri::ipc::Response::new).map_err(|_| "This image is no longer stored.".into()))
        .await
        .map_err(|e| e.to_string())?
}

fn too_big() -> String {
    format!("it is larger than {} MB.", MAX_FILE_BYTES / (1024 * 1024))
}

/// An id from the webview, only when it is one of ours (no path tricks).
fn checked(id: &str) -> Option<&str> {
    (id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())).then_some(id)
}

fn attach(dir: &Path, bytes: &[u8]) -> Result<Attached, String> {
    let id: String = Sha256::digest(bytes)[..16].iter().map(|b| format!("{b:02x}")).collect();
    let (img, stored, media_type) = shrink(decode(bytes)?, STORED)?;
    let path = dir.join(&id);
    if !path.exists() {
        save(dir, &path, &stored)?;
    }
    let (thumb, kind) = encode(&img.thumbnail(THUMB_SIDE, THUMB_SIDE), 80)?;
    Ok(Attached { id, media_type, thumb: format!("data:{kind};base64,{}", STANDARD.encode(thumb)) })
}

/// Written whole or not at all.
fn save(dir: &Path, path: &Path, bytes: &[u8]) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    file.persist(path).map(|_| ()).map_err(|e| e.error.to_string())
}

/// The first frame of a GIF, turned the way the camera meant.
fn decode(bytes: &[u8]) -> Result<DynamicImage, String> {
    let format = image::guess_format(bytes).ok().filter(|f| SUPPORTED.contains(f)).ok_or(UNSUPPORTED)?;
    let broken = |e: ImageError| match e {
        ImageError::Limits(_) => "it is too large to open.".to_owned(),
        _ => "it is damaged or incomplete.".to_owned(),
    };
    let mut decoder = ImageReader::with_format(Cursor::new(bytes), format).into_decoder().map_err(broken)?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder).map_err(broken)?;
    img.apply_orientation(orientation);
    Ok(img)
}

/// `img` encoded within `fit`, smaller each try until it fits.
fn shrink(mut img: DynamicImage, fit: Fit) -> Result<(DynamicImage, Vec<u8>, &'static str), String> {
    let mut side = fit.side;
    loop {
        img = scaled(img, side);
        let (bytes, kind) = encode(&img, 85)?;
        let long = img.width().max(img.height());
        if bytes.len() <= fit.bytes || long <= MIN_SIDE {
            return Ok((img, bytes, kind));
        }
        side = (long * 3 / 4).max(MIN_SIDE);
    }
}

fn scaled(img: DynamicImage, side: u32) -> DynamicImage {
    let long = img.width().max(img.height());
    if long <= side {
        return img;
    }
    // Area averaging is fast for a big cut; the filter makes the last step clean.
    let img = if long > side * 2 { img.thumbnail(side * 2, side * 2) } else { img };
    img.resize(side, side, FilterType::Triangle)
}

/// JPEG, or PNG when some pixels are see-through.
fn encode(img: &DynamicImage, quality: u8) -> Result<(Vec<u8>, &'static str), String> {
    let mut out = Cursor::new(Vec::new());
    let see_through = img.color().has_alpha() && img.to_rgba8().pixels().any(|p| p[3] < 255);
    let kind = if see_through {
        img.to_rgba8().write_to(&mut out, ImageFormat::Png).map(|_| "image/png")
    } else {
        JpegEncoder::new_with_quality(&mut out, quality).encode_image(&img.to_rgb8()).map(|_| "image/jpeg")
    };
    Ok((out.into_inner(), kind.map_err(|e| e.to_string())?))
}

/// Puts each image of `call` in the size `provider` takes. A stored image is
/// read by its id (the prompt carries only its thumbnail); an inline one, from
/// a chat saved before images were stored, is shrunk in place.
pub fn fit_call(dir: &Path, provider: &str, call: &mut Call) {
    let fit = fit_for(provider);
    for message in &mut call.prompt {
        let Message::User { content, .. } = message else { continue };
        for part in content {
            let Part::File { data, media_type, options } = part else { continue };
            let sized = match options["maurf"]["image"].as_str() {
                Some(id) => checked(id).and_then(|id| stored(dir, id, fit)),
                None if media_type.starts_with("image/") => STANDARD.decode(data.as_bytes()).ok().and_then(|b| fitted(&b, fit)),
                None => None,
            };
            // A stored image deleted from disk goes as its thumbnail, so the chat still works.
            if let Some((bytes, kind)) = sized {
                *data = STANDARD.encode(bytes);
                *media_type = kind.to_owned();
            }
        }
    }
}

/// The stored image within `fit`, shrunk once per size and kept on disk.
fn stored(dir: &Path, id: &str, fit: Fit) -> Option<(Vec<u8>, &'static str)> {
    let original = fs::read(dir.join(id)).ok()?;
    if let Some(kind) = within(&original, fit) {
        return Some((original, kind));
    }
    let sized = dir.join(format!("{id}-{}-{}", fit.side, fit.bytes));
    if let Ok(bytes) = fs::read(&sized) {
        let kind = media_type(&bytes)?;
        return Some((bytes, kind));
    }
    let (bytes, kind) = fitted(&original, fit)?;
    let _ = save(dir, &sized, &bytes);
    Some((bytes, kind))
}

fn fitted(bytes: &[u8], fit: Fit) -> Option<(Vec<u8>, &'static str)> {
    if let Some(kind) = within(bytes, fit) {
        return Some((bytes.to_vec(), kind));
    }
    let (_, out, kind) = shrink(decode(bytes).ok()?, fit).ok()?;
    Some((out, kind))
}

/// The media type when `bytes` is a PNG or JPEG that `fit` takes as it is.
/// Reads the header only.
fn within(bytes: &[u8], fit: Fit) -> Option<&'static str> {
    let kind = media_type(bytes)?;
    let (w, h) = ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?.into_dimensions().ok()?;
    (w.max(h) <= fit.side && bytes.len() <= fit.bytes).then_some(kind)
}

fn media_type(bytes: &[u8]) -> Option<&'static str> {
    match image::guess_format(bytes).ok()? {
        ImageFormat::Png => Some("image/png"),
        ImageFormat::Jpeg => Some("image/jpeg"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage, Rgba, RgbaImage};
    use serde_json::json;

    fn noisy(w: u32, h: u32) -> DynamicImage {
        DynamicImage::ImageRgb8(RgbImage::from_fn(w, h, |x, y| Rgb([(x * 7 ^ y * 13) as u8, (x * y) as u8, (x + y * 3) as u8])))
    }

    fn png(img: &DynamicImage) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        img.write_to(&mut out, ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn a_huge_photo_is_stored_small_and_sized_per_provider() {
        let dir = tempfile::tempdir().unwrap();
        let big = noisy(6000, 4500);
        let attached = attach(dir.path(), &png(&big)).unwrap();
        assert!(attached.thumb.starts_with("data:image/jpeg;base64,") && attached.thumb.len() < 40_000);
        let stored = fs::read(dir.path().join(&attached.id)).unwrap();
        assert_eq!(image::load_from_memory(&stored).unwrap().width(), 2048);

        for (provider, side, bytes) in [("anthropic", 1568, 3_700_000), ("nvidia", 1024, 130_000), ("openai", 2048, 8_000_000)] {
            let mut call: Call = serde_json::from_value(json!({ "prompt": [{ "role": "user", "content": [
                { "type": "file", "mediaType": "image/jpeg", "data": "AAAA", "providerOptions": { "maurf": { "image": attached.id } } },
            ] }] }))
            .unwrap();
            fit_call(dir.path(), provider, &mut call);
            let Message::User { content, .. } = &call.prompt[0] else { panic!() };
            let Part::File { data, media_type, .. } = &content[0] else { panic!() };
            let sent = STANDARD.decode(data).unwrap();
            let img = image::load_from_memory(&sent).unwrap();
            assert!(img.width() <= side && sent.len() <= bytes && media_type == "image/jpeg", "{provider}: {} {}", img.width(), sent.len());
        }
    }

    #[test]
    fn only_png_jpeg_webp_and_the_first_gif_frame_are_taken() {
        let dir = tempfile::tempdir().unwrap();
        let err = |bytes: &[u8]| attach(dir.path(), bytes).unwrap_err();
        assert_eq!(err(b"just some text renamed to photo.png"), UNSUPPORTED);
        let mut cut = png(&noisy(64, 64));
        cut.truncate(60);
        assert_eq!(err(&cut), "it is damaged or incomplete.");
        assert_eq!(err(b"BM\x3e\0\0\0\0\0\0\0\x36\0\0\0 a bitmap"), UNSUPPORTED);

        let mut gif = Vec::new();
        {
            let mut encoder = image::codecs::gif::GifEncoder::new(&mut gif);
            for shade in [10u8, 200] {
                let frame = RgbaImage::from_pixel(20, 10, Rgba([shade, shade, shade, 255]));
                encoder.encode_frame(image::Frame::new(frame)).unwrap();
            }
        }
        let attached = attach(dir.path(), &gif).unwrap();
        let first = image::load_from_memory(&fs::read(dir.path().join(&attached.id)).unwrap()).unwrap();
        assert!(first.to_rgb8().get_pixel(5, 5)[0] < 40, "the first frame, not the second");
    }

    #[test]
    fn see_through_images_stay_png_and_ids_never_name_other_files() {
        let clear = DynamicImage::ImageRgba8(RgbaImage::from_pixel(30, 30, Rgba([0, 0, 0, 0])));
        assert_eq!(encode(&clear, 85).unwrap().1, "image/png");
        assert_eq!(checked("../../secrets"), None);
        assert!(checked("0123456789abcdef0123456789abcdef").is_some());
    }
}
