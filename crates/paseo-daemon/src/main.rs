#![forbid(unsafe_code)]

use std::ffi::OsStr;
use std::{env, process::ExitCode};

fn main() -> ExitCode {
    let mut args = env::args_os().skip(1);

    if args.next().as_deref() == Some(OsStr::new("--version")) && args.next().is_none() {
        println!("{} {}", env!("CARGO_PKG_NAME"), env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }

    eprintln!("Phase 0 has no production entrypoint.");
    ExitCode::FAILURE
}
