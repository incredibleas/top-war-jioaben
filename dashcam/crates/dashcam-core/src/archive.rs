use chrono::{NaiveDate, TimeZone};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::Serialize;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const ARCHIVE_SCAN_INTERVAL_MS: u64 = 60 * 60 * 1000;
pub const ARCHIVE_FIRST_DELAY_MS: u64 = 30 * 1000;
/// GUI/运行中热更配置后，让下轮扫描尽快触发的延迟。
pub const ARCHIVE_RERUN_DELAY_MS: i64 = 5 * 1000;
const REC_PREFIX: &str = "dashcam-rec-";
const LOG_PREFIX: &str = "dashcam-log-";
const INDEX_NAME: &str = "dashcam-rec-index.ndjson";

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveStatus {
    pub enabled: bool,
    pub days: u32,
    pub archived_files: u64,
    pub saved_bytes: u64,
    pub last_scan: i64,
    pub next_scan: i64,
}

#[derive(Clone, Debug, Default)]
pub struct ScanOutcome {
    pub files: u64,
    pub saved_bytes: u64,
}

fn local_today(now_ms: i64) -> Option<NaiveDate> {
    chrono::Local
        .timestamp_millis_opt(now_ms)
        .single()
        .map(|dt| dt.date_naive())
}

/// 文件名日期（内容所属日本地日）：`dashcam-rec-YYYYMMDD…` / `dashcam-log-YYYYMMDD…`。
fn name_day(name: &str) -> Option<NaiveDate> {
    let rest = name
        .strip_prefix(REC_PREFIX)
        .or_else(|| name.strip_prefix(LOG_PREFIX))?;
    NaiveDate::parse_from_str(rest.get(0..8)?, "%Y%m%d").ok()
}

fn is_archive_candidate(name: &str) -> bool {
    if !name.ends_with(".ndjson") || name.ends_with(".part.ndjson") || name == INDEX_NAME {
        return false;
    }
    name.starts_with(REC_PREFIX) || name.starts_with(LOG_PREFIX)
}

fn gz_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".gz");
    path.with_file_name(name)
}

