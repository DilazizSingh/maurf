//! The media viewer's file facts, read from container headers only (a 1 GB
//! video costs a few small reads), the OS thumbnail as a poster for video the
//! webview cannot decode, and handing a file to its default app.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

use serde::Serialize;

use super::blocking;
use crate::modules::workspace::{resolve_path, WorkspaceEnv};

/// Largest header element read into memory (an MP4 moov, Matroska Tracks).
const MAX_HEADER: u64 = 16 * 1024 * 1024;
/// Matroska's "unknown size", used by live-recorded files.
const UNKNOWN: u64 = u64::MAX;

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct MediaInfo {
    size: u64,
    container: Option<&'static str>,
    video: Option<String>,
    audio: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    /// Seconds.
    duration: Option<f64>,
}

#[tauri::command]
pub async fn media_info(path: String, workspace: Option<WorkspaceEnv>) -> Result<MediaInfo, String> {
    blocking(move || {
        let path = resolve_path(&path, &WorkspaceEnv::from_option(workspace));
        let mut file = open_regular(&path)?;
        let size = file.metadata().map_err(|e| e.to_string())?.len();
        // A malformed header costs the details, never the viewer.
        let mut info = probe(&mut file, size).unwrap_or_default();
        info.size = size;
        Ok(info)
    })
    .await
}

