//! cmd.rs — 子进程运行封装（对标 services/cmd.ts）。
//!
//! Windows 命令行工具（netstat/tasklist/tasklist CSV）输出可能是 OEM 代码页（gbk），
//! 统一做「utf-8 优先、gbk 兜底」自适应解码；stderr 合并进 stdout 便于诊断（netstat 的
//! 错误信息也走这个通道）。窗口一律隐藏：工具箱常驻后台，不应闪控制台窗口。
//! 两根管道用线程并发读到底，避免「一方写满 64KB 管道缓冲后互锁」死掉。

use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// Windows 控制台隐藏（CREATE_NO_WINDOW）：与 Electron 版 windowsHide 对齐
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 解码通道（对标 runCmd 的 encoding 参数）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Encoding {
    /// 自适应：utf-8 优先，含 U+FFFD 回退 gbk（Windows OEM 代码页）
    Auto,
    /// 显式 utf-8（PowerShell JSON 输出）
    Utf8,
}

pub struct CmdResult {
    pub out: String,
    pub code: i32,
}

fn decode_buffer(buf: &[u8], encoding: Encoding) -> String {
    match encoding {
        Encoding::Utf8 => String::from_utf8_lossy(buf).into_owned(),
        Encoding::Auto => {
            if std::str::from_utf8(buf).is_ok() {
                String::from_utf8_lossy(buf).into_owned()
            } else {
                let (decoded, _, _) = encoding_rs::GBK.decode(buf);
                decoded.into_owned()
            }
        }
    }
}

/// 运行子进程并收集 stdout+stderr；超时/启动失败按 code=-1 + `<error: ...>` 返回（对标 runCmd）。
pub fn run_cmd(program: &str, args: &[&str], timeout_ms: u64, encoding: Encoding) -> CmdResult {
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => return CmdResult { out: format!("<error: {error}>"), code: -1 },
    };

    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    let mut readers = Vec::new();
    if let Some(mut pipe) = child.stdout.take() {
        let tx = tx.clone();
        readers.push(thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            let _ = tx.send(buf);
        }));
    }
    if let Some(mut pipe) = child.stderr.take() {
        let tx = tx.clone();
        readers.push(thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            let _ = tx.send(buf);
        }));
    }
    drop(tx);

    // try_wait 轮询 + 截止时间：std 无原生超时 wait，轮询 30ms 粒度足够
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut timed_out = false;
    let exit_status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    timed_out = true;
                    break None;
                }
                thread::sleep(Duration::from_millis(30));
            }
            Err(_) => break None,
        }
    };
    // 收通道迭代在所有发送端（两个读线程）结束时自动收完，天然无死锁；
    // 超时场景下子进程已被 kill，管道随之关闭，读线程随后结束。
    let bufs: Vec<Vec<u8>> = rx.into_iter().collect();
    drop(readers);

    if timed_out {
        return CmdResult { out: "<error: timeout>".to_string(), code: -1 };
    }

    // netstat 等工具的错误信息也进 stdout 通道，便于诊断（对标 TS 版合并逻辑）
    let mut merged: Vec<u8> = Vec::new();
    for buf in bufs {
        merged.extend_from_slice(&buf);
    }
    let code = match exit_status {
        Some(status) => status.code().unwrap_or(-1),
        None => -1,
    };
    CmdResult { out: decode_buffer(&merged, encoding), code }
}