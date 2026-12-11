//! `--record` watches a run and changes nothing in it: the terminal gets the same bytes,
//! and the record says what it got.
#![cfg(unix)]

use std::fs::File;
use std::io::Read;
use std::os::fd::{FromRawFd, OwnedFd};
use std::path::Path;
use std::process::{Command, Stdio};

/// Runs ttfp with `args` in a pseudo terminal of `columns` by `rows` and returns all it
/// wrote there. The settings file goes to a scratch home, so none on the machine counts.
fn run(columns: u16, rows: u16, home: &Path, args: &[&str]) -> Vec<u8> {
    let (mut master, mut slave) = (0, 0);
    let size = libc::winsize {
        ws_row: rows,
        ws_col: columns,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    let opened = unsafe {
        libc::openpty(
            &mut master,
            &mut slave,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            // Mutable on some systems, though openpty only reads it.
            (&raw const size).cast_mut(),
        )
    };
    assert_eq!(opened, 0, "openpty: {}", std::io::Error::last_os_error());
    let (master, slave) = unsafe { (OwnedFd::from_raw_fd(master), OwnedFd::from_raw_fd(slave)) };
    let mut child = Command::new(env!("CARGO_BIN_EXE_ttfp"))
        .args(args)
        .env("HOME", home)
        .env("XDG_CONFIG_HOME", home)
        .stdin(Stdio::from(slave.try_clone().unwrap()))
        .stdout(Stdio::from(slave.try_clone().unwrap()))
        .stderr(Stdio::from(slave))
        .spawn()
        .unwrap();
    let mut output = Vec::new();
    // The read ends with an error or nothing once ttfp has closed the terminal.
    let _ = File::from(master).read_to_end(&mut output);
    assert!(child.wait().unwrap().success());
    output
}

#[test]
fn a_recorded_run_sends_what_a_normal_run_sends() {
    let home = std::env::temp_dir().join(format!("ttfp-record-{}", std::process::id()));
    std::fs::create_dir_all(&home).unwrap();
    let file = home.join("run.json");
    let flags = [
        "--seed", "3", "--fps", "30", "--glyphs", "sextant", "--frames", "40",
    ];
    let normal = run(60, 20, &home, &flags);
    let path = file.to_str().unwrap();
    let recorded = run(60, 20, &home, &[&flags[..], &["--record", path]].concat());
    let record = std::fs::read_to_string(&file).unwrap();
    std::fs::remove_dir_all(&home).unwrap();

    assert!(normal.len() > 10_000, "{} bytes", normal.len());
    assert!(normal == recorded, "the recorded run sent other bytes");
    for field in [
        "\"ended\":\"frames\"",
        "\"start\":{\"seed\":\"3\"",
        "\"cells\":[60,20],\"glyphs\":\"sextant\",\"pixels\":[120,60]",
        "\"summary\":{\"frames\":40,",
        "\"errors\":[]",
    ] {
        assert!(record.contains(field), "{field} in {record}");
    }
    let profiled = record.contains("\"profile\":{\"frames\":40,");
    assert_eq!(profiled, cfg!(feature = "profile"), "{record}");
    if profiled {
        // Each frame takes two steps, and each step solves the front once and every
        // side slice once, however many slices it has.
        for name in ["step.front", "front.advect", "front.pressure", "step.sides"] {
            assert_eq!(stage(&record, name), (40, 80), "{name}");
        }
        let (frames, sides) = stage(&record, "side.burn");
        assert!(frames == 40 && sides >= 80, "{sides} side calls");
        for name in ["side.advect", "side.pressure"] {
            assert_eq!(stage(&record, name), (40, sides), "{name}");
        }
    }
    let steps = record.split("\"steps\":[").nth(1).unwrap();
    let steps = steps.split(']').next().unwrap();
    assert_eq!(steps, vec!["2"; 40].join(","), "two steps a frame at 30");
    // The frames' bytes: all the terminal got but the 72 that enter and leave its screen.
    let bytes = record.split("\"bytes_total\":").nth(1).unwrap();
    let bytes: usize = bytes.split(',').next().unwrap().parse().unwrap();
    assert!(
        (normal.len() - 100..normal.len()).contains(&bytes),
        "{bytes} of {}",
        normal.len()
    );
}

/// The frames a stage of `record` ran in, and its calls.
fn stage(record: &str, name: &str) -> (u64, u64) {
    let row = record
        .split(&format!("{{\"stage\":\"{name}\","))
        .nth(1)
        .unwrap_or_else(|| panic!("no {name} in {record}"));
    let field = |key: &str| -> u64 {
        let value = row.split(&format!("\"{key}\":")).nth(1).unwrap();
        value.split(',').next().unwrap().parse().unwrap()
    };
    (field("frames"), field("calls"))
}