/// A BMP of the file's first frame, for video the webview cannot play.
#[tauri::command]
pub async fn media_poster(
    path: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<tauri::ipc::Response, String> {
    blocking(move || {
        let path = resolve_path(&path, &WorkspaceEnv::from_option(workspace));
        open_regular(&path)?;
        poster(&path).map(tauri::ipc::Response::new)
    })
    .await
}

/// "Open with default app". Returns false when the file is a program or script:
/// those are shown in their folder instead, so a click never runs code.
#[tauri::command]
pub async fn fs_open_default(
    app: tauri::AppHandle,
    path: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<bool, String> {
    use tauri_plugin_opener::OpenerExt;
    blocking(move || {
        let path = resolve_path(&path, &WorkspaceEnv::from_option(workspace));
        let mut file = open_regular(&path)?;
        let mut head = Vec::new();
        (&mut file)
            .take(512)
            .read_to_end(&mut head)
            .map_err(|e| e.to_string())?;
        if runs_code(&path, &head, &file) {
            app.opener()
                .reveal_item_in_dir(&path)
                .map_err(|e| e.to_string())?;
            return Ok(false);
        }
        app.opener()
            .open_path(path.to_string_lossy(), None::<&str>)
            .map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
}

fn open_regular(path: &Path) -> Result<File, String> {
    // Checked before open: a FIFO would block it.
    if !std::fs::metadata(path).map_err(|e| e.to_string())?.is_file() {
        return Err("not a regular file".into());
    }
    File::open(path).map_err(|e| e.to_string())
}

fn runs_code(path: &Path, head: &[u8], file: &File) -> bool {
    const PROGRAMS: &[&str] = &[
        "app", "appimage", "application", "appref-ms", "bat", "cmd", "com", "command", "cpl",
        "desktop", "exe", "gadget", "hta", "inf", "jar", "js", "jse", "lnk", "msc", "msi", "msp",
        "pif", "ps1", "psm1", "reg", "run", "scf", "scr", "sh", "url", "vbe", "vbs", "website",
        "ws", "wsf", "wsh",
    ];
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase);
    #[cfg(unix)]
    let executable = {
        use std::os::unix::fs::PermissionsExt;
        file.metadata()
            .is_ok_and(|meta| meta.permissions().mode() & 0o111 != 0)
    };
    #[cfg(not(unix))]
    let executable = {
        let _ = file;
        false
    };
    ext.is_some_and(|ext| PROGRAMS.contains(&ext.as_str()))
        || head.starts_with(b"#!")
        || infer::is_app(head)
        || executable
}

fn probe<R: Read + Seek>(r: &mut R, size: u64) -> io::Result<MediaInfo> {
    let head = read_at(r, 0, 12)?;
    if head.len() < 12 {
        return Ok(MediaInfo::default());
    }
    Ok(match (&head[..4], &head[4..8], &head[8..]) {
        (_, b"ftyp" | b"moov" | b"mdat" | b"free" | b"wide" | b"skip", _) => mp4(r, size)?,
        ([0x1A, 0x45, 0xDF, 0xA3], _, _) => matroska(r, size)?,
        (b"RIFF", _, b"AVI ") => avi(r)?,
        (b"RIFF", _, b"WAVE") => wav(r)?,
        (b"fLaC", _, _) => audio("FLAC", "FLAC".into()),
        (b"OggS", _, _) => ogg(r)?,
        _ if head.starts_with(b"ID3") => audio("MP3", "MP3".into()),
        // ADTS: 12-bit sync, layer 00. Other MPEG audio sync words are MP3.
        ([0xFF, b, ..], _, _) if b & 0xF6 == 0xF0 => audio("AAC", "AAC".into()),
        ([0xFF, b, ..], _, _) if b & 0xE0 == 0xE0 => audio("MP3", "MP3".into()),
        _ => MediaInfo::default(),
    })
}

fn audio(container: &'static str, codec: String) -> MediaInfo {
    MediaInfo {
        container: Some(container),
        audio: Some(codec),
        ..Default::default()
    }
}

fn read_at<R: Read + Seek>(r: &mut R, pos: u64, len: u64) -> io::Result<Vec<u8>> {
    r.seek(SeekFrom::Start(pos))?;
    let mut buf = Vec::new();
    r.by_ref().take(len).read_to_end(&mut buf)?;
    Ok(buf)
}

fn be(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0, |n, &b| n << 8 | u64::from(b))
}

fn le(bytes: &[u8]) -> u64 {
    bytes.iter().rev().fold(0, |n, &b| n << 8 | u64::from(b))
}

// --- MP4 / QuickTime ---------------------------------------------------------

/// Walks the top-level boxes to `moov`; `mdat` is skipped by seeking, wherever
/// the muxer put it.
fn mp4<R: Read + Seek>(r: &mut R, size: u64) -> io::Result<MediaInfo> {
    let mut info = MediaInfo {
        container: Some("MP4"),
        ..Default::default()
    };
    let mut pos = 0;
    while pos < size {
        let head = read_at(r, pos, 16)?;
        let Some((kind, len, header)) = box_header(&head, size - pos) else {
            break;
        };
        if kind == b"ftyp" && head.get(8..12) == Some(&b"qt  "[..]) {
            info.container = Some("QuickTime");
        }
        if kind == b"moov" {
            let moov = read_at(r, pos + header, (len - header).min(MAX_HEADER))?;
            mp4_moov(&moov, &mut info);
            break;
        }
        pos += len;
    }
    Ok(info)
}

/// (type, total length, header length) of the box at the start of `data`, if
/// it fits in `room` bytes.
fn box_header(data: &[u8], room: u64) -> Option<(&[u8], u64, u64)> {
    let kind = data.get(4..8)?;
    let (len, header) = match be(data.get(..4)?) {
        0 => (room, 8),
        1 => (be(data.get(8..16)?), 16),
        len => (len, 8),
    };
    (len >= header && len <= room).then_some((kind, len, header))
}

fn mp4_boxes<'a>(mut data: &'a [u8]) -> impl Iterator<Item = (&'a [u8], &'a [u8])> {
    std::iter::from_fn(move || {
        let (kind, len, header) = box_header(data, data.len() as u64)?;
        let body = &data[header as usize..len as usize];
        data = &data[len as usize..];
        Some((kind, body))
    })
}

fn mp4_child<'a>(data: &'a [u8], kind: &[u8]) -> Option<&'a [u8]> {
    mp4_boxes(data).find(|(k, _)| *k == kind).map(|(_, body)| body)
}