/// 同目录压成 `<原名>.gz`：先写 `.gz.tmp`，解压校验字节数后再原子改名，任何失败都保留原文件。
fn compress_to_gz(path: &Path, orig_len: u64) -> Result<u64, String> {
    let gz = gz_path(path);
    if gz.exists() {
        return Err(format!("已存在归档 {}", gz.display()));
    }
    let tmp = gz.with_file_name(format!(
        "{}.tmp",
        gz.file_name().and_then(|s| s.to_str()).unwrap_or("a.gz")
    ));
    let result = write_gz_tmp(path, &tmp, orig_len);
    match result {
        Ok(()) => {
            if let Err(e) = fs::rename(&tmp, &gz) {
                let _ = fs::remove_file(&tmp);
                return Err(format!("归档改名失败 {}: {e}", gz.display()));
            }
            Ok(fs::metadata(&gz).map(|m| m.len()).unwrap_or(0))
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

fn write_gz_tmp(path: &Path, tmp: &Path, orig_len: u64) -> Result<(), String> {
    let mut src =
        File::open(path).map_err(|e| format!("读取失败 {}: {e}", path.display()))?;
    let out =
        File::create(tmp).map_err(|e| format!("创建失败 {}: {e}", tmp.display()))?;
    let mut enc = GzEncoder::new(out, Compression::new(6));
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = src
            .read(&mut buf)
            .map_err(|e| format!("读取失败 {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        enc.write_all(&buf[..n])
            .map_err(|e| format!("压缩写入失败: {e}"))?;
    }
    let mut out = enc
        .finish()
        .map_err(|e| format!("压缩收尾失败: {e}"))?;
    out.flush().map_err(|e| format!("压缩落盘失败: {e}"))?;
    verify_gz(tmp, orig_len)
}

/// 解压回读校验：gzip 自带 CRC，解到流末尾且字节数与原文件一致才算成功。
fn verify_gz(tmp: &Path, orig_len: u64) -> Result<(), String> {
    let f =
        File::open(tmp).map_err(|e| format!("校验读取失败 {}: {e}", tmp.display()))?;
    let mut dec = GzDecoder::new(f);
    let mut buf = [0u8; 64 * 1024];
    let mut counted = 0u64;
    loop {
        let n = dec
            .read(&mut buf)
            .map_err(|e| format!("校验解压失败: {e}"))?;
        if n == 0 {
            break;
        }
        counted += n as u64;
    }
    if counted != orig_len {
        return Err(format!(
            "校验字节数不一致：原 {orig_len}，压缩后解出 {counted}"
        ));
    }
    Ok(())
}

/// 扫描 `store/rec/<uid>/` 与 `store/log/<uid>/` 下已定稿且按文件名日期超龄的
/// `.ndjson`，逐文件压成同名 `.gz`；索引与 `.part` 永不归档。
pub fn scan(out_dir: &Path, days: u32, now_ms: i64) -> ScanOutcome {
    let mut outcome = ScanOutcome::default();
    if days == 0 {
        return outcome;
    }
    let Some(today) = local_today(now_ms) else {
        return outcome;
    };
    for sub in ["rec", "log"] {
        let base = out_dir.join(sub);
        let Ok(uid_rd) = fs::read_dir(&base) else {
            continue;
        };
        for uid_ent in uid_rd.flatten() {
            if !uid_ent
                .file_type()
                .map(|t| t.is_dir())
                .unwrap_or(false)
            {
                continue;
            }
            let Ok(rd) = fs::read_dir(uid_ent.path()) else {
                continue;
            };
            for ent in rd.flatten() {
                if !ent.file_type().map(|t| t.is_file()).unwrap_or(false) {
                    continue;
                }
                let name = ent.file_name().to_string_lossy().to_string();
                if !is_archive_candidate(&name) {
                    continue;
                }
                let Some(day) = name_day(&name) else {
                    continue;
                };
                if (today - day).num_days() < days as i64 {
                    continue;
                }
                let path = ent.path();
                let Some(orig_len) = fs::metadata(&path).ok().map(|m| m.len()) else {
                    continue;
                };
                match compress_to_gz(&path, orig_len) {
                    Ok(gz_len) => {
                        if gz_len < orig_len {
                            if fs::remove_file(&path).is_ok() {
                                outcome.files += 1;
                                outcome.saved_bytes += orig_len - gz_len;
                            } else {
                                // 原文件删不掉（占用等）：撤掉新 .gz，保持「原文件为准」
                                let _ = fs::remove_file(gz_path(&path));
                            }
                        } else {
                            // 压缩后更大：撤掉 .gz 保留原文件
                            let _ = fs::remove_file(gz_path(&path));
                        }
                    }
                    Err(e) => {
                        eprintln!("[dashcam] archive skip {}: {e}", path.display());
                    }
                }
            }
        }
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Local, TimeZone};

    fn local_ms(y: i32, mo: u32, d: u32) -> i64 {
        Local
            .with_ymd_and_hms(y, mo, d, 12, 0, 0)
            .single()
            .expect("valid local time")
            .timestamp_millis()
    }

    fn touch(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut f = File::create(path).unwrap();
        f.write_all(text.as_bytes()).unwrap();
    }

    fn gunzip_text(path: &Path) -> String {
        let mut dec = GzDecoder::new(File::open(path).unwrap());
        let mut text = String::new();
        dec.read_to_string(&mut text).unwrap();
        text
    }

    #[test]
    fn scan_archives_only_stale_finalized_files() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("store");
        let rec = out.join("rec").join("u1");
        let log = out.join("log").join("u1");
        touch(
            &rec.join("dashcam-rec-20260601T100000-alpha.ndjson"),
            &"{\"ts\":1}\n".repeat(200),
        );
        touch(&rec.join("dashcam-rec-20260629T100000-beta.ndjson"), "{\"ts\":2}\n");
        touch(&rec.join("dashcam-rec-20260601T100000-live.part.ndjson"), "{\"ts\":3}\n");
        touch(&rec.join("dashcam-rec-index.ndjson"), "{\"file\":\"x\"}\n");
        touch(&log.join("dashcam-log-20260601.ndjson"), &"{\"msg\":\"a\"}\n".repeat(200));
        touch(
            &log.join("dashcam-log-20260601-01.ndjson"),
            &"{\"msg\":\"b\"}\n".repeat(200),
        );
        touch(&log.join("dashcam-log-20260629.ndjson"), "{\"msg\":\"c\"}\n");

        let now = local_ms(2026, 6, 30);
        let outcome = scan(&out, 3, now);

        assert_eq!(outcome.files, 3);
        assert!(outcome.saved_bytes > 0);
        assert!(!rec.join("dashcam-rec-20260601T100000-alpha.ndjson").exists());
        let gz = rec.join("dashcam-rec-20260601T100000-alpha.ndjson.gz");
        assert!(gz.exists());
        assert_eq!(gunzip_text(&gz), "{\"ts\":1}\n".repeat(200));
        assert_eq!(
            gunzip_text(&log.join("dashcam-log-20260601.ndjson.gz")),
            "{\"msg\":\"a\"}\n".repeat(200)
        );
        assert_eq!(
            gunzip_text(&log.join("dashcam-log-20260601-01.ndjson.gz")),
            "{\"msg\":\"b\"}\n".repeat(200)
        );
        assert!(rec.join("dashcam-rec-20260629T100000-beta.ndjson").exists());
        assert!(!rec.join("dashcam-rec-20260629T100000-beta.ndjson.gz").exists());
        assert!(log.join("dashcam-log-20260629.ndjson").exists());
        assert!(!log.join("dashcam-log-20260629.ndjson.gz").exists());
        assert!(rec.join("dashcam-rec-20260601T100000-live.part.ndjson").exists());
        assert!(rec.join("dashcam-rec-index.ndjson").exists());
        assert_eq!(
            fs::read_to_string(rec.join("dashcam-rec-index.ndjson")).unwrap(),
            "{\"file\":\"x\"}\n"
        );
    }

    #[test]
    fn scan_is_idempotent_and_days_boundary_is_inclusive() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("store");
        let rec = out.join("rec").join("u2");
        touch(
            &rec.join("dashcam-rec-20260627T090000-a.ndjson"),
            &"{\"ts\":1}\n".repeat(200),
        );
        touch(
            &rec.join("dashcam-rec-20260626T090000-b.ndjson"),
            &"{\"ts\":1}\n".repeat(200),
        );

        let now = local_ms(2026, 6, 30);
        let first = scan(&out, 3, now);
        // 6-27 距今 3 天（含边界）归档；6-26 距今 4 天也归档
        assert_eq!(first.files, 2);
        // 再扫一遍：gz 已存在 → 跳过，原文件已删，无重复计数
        let second = scan(&out, 3, now);
        assert_eq!(second.files, 0);
    }

    #[test]
    fn scan_with_days_zero_is_noop() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("store");
        let rec = out.join("rec").join("u3");
        touch(
            &rec.join("dashcam-rec-20200101T000000-old.ndjson"),
            &"{\"ts\":1}\n".repeat(200),
        );
        let outcome = scan(&out, 0, local_ms(2026, 6, 30));
        assert_eq!(outcome.files, 0);
        assert!(rec.join("dashcam-rec-20200101T000000-old.ndjson").exists());
    }

    #[test]
    fn gz_larger_than_original_is_discarded() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("store");
        let rec = out.join("rec").join("u4");
        // 单行随机字节：gzip 头开销大于收益
        touch(&rec.join("dashcam-rec-20200101T000000-x.ndjson"), "aaaa\n");
        let outcome = scan(&out, 1, local_ms(2026, 6, 30));
        assert_eq!(outcome.files, 0);
        assert!(rec.join("dashcam-rec-20200101T000000-x.ndjson").exists());
        assert!(!rec.join("dashcam-rec-20200101T000000-x.ndjson.gz").exists());
    }

    #[test]
    fn name_day_parses_prefix_and_rejects_index() {
        assert_eq!(
            name_day("dashcam-rec-20260615T100000-run one.ndjson"),
            NaiveDate::from_ymd_opt(2026, 6, 15)
        );
        assert_eq!(
            name_day("dashcam-log-20260615-01.ndjson"),
            NaiveDate::from_ymd_opt(2026, 6, 15)
        );
        assert_eq!(name_day("dashcam-rec-index.ndjson"), None);
        assert_eq!(name_day("other-20260615.ndjson"), None);
        assert!(!is_archive_candidate("dashcam-rec-index.ndjson"));
        assert!(!is_archive_candidate("dashcam-rec-x.part.ndjson"));
        assert!(is_archive_candidate("dashcam-rec-20260615T100000.ndjson"));
    }
}
