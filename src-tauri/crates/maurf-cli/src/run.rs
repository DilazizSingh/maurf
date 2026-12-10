//! `maurf-cli --maurf-run`: the program of Maurf's Run terminal. It prints the
//! command, runs it through the platform shell with the terminal as its input
//! and output (so `input()` and `scanf` work), then prints the exit code and
//! how long it ran. Maurf passes the command in `MAURF_RUN_LINE`: the
//! environment adds no quoting layer of its own.

use std::time::{Duration, Instant};

const DIM: &str = "\x1b[2m";
const RED: &str = "\x1b[31m";
const YELLOW: &str = "\x1b[33m";
const RESET: &str = "\x1b[0m";
const VARS: [&str; 3] = ["MAURF_RUN_LINE", "MAURF_RUN_SHOW", "MAURF_RUN_HINT"];
/// Windows' STATUS_CONTROL_C_EXIT.
const CTRL_C_EXIT: i32 = 0xC000_013Au32 as i32;

pub fn main() -> ! {
    let Some(line) = std::env::var("MAURF_RUN_LINE").ok().filter(|l| !l.trim().is_empty()) else {
        eprintln!("maurf: nothing to run");
        std::process::exit(2);
    };
    let show = std::env::var("MAURF_RUN_SHOW").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| line.clone());
    let hint = std::env::var("MAURF_RUN_HINT").ok().filter(|s| !s.is_empty());
    platform::prepare();
    println!("{DIM}> {show}{RESET}");
    let mut command = platform::shell(&line);
    for name in VARS {
        command.env_remove(name);
    }
    let started = Instant::now();
    let status = command.status();
    let elapsed = started.elapsed();
    let code = match status {
        Ok(status) => {
            let (code, text) = platform::describe(status);
            let color = if code == 0 { DIM } else { RED };
            println!("\n{color}{text} in {}{RESET}", duration(elapsed));
            if code != 0 {
                if let Some(hint) = hint {
                    println!("{YELLOW}{hint}{RESET}");
                }
            }
            code
        }
        Err(e) => {
            println!("{RED}Could not start the shell: {e}{RESET}");
            127
        }
    };
    std::process::exit(code)
}

fn exit_text(code: i32) -> String {
    match code {
        CTRL_C_EXIT => "Stopped by Ctrl+C".into(),
        c if !(0..=255).contains(&c) => format!("Exited with code {c} (0x{:08X})", c as u32),
        c => format!("Exited with code {c}"),
    }
}

fn duration(d: Duration) -> String {
    let ms = d.as_millis();
    if ms < 1000 {
        format!("{ms} ms")
    } else if ms < 60_000 {
        format!("{:.2} s", d.as_secs_f64())
    } else {
        let s = d.as_secs();
        format!("{} min {} s", s / 60, s % 60)
    }
}

#[cfg(windows)]
mod platform {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, ExitStatus};

    use windows_sys::core::BOOL;
    use windows_sys::Win32::System::Console::{
        GetConsoleMode, GetStdHandle, SetConsoleCtrlHandler, SetConsoleMode, CTRL_BREAK_EVENT, CTRL_C_EVENT,
        ENABLE_VIRTUAL_TERMINAL_PROCESSING, STD_OUTPUT_HANDLE,
    };

    unsafe extern "system" fn ignore_interrupt(event: u32) -> BOOL {
        (event == CTRL_C_EVENT || event == CTRL_BREAK_EVENT) as BOOL
    }

    /// Ctrl+C is for the program: this process waits to print its exit. The
    /// handler is this process's own; the program still gets the default one.
    pub fn prepare() {
        unsafe {
            SetConsoleCtrlHandler(Some(ignore_interrupt), 1);
            let out = GetStdHandle(STD_OUTPUT_HANDLE);
            let mut mode = 0;
            if GetConsoleMode(out, &mut mode) != 0 {
                SetConsoleMode(out, mode | ENABLE_VIRTUAL_TERMINAL_PROCESSING);
            }
        }
    }

    /// `cmd.exe /s /c "<line>"` reads the line exactly as typed at a prompt;
    /// Rust's own argument quoting would add escapes cmd does not undo.
    pub fn shell(line: &str) -> Command {
        let comspec = std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into());
        let mut command = Command::new(comspec);
        command.raw_arg(format!("/d /s /v:off /c \"{line}\""));
        command
    }

    pub fn describe(status: ExitStatus) -> (i32, String) {
        let code = status.code().unwrap_or(1);
        (code, super::exit_text(code))
    }
}

#[cfg(unix)]
mod platform {
    use std::os::unix::process::ExitStatusExt;
    use std::process::{Command, ExitStatus};

    extern "C" fn ignore(_: libc::c_int) {}

    /// Ctrl+C and Ctrl+\ are for the program: this process waits to print its
    /// exit. A handler (unlike SIG_IGN) resets to the default in the program.
    pub fn prepare() {
        unsafe {
            libc::signal(libc::SIGINT, ignore as extern "C" fn(libc::c_int) as libc::sighandler_t);
            libc::signal(libc::SIGQUIT, ignore as extern "C" fn(libc::c_int) as libc::sighandler_t);
        }
    }

    pub fn shell(line: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(line);
        command
    }

    pub fn describe(status: ExitStatus) -> (i32, String) {
        match (status.code(), status.signal()) {
            (Some(code), _) => (code, super::exit_text(code)),
            (None, Some(signal)) => (128 + signal, format!("Ended by signal {signal}")),
            (None, None) => (1, "Ended".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durations_read_naturally() {
        assert_eq!(duration(Duration::from_millis(312)), "312 ms");
        assert_eq!(duration(Duration::from_millis(1234)), "1.23 s");
        assert_eq!(duration(Duration::from_secs(125)), "2 min 5 s");
    }

    #[test]
    fn exit_codes() {
        assert_eq!(exit_text(0), "Exited with code 0");
        assert_eq!(exit_text(3), "Exited with code 3");
        assert_eq!(exit_text(-1073741819), "Exited with code -1073741819 (0xC0000005)");
        assert_eq!(exit_text(CTRL_C_EXIT), "Stopped by Ctrl+C");
    }
}