fn mp4_moov(moov: &[u8], info: &mut MediaInfo) {
    for (kind, body) in mp4_boxes(moov) {
        match kind {
            b"mvhd" => {
                let (scale, duration) = if body.first() == Some(&1) {
                    (body.get(20..24), body.get(24..32))
                } else {
                    (body.get(12..16), body.get(16..20))
                };
                if let (Some(scale), Some(duration)) = (scale, duration) {
                    let (scale, duration) = (be(scale), be(duration));
                    // All ones means unknown (fragmented files).
                    if scale > 0 && duration > 0 && duration.count_zeros() > 0 {
                        info.duration = Some(duration as f64 / scale as f64);
                    }
                }
            }
            b"trak" => mp4_trak(body, info),
            _ => {}
        }
    }
}

fn mp4_trak(trak: &[u8], info: &mut MediaInfo) {
    // tkhd ends with the display width and height in 16.16 fixed point.
    let size = mp4_child(trak, b"tkhd")
        .filter(|tkhd| tkhd.len() >= 8)
        .map(|tkhd| {
            let end = tkhd.len();
            ((be(&tkhd[end - 8..end - 4]) >> 16) as u32, (be(&tkhd[end - 4..]) >> 16) as u32)
        });
    let Some(mdia) = mp4_child(trak, b"mdia") else {
        return;
    };
    let handler = mp4_child(mdia, b"hdlr").and_then(|hdlr| hdlr.get(8..12));
    let codec = mp4_child(mdia, b"minf")
        .and_then(|minf| mp4_child(minf, b"stbl"))
        .and_then(|stbl| mp4_child(stbl, b"stsd"))
        .and_then(|stsd| stsd.get(12..16));
    let Some(codec) = codec else {
        return;
    };
    match handler {
        Some(b"vide") if info.video.is_none() => {
            info.video = Some(codec_name(codec));
            if let Some((width, height)) = size.filter(|&(w, h)| w > 0 && h > 0) {
                info.width = Some(width);
                info.height = Some(height);
            }
        }
        Some(b"soun") if info.audio.is_none() => info.audio = Some(codec_name(codec)),
        _ => {}
    }
}

// --- Matroska / WebM ---------------------------------------------------------

fn matroska<R: Read + Seek>(r: &mut R, size: u64) -> io::Result<MediaInfo> {
    let mut info = MediaInfo {
        container: Some("Matroska"),
        ..Default::default()
    };
    let (mut pos, mut end) = (0u64, size);
    let (mut scale, mut duration) = (1_000_000u64, None);
    while pos < end {
        let head = read_at(r, pos, 12)?;
        let Some((id, len, header)) = ebml_header(&head) else {
            break;
        };
        let body = pos + header;
        match id {
            0x1A45DFA3 => {
                let ebml = read_at(r, body, len.min(4096))?;
                if ebml_children(&ebml).any(|(id, value)| id == 0x4282 && value == b"webm") {
                    info.container = Some("WebM");
                }
            }
            // Segment: walk its children instead of skipping it.
            0x18538067 => {
                end = body.saturating_add(len).min(size);
                pos = body;
                continue;
            }
            // Info
            0x1549A966 => {
                for (id, value) in ebml_children(&read_at(r, body, len.min(MAX_HEADER))?) {
                    match id {
                        0x2AD7B1 => scale = be(value),
                        0x4489 => duration = float(value),
                        _ => {}
                    }
                }
            }
            // Tracks
            0x1654AE6B => mkv_tracks(&read_at(r, body, len.min(MAX_HEADER))?, &mut info),
            // Cluster: media data. Tracks come first in practice; skip on if not.
            0x1F43B675 if info.video.is_some() || info.audio.is_some() => break,
            _ => {}
        }
        if len == UNKNOWN {
            break;
        }
        pos = body.saturating_add(len);
    }
    info.duration = duration.map(|d| d * scale as f64 / 1e9);
    Ok(info)
}

/// (value, length) of an EBML variable-length integer; ids keep their marker bit.
fn vint(data: &[u8], id: bool) -> Option<(u64, usize)> {
    let len = data.first()?.leading_zeros() as usize + 1;
    if len > 8 {
        return None;
    }
    let bytes = data.get(..len)?;
    let first = if id { 0xFF } else { 0xFFu64 >> len } & u64::from(bytes[0]);
    let value = bytes[1..].iter().fold(first, |n, &b| n << 8 | u64::from(b));
    let unknown = !id && value == (1u64 << (7 * len)) - 1;
    Some((if unknown { UNKNOWN } else { value }, len))
}

/// (id, size, header length) of the element at the start of `data`.
fn ebml_header(data: &[u8]) -> Option<(u64, u64, u64)> {
    let (id, id_len) = vint(data, true)?;
    let (len, len_len) = vint(data.get(id_len..)?, false)?;
    Some((id, len, (id_len + len_len) as u64))
}

fn ebml_children<'a>(mut data: &'a [u8]) -> impl Iterator<Item = (u64, &'a [u8])> {
    std::iter::from_fn(move || {
        let (id, len, header) = ebml_header(data)?;
        let body = data.get(header as usize..)?;
        let (value, rest) = body.split_at(usize::try_from(len).unwrap_or(usize::MAX).min(body.len()));
        data = rest;
        Some((id, value))
    })
}

fn float(value: &[u8]) -> Option<f64> {
    match value.len() {
        4 => Some(f32::from_be_bytes(value.try_into().ok()?).into()),
        8 => Some(f64::from_be_bytes(value.try_into().ok()?)),
        _ => None,
    }
}

fn mkv_tracks(tracks: &[u8], info: &mut MediaInfo) {
    for (id, entry) in ebml_children(tracks) {
        if id != 0xAE {
            continue;
        }
        let (mut kind, mut codec, mut width, mut height) = (0, None, None, None);
        for (id, value) in ebml_children(entry) {
            match id {
                0x83 => kind = be(value),
                0x86 => codec = Some(value),
                0xE0 => {
                    for (id, value) in ebml_children(value) {
                        match id {
                            0xB0 => width = Some(be(value) as u32),
                            0xBA => height = Some(be(value) as u32),
                            _ => {}
                        }
                    }
                }
                _ => {}
            }
        }
        let Some(codec) = codec else { continue };
        match kind {
            1 if info.video.is_none() => {
                info.video = Some(codec_name(codec));
                (info.width, info.height) = (width, height);
            }
            2 if info.audio.is_none() => info.audio = Some(codec_name(codec)),
            _ => {}
        }
    }
}

// --- RIFF (AVI, WAV) and Ogg -------------------------------------------------

fn riff_chunks<'a>(mut data: &'a [u8]) -> impl Iterator<Item = (&'a [u8], &'a [u8])> {
    std::iter::from_fn(move || {
        let id = data.get(..4)?;
        let len = le(data.get(4..8)?) as usize;
        let body = data.get(8..)?;
        let body = &body[..len.min(body.len())];
        // Chunks are padded to an even length.
        data = data.get(8 + len + (len & 1)..).unwrap_or_default();
        Some((id, body))
    })
}

fn avi<R: Read + Seek>(r: &mut R) -> io::Result<MediaInfo> {
    let mut info = MediaInfo {
        container: Some("AVI"),
        ..Default::default()
    };
    // RIFF 'AVI ' starts with LIST 'hdrl': the main header and one 'strl' per stream.
    let head = read_at(r, 12, 12)?;
    if head.get(..4) != Some(&b"LIST"[..]) || head.get(8..12) != Some(&b"hdrl"[..]) {
        return Ok(info);
    }
    let hdrl = read_at(r, 24, le(&head[4..8]).saturating_sub(4).min(MAX_HEADER))?;
    for (id, body) in riff_chunks(&hdrl) {
        match id {
            b"avih" if body.len() >= 40 => {
                let (frame_us, frames) = (le(&body[..4]), le(&body[16..20]));
                if frame_us > 0 && frames > 0 {
                    info.duration = Some((frame_us * frames) as f64 / 1e6);
                }
                (info.width, info.height) = (Some(le(&body[32..36]) as u32), Some(le(&body[36..40]) as u32));
            }
            b"LIST" if body.starts_with(b"strl") => {
                let mut stream: Option<&[u8]> = None;
                for (id, body) in riff_chunks(&body[4..]) {
                    match (id, stream) {
                        (b"strh", _) => stream = body.get(..4),
                        (b"strf", Some(b"vids")) if info.video.is_none() => {
                            info.video = body.get(16..20).map(codec_name);
                        }
                        (b"strf", Some(b"auds")) if info.audio.is_none() => {
                            info.audio = body.get(..2).map(|tag| wave_format(le(tag)));
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    Ok(info)
}

fn wav<R: Read + Seek>(r: &mut R) -> io::Result<MediaInfo> {
    let chunks = read_at(r, 12, 64 * 1024)?;
    let codec = riff_chunks(&chunks)
        .find(|(id, _)| *id == b"fmt ")
        .and_then(|(_, fmt)| fmt.get(..2))
        .map_or_else(|| "PCM".to_owned(), |tag| wave_format(le(tag)));
    Ok(audio("WAV", codec))
}

fn wave_format(tag: u64) -> String {
    match tag {
        0x1 | 0xFFFE => "PCM",
        0x2 => "MS ADPCM",
        0x3 => "PCM (float)",
        0x6 => "A-law",
        0x7 => "μ-law",
        0x11 => "IMA ADPCM",
        0x55 => "MP3",
        0xFF | 0x1610 => "AAC",
        0x2000 => "AC-3",
        _ => return format!("Format 0x{tag:04X}"),
    }
    .to_owned()
}

fn ogg<R: Read + Seek>(r: &mut R) -> io::Result<MediaInfo> {
    let page = read_at(r, 0, 512)?;
    // The first packet follows the 27-byte page header and its segment table.
    let packet = page
        .get(26)
        .and_then(|&segments| page.get(27 + segments as usize..))
        .unwrap_or_default();
    let mut info = MediaInfo {
        container: Some("Ogg"),
        ..Default::default()
    };
    const CODECS: [(&[u8], &str); 5] = [
        (b"\x01vorbis", "Vorbis"),
        (b"OpusHead", "Opus"),
        (b"\x7FFLAC", "FLAC"),
        (b"Speex   ", "Speex"),
        (b"\x80theora", "Theora"),
    ];
    let codec = CODECS
        .into_iter()
    .find(|(magic, _)| packet.starts_with(magic))
    .map(|(_, name)| name.to_owned());
    if codec.as_deref() == Some("Theora") {
        info.video = codec;
    } else {
        info.audio = codec;
    }
    Ok(info)
}

/// A readable name for an MP4 / AVI fourcc or a Matroska codec id.
fn codec_name(id: &[u8]) -> String {
    let id = id.strip_suffix(b"\0").unwrap_or(id);
    let name = match id {
        b"avc1" | b"avc3" | b"H264" | b"h264" | b"X264" | b"x264" | b"V_MPEG4/ISO/AVC" => "H.264",
        b"hvc1" | b"hev1" | b"HEVC" | b"V_MPEGH/ISO/HEVC" => "HEVC (H.265)",
        b"av01" | b"V_AV1" => "AV1",
        b"vp09" | b"V_VP9" => "VP9",
        b"vp08" | b"V_VP8" => "VP8",
        b"mp4v" | b"XVID" | b"xvid" | b"DIVX" | b"divx" | b"DX50" | b"FMP4" | b"V_MPEG4/ISO/ASP"
        | b"V_MPEG4/ISO/SP" => "MPEG-4 Part 2",
        b"MJPG" | b"mjpa" | b"jpeg" | b"V_MJPEG" => "Motion JPEG",
        b"apch" | b"apcn" | b"apcs" | b"apco" | b"ap4h" | b"ap4x" | b"V_PRORES" => "ProRes",
        b"V_THEORA" => "Theora",
        b"mp4a" => "AAC",
        b".mp3" | b"A_MPEG/L3" => "MP3",
        b"Opus" | b"opus" | b"A_OPUS" => "Opus",
        b"A_VORBIS" => "Vorbis",
        b"fLaC" | b"A_FLAC" => "FLAC",
        b"ac-3" | b"A_AC3" => "AC-3",
        b"ec-3" | b"A_EAC3" => "E-AC-3",
        b"alac" | b"A_ALAC" => "ALAC",
        b"lpcm" | b"sowt" | b"twos" | b"ipcm" | b"fpcm" => "PCM",
        _ if id.starts_with(b"A_AAC") => "AAC",
        _ if id.starts_with(b"A_PCM") => "PCM",
        _ if !id.is_empty() && id.iter().all(|b| b.is_ascii_graphic() || *b == b' ') => {
            return String::from_utf8_lossy(id).trim().to_owned();
        }
        _ => "Unknown",
    };
    name.to_owned()
}

// --- Poster ------------------------------------------------------------------

/// The Shell's thumbnail: Windows decodes it with Media Foundation and any
/// installed codec, so it covers formats WebView2 cannot play (AVI, HEVC).
#[cfg(windows)]
fn poster(path: &Path) -> Result<Vec<u8>, String> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::DeleteObject;
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, IBindCtx, COINIT_APARTMENTTHREADED,
        COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::{
        IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK,
        SIIGBF_THUMBNAILONLY,
    };
    unsafe {
        let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        // Shell parsing names take backslashes only.
        let name = HSTRING::from(path.to_string_lossy().replace('/', "\\"));
        let result = (|| -> windows::core::Result<Vec<u8>> {
            let factory: IShellItemImageFactory =
                SHCreateItemFromParsingName(&name, None::<&IBindCtx>)?;
            let bitmap = factory.GetImage(
                SIZE { cx: 1024, cy: 1024 },
                SIIGBF_THUMBNAILONLY | SIIGBF_BIGGERSIZEOK,
            )?;
            let bmp = bitmap_to_bmp(bitmap);
            let _ = DeleteObject(bitmap.into());
            bmp
        })();
        if com.is_ok() {
            CoUninitialize();
        }
        result.map_err(|e| e.message().to_string())
    }
}

#[cfg(windows)]
unsafe fn bitmap_to_bmp(
    bitmap: windows::Win32::Graphics::Gdi::HBITMAP,
) -> windows::core::Result<Vec<u8>> {
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, DeleteDC, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    let mut bm = BITMAP::default();
    if GetObjectW(
        bitmap.into(),
        std::mem::size_of::<BITMAP>() as i32,
        Some((&mut bm as *mut BITMAP).cast()),
    ) == 0
    {
        return Err(windows::core::Error::from_thread());
    }
    let (width, height) = (bm.bmWidth, bm.bmHeight.abs());
    let mut header = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height, // top-down rows
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut pixels = vec![0u8; width as usize * height as usize * 4];
    let dc = CreateCompatibleDC(None);
    let rows = GetDIBits(
        dc,
        bitmap,
        0,
        height as u32,
        Some(pixels.as_mut_ptr().cast()),
        &mut header,
        DIB_RGB_COLORS,
    );
    let _ = DeleteDC(dc);
    if rows == 0 {
        return Err(windows::core::Error::from_thread());
    }
    // Video frames are opaque; the alpha byte of a Shell thumbnail is not reliable.
    for pixel in pixels.chunks_exact_mut(4) {
        pixel[3] = 255;
    }
    let info = std::slice::from_raw_parts(
        (&header.bmiHeader as *const BITMAPINFOHEADER).cast::<u8>(),
        std::mem::size_of::<BITMAPINFOHEADER>(),
    );
    let offset = 14 + info.len() as u32;
    let mut bmp = Vec::with_capacity(offset as usize + pixels.len());
    bmp.extend_from_slice(b"BM");
    bmp.extend_from_slice(&(offset + pixels.len() as u32).to_le_bytes());
    bmp.extend_from_slice(&[0; 4]);
    bmp.extend_from_slice(&offset.to_le_bytes());
    bmp.extend_from_slice(info);
    bmp.extend_from_slice(&pixels);
    Ok(bmp)
}

/// shortcut: no poster outside Windows. WKWebView and WebKitGTK already play
/// what AVFoundation and GStreamer decode, so a file they reject rarely has an
/// OS decoder; add AVAssetImageGenerator / a GStreamer pipeline if that changes.
#[cfg(not(windows))]
fn poster(_: &Path) -> Result<Vec<u8>, String> {
    Err("no poster on this platform".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn bx(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut out = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(body);
        out
    }

    fn el(id: &[u8], body: &[u8]) -> Vec<u8> {
        let mut out = id.to_vec();
        out.push(0x01); // 8-byte size
        out.extend_from_slice(&(body.len() as u64).to_be_bytes()[1..]);
        out.extend_from_slice(body);
        out
    }

    fn probe_bytes(bytes: Vec<u8>) -> MediaInfo {
        let size = bytes.len() as u64;
        probe(&mut Cursor::new(bytes), size).unwrap()
    }

    fn mp4_track(handler: &[u8; 4], codec: &[u8; 4], width: u32, height: u32) -> Vec<u8> {
        let mut tkhd = vec![0u8; 76];
        tkhd.extend_from_slice(&(width << 16).to_be_bytes());
        tkhd.extend_from_slice(&(height << 16).to_be_bytes());
        let mut hdlr = vec![0u8; 8];
        hdlr.extend_from_slice(handler);
        let mut stsd = vec![0, 0, 0, 0, 0, 0, 0, 1];
        stsd.extend(bx(codec, &[0; 8]));
        let stbl = bx(b"stbl", &bx(b"stsd", &stsd));
        let mdia = [bx(b"hdlr", &hdlr), bx(b"minf", &stbl)].concat();
        bx(b"trak", &[bx(b"tkhd", &tkhd), bx(b"mdia", &mdia)].concat())
    }

    #[test]
    fn mp4_with_moov_after_media_data() {
        let mut mvhd = vec![0u8; 12];
        mvhd.extend_from_slice(&1000u32.to_be_bytes());
        mvhd.extend_from_slice(&5500u32.to_be_bytes());
        let moov = [
            bx(b"mvhd", &mvhd),
            mp4_track(b"vide", b"avc1", 1920, 1080),
            mp4_track(b"soun", b"mp4a", 0, 0),
        ]
        .concat();
        let file = [bx(b"ftyp", b"isom\0\0\0\0"), bx(b"mdat", &[7; 4096]), bx(b"moov", &moov)].concat();
        assert_eq!(
            probe_bytes(file),
            MediaInfo {
                container: Some("MP4"),
                video: Some("H.264".into()),
                audio: Some("AAC".into()),
                width: Some(1920),
                height: Some(1080),
                duration: Some(5.5),
                ..Default::default()
            }
        );
    }

    #[test]
    fn webm_tracks_and_duration() {
        let info = [el(&[0x2A, 0xD7, 0xB1], &1_000_000u32.to_be_bytes()), el(&[0x44, 0x89], &2500f64.to_be_bytes())].concat();
        let video = [el(&[0xB0], &[2, 128]), el(&[0xBA], &[1, 104])].concat();
        let track = [el(&[0x83], &[1]), el(&[0x86], b"V_VP9"), el(&[0xE0], &video)].concat();
        let audio = [el(&[0x83], &[2]), el(&[0x86], b"A_OPUS")].concat();
        let tracks = [el(&[0xAE], &track), el(&[0xAE], &audio)].concat();
        let segment = [
            el(&[0x15, 0x49, 0xA9, 0x66], &info),
            el(&[0x16, 0x54, 0xAE, 0x6B], &tracks),
            el(&[0x1F, 0x43, 0xB6, 0x75], &[0; 64]),
        ]
        .concat();
        let file = [el(&[0x1A, 0x45, 0xDF, 0xA3], &el(&[0x42, 0x82], b"webm")), el(&[0x18, 0x53, 0x80, 0x67], &segment)].concat();
        assert_eq!(
            probe_bytes(file),
            MediaInfo {
                container: Some("WebM"),
                video: Some("VP9".into()),
                audio: Some("Opus".into()),
                width: Some(640),
                height: Some(360),
                duration: Some(2.5),
                ..Default::default()
            }
        );
    }

    #[test]
    fn avi_headers() {
        let mut avih = vec![0u8; 56];
        avih[..4].copy_from_slice(&40_000u32.to_le_bytes()); // 25 fps
        avih[16..20].copy_from_slice(&75u32.to_le_bytes());
        avih[32..36].copy_from_slice(&320u32.to_le_bytes());
        avih[36..40].copy_from_slice(&240u32.to_le_bytes());
        let chunk = |id: &[u8; 4], body: &[u8]| [&id[..], &(body.len() as u32).to_le_bytes(), body].concat();
        let mut strh = b"vids".to_vec();
        strh.extend_from_slice(&[0; 52]);
        let mut strf = vec![0u8; 40];
        strf[16..20].copy_from_slice(b"XVID");
        let strl = [&b"strl"[..], &chunk(b"strh", &strh), &chunk(b"strf", &strf)].concat();
        let hdrl = [&b"hdrl"[..], &chunk(b"avih", &avih), &chunk(b"LIST", &strl)].concat();
        let body = [&b"AVI "[..], &chunk(b"LIST", &hdrl)].concat();
        let file = chunk(b"RIFF", &body);
        let info = probe_bytes(file);
        assert_eq!(info.container, Some("AVI"));
        assert_eq!(info.video.as_deref(), Some("MPEG-4 Part 2"));
        assert_eq!((info.width, info.height, info.duration), (Some(320), Some(240), Some(3.0)));
    }

    #[test]
    fn garbage_and_truncated_headers_never_panic() {
        let mut seed = 0x2545F4914F6CDD1Du64;
        for len in 0..400 {
            let mut bytes: Vec<u8> = (0..len)
                .map(|_| {
                    seed ^= seed << 13;
                    seed ^= seed >> 7;
                    seed ^= seed << 17;
                    seed as u8
                })
                .collect();
            for magic in [&b"\0\0\0\x10ftyp"[..], &[0x1A, 0x45, 0xDF, 0xA3], b"RIFF\0\0\0\0AVI ", b"OggS"] {
                let n = magic.len().min(bytes.len());
                bytes[..n].copy_from_slice(&magic[..n]);
                let size = bytes.len() as u64;
                let _ = probe(&mut Cursor::new(bytes.clone()), size);
            }
        }
        assert_eq!(vint(&[0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF], false), Some((UNKNOWN, 8)));
        assert_eq!(probe_bytes(b"just text".to_vec()), MediaInfo::default());
    }

    #[test]
    fn programs_are_never_opened() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str, body: &[u8]| {
            let path = dir.path().join(name);
            std::fs::write(&path, body).unwrap();
            let file = File::open(&path).unwrap();
            runs_code(&path, body, &file)
        };
        assert!(file("setup.EXE", b"MZ"));
        assert!(file("tool", &[&b"\x7FELF\x02\x01\x01"[..], &[0; 57]].concat()));
        assert!(file("run.txt", b"#!/bin/sh\n"));
        assert!(!file("clip.mp4", b"\0\0\0\x18ftypisom"));
        assert!(!file("data.bin", &[1, 2, 3]));
    }
}
